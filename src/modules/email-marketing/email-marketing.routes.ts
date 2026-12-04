import { personalize } from './personalization.js';
import { nextSendingTime } from './schedule.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { replyDetectionEnabled, scanReplies } from './replies.js';
import { sendCrmEmail } from '../../modules/settings/smtp.service.js';
import { prisma } from '../../config/prisma.js';

const idSchema = z.coerce.number().int().positive().max(2147483647);
const emailSchema = z.string().trim().toLowerCase().email().max(191);
const groupSchema = z.enum(["SCHOOL", "COLLEGE"]);
const stepsSchema = z.array(z.object({ delayDays: z.number().int().min(3).max(90), subject: z.string().trim().min(1).max(191).regex(/^[^\r\n]+$/), body: z.string().trim().min(1).max(200000) })).max(4);
const draftSchema = z.object({
  name: z.string().trim().min(1).max(191),
  subject: z.string().trim().min(1).max(191).regex(/^[^\r\n]+$/),
  body: z.string().trim().min(1).max(200000),
});

export default async function emailMarketingRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.authenticate);
  app.addHook('preHandler', async (req, reply) => {
    if (!['admin', 'superadmin'].includes(req.user.role)) {
      return reply.code(403).send({ success: false, message: 'Forbidden' });
    }
  });
  app.get('/reply-detection', async () => ({ success: true, enabled: replyDetectionEnabled(), workerEnabled: process.env.MARKETING_WORKER_ENABLED === 'true' }));
  app.post('/reply-detection/test', async (req, reply) => {
    try { const mailbox = await scanReplies([], true); return { success: true, mailbox }; }
    catch { return reply.code(502).send({ success: false, message: 'Mailbox read check failed. Verify Graph permissions, sender/reply-to and connectivity.' }); }
  });
  app.get('/campaigns', async (req, reply) => {
    const group = groupSchema.default('SCHOOL').safeParse((req.query as { institutionGroup?: string })?.institutionGroup);
    if (!group.success) return reply.code(400).send({ success: false, message: 'Invalid institution group' });
    return { success: true, data: await prisma.emailCampaign.findMany({
    where: { institutionGroup: group.data, status: { not: "ARCHIVED" } },
    orderBy: { id: 'desc' }, take: 100,
    select: { id: true, institutionGroup: true, name: true, subject: true, status: true, createdAt: true, updatedAt: true, _count: { select: { recipients: true } } },
  }) }; });
  // Soft deletion preserves unsubscribe tokens and the worker's global attempt limit.
  app.delete('/campaigns/history', async (req, reply) => {
    const input = z.object({ institutionGroup: groupSchema, confirm: z.literal('DELETE_OLD_CAMPAIGNS') }).safeParse(req.body);
    if (!input.success) return reply.code(400).send({ success: false, message: 'Select an institution group and confirm deletion.' });
    const result = await prisma.emailCampaign.updateMany({
      where: {
        institutionGroup: input.data.institutionGroup,
        status: { in: ['DRAFT', 'STOPPED', 'COMPLETED'] },
        recipients: { none: { status: 'SENDING' } },
      },
      data: { status: 'ARCHIVED', nextAt: null },
    });
    return { success: true, deleted: result.count };
  });
  app.post('/campaigns', async (req, reply) => {
    const parsed = draftSchema.extend({ institutionGroup: groupSchema.default("SCHOOL") }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ success: false, message: 'Invalid campaign fields' });
    const data = await prisma.emailCampaign.create({ data: { ...parsed.data, createdBy: req.user.id } });
    return reply.code(201).send({ success: true, data });
  });
  app.get<{ Params: { id: string } }>('/campaigns/:id', async (req, reply) => {
    const id = idSchema.safeParse(req.params.id);
    if (!id.success) return reply.code(400).send({ success: false, message: 'Invalid ID' });
    const data = await prisma.emailCampaign.findUnique({ where: { id: id.data }, include: { _count: { select: { recipients: true } } } });
    if (!data) return reply.code(404).send({ success: false, message: 'Campaign not found' });
    return { success: true, data };
  });
  app.post<{ Params: { id: string } }>('/campaigns/:id/recipients', async (req, reply) => {
    const id = idSchema.safeParse(req.params.id);
    const input = z.object({ leadIds: z.array(z.number().int().positive().max(2147483647)).min(1).max(500) }).safeParse(req.body);
    if (!id.success || !input.success) return reply.code(400).send({ success: false, message: 'Invalid campaign or lead IDs' });
    const campaign = await prisma.emailCampaign.findFirst({ where: { id: id.data, status: "DRAFT" } });
    if (!campaign) return reply.code(404).send({ success: false, message: 'Campaign not found' });
    const leads = await prisma.leadSchool.findMany({ where: { id: { in: input.data.leadIds }, institutionGroup: campaign.institutionGroup, deletedAt: null }, select: { id: true, schoolName: true, primaryEmail: true } });
    const candidates = leads.flatMap(lead => {
      const email = emailSchema.safeParse(lead.primaryEmail);
      return email.success ? [{ campaignId: id.data, leadSchoolId: lead.id, institutionName: lead.schoolName, email: email.data }] : [];
    });
    const suppressed = await prisma.emailUnsubscribe.findMany({ where: { email: { in: candidates.map(row => row.email) } }, select: { email: true } });
    const excluded = new Set(suppressed.map(row => row.email));
    const rows = candidates.filter(row => !excluded.has(row.email));
    const result = await prisma.$transaction(async tx => {
      const locked = await tx.emailCampaign.updateMany({ where: { id: id.data, status: 'DRAFT' }, data: { updatedAt: new Date() } });
      if (!locked.count) return null;
      return rows.length ? tx.emailCampaignRecipient.createMany({ data: rows, skipDuplicates: true }) : { count: 0 };
    });
    if (!result) return reply.code(409).send({ success: false, message: 'Campaign is no longer a draft' });
    return { success: true, added: result.count, eligible: rows.length, requested: new Set(input.data.leadIds).size };
  });
  app.get<{ Params: { id: string }, Querystring: { after?: string } }>('/campaigns/:id/recipients', async (req, reply) => {
    const id = idSchema.safeParse(req.params.id);
    const after = z.coerce.number().int().nonnegative().max(2147483647).safeParse(req.query.after ?? 0);
    if (!id.success || !after.success) return reply.code(400).send({ success: false, message: 'Invalid ID or cursor' });
    const data = await prisma.emailCampaignRecipient.findMany({ where: { campaignId: id.data, id: { gt: after.data } }, orderBy: { id: 'asc' }, take: 100, select: { id: true, institutionName: true, email: true, status: true, attemptedAt: true, acceptedAt: true, step: true, dueAt: true, sequenceState: true, replyDetectedAt: true } });
    return { success: true, data, nextAfter: data.length === 100 ? data[99].id : null };
  });
  app.put<{ Params: { id: string } }>('/campaigns/:id/sequence', async (req, reply) => {
    const id = idSchema.safeParse(req.params.id);
    const steps = stepsSchema.safeParse(req.body);
    if (!id.success || !steps.success) return reply.code(400).send({ message: 'Invalid follow-up steps' });
    const changed = await prisma.emailCampaign.updateMany({ where: { id: id.data, status: 'DRAFT' }, data: { followupSteps: steps.data } });
    if (!changed.count) return reply.code(409).send({ message: 'Only drafts can be edited' });
    return { success: true };
  });
  app.post<{ Params: { id: string; recipientId: string } }>('/campaigns/:id/recipients/:recipientId/sequence', async (req, reply) => {
    const id = idSchema.safeParse(req.params.id), recipientId = idSchema.safeParse(req.params.recipientId);
    const input = z.object({ action: z.enum(['pause','resume','stop']) }).safeParse(req.body);
    if (!id.success || !recipientId.success || !input.success) return reply.code(400).send({ message: 'Invalid request' });
    const row = await prisma.emailCampaignRecipient.findFirst({ where: { id: recipientId.data, campaignId: id.data } });
    if (!row) return reply.code(404).send({ message: 'Recipient not found' });
    const state = input.data.action === 'pause' ? 'PAUSED' : input.data.action === 'stop' ? 'STOPPED' : 'ACTIVE';
    const changed = await prisma.emailCampaignRecipient.updateMany({ where: { campaignId: id.data, email: row.email, step: 0, sequenceState: input.data.action === 'resume' ? 'PAUSED' : { in: ['ACTIVE','PAUSED'] } }, data: { sequenceState: state } });
    if (!changed.count) return reply.code(409).send({ message: 'Sequence cannot be changed' });
    return { success: true };
  });
  app.get('/templates', async () => ({ success: true, data: await prisma.marketingEmailTemplate.findMany({ orderBy: { id: 'desc' }, take: 100 }) }));
  app.post('/templates', async (req, reply) => {
    const parsed = draftSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ success: false, message: 'Invalid template fields' });
    const data = await prisma.marketingEmailTemplate.create({ data: { ...parsed.data, createdBy: req.user.id } });
    return reply.code(201).send({ success: true, data });
  });
  app.put<{ Params: { id: string } }>('/campaigns/:id', async (req, reply) => {
    const id = idSchema.safeParse(req.params.id);
    const input = draftSchema.safeParse(req.body);
    if (!id.success || !input.success) return reply.code(400).send({ success: false, message: 'Invalid draft' });
    const result = await prisma.emailCampaign.updateMany({ where: { id: id.data, status: "DRAFT" }, data: input.data });
    if (!result.count) return reply.code(404).send({ success: false, message: 'Campaign not found' });
    return { success: true, data: await prisma.emailCampaign.findUnique({ where: { id: id.data } }) };
  });
  app.delete<{ Params: { id: string } }>('/campaigns/:id', async (req, reply) => {
    const id = idSchema.safeParse(req.params.id);
    const group = groupSchema.safeParse((req.query as { institutionGroup?: string })?.institutionGroup);
    if (!id.success || !group.success) return reply.code(400).send({ success: false, message: 'Invalid campaign ID or institution group' });
    const result = await prisma.emailCampaign.updateMany({
      where: { id: id.data, institutionGroup: group.data,
        status: { in: ['DRAFT', 'STOPPED', 'COMPLETED'] },
        recipients: { none: { status: 'SENDING' } } },
      data: { status: 'ARCHIVED', nextAt: null },
    });
    if (!result.count) return reply.code(409).send({ success: false, message: 'Campaign cannot be deleted. Stop it first and ensure no emails are sending.' });
    return { success: true };
  });
  app.post('/personalization-preview', async (req, reply) => {
    const input = draftSchema.extend({ campaignId: idSchema, recipientId: idSchema }).safeParse(req.body);
    if (!input.success) return reply.code(400).send({ message: 'Invalid preview fields' });
    const row = await prisma.emailCampaignRecipient.findFirst({ where: { id: input.data.recipientId, campaignId: input.data.campaignId } });
    const campaign = await prisma.emailCampaign.findUnique({ where: { id: input.data.campaignId } });
    if (!row || !campaign) return reply.code(404).send({ message: 'Recipient not found' });
    const lead = await prisma.leadSchool.findFirst({ where: { id: row.leadSchoolId, institutionGroup: campaign.institutionGroup, deletedAt: null } });
    if (!lead) return reply.code(404).send({ message: 'Lead not found' });
    return { success: true, data: personalize(input.data, lead) };
  });
  // Test only: always use the configured sender mailbox, never campaign recipients.
  app.post('/test-email', async (req, reply) => {
    const input = draftSchema.safeParse(req.body);
    if (!input.success) return reply.code(400).send({ success: false, message: 'Invalid email fields' });
    const settings = await prisma.smtpSettings.findUnique({ where: { id: 1 }, select: { senderEmail: true, enabled: true } });
    const recipient = emailSchema.safeParse(settings?.senderEmail);
    if (!settings?.enabled || !recipient.success) return reply.code(400).send({ success: false, message: 'Enable email settings and configure a valid sender mailbox first' });
    try {
      const rendered = personalize(input.data, { schoolName: 'Sample Institution', institutionGroup: 'COLLEGE' });
      await sendCrmEmail(recipient.data, ('[TEST] ' + rendered.subject).slice(0, 191), 'HTML campaign preview', false, rendered.body);
      return { success: true, recipient: recipient.data };
    } catch (error) {
      req.log.error({ err: error }, 'Marketing test email failed');
      return reply.code(502).send({ success: false, message: 'Email provider rejected or could not complete the test request' });
    }
  });
  app.get<{ Params: { id: string } }>('/campaigns/:id/progress', async (req, reply) => {
    const id = idSchema.safeParse(req.params.id);
    if (!id.success) return reply.code(400).send({ success: false });
    const rows = await prisma.emailCampaignRecipient.groupBy({ by: ['status'], where: { campaignId: id.data }, _count: { _all: true } });
    return { success: true, data: Object.fromEntries(rows.map(r => [r.status, r._count._all])) };
  });
  app.post<{ Params: { id: string } }>('/campaigns/:id/schedule', async (req, reply) => {
    const id = idSchema.safeParse(req.params.id);
    const input = z.object({ startAt: z.string().datetime(), dailyLimit: z.number().int().min(1).max(10), intervalMinutes: z.number().int().min(10).max(1440), permissionConfirmed: z.literal(true), windowStartMinute: z.number().int().min(0).max(1439).default(600), windowEndMinute: z.number().int().min(1).max(1440).default(960), sendingDays: z.string().regex(/^[0-6]{1,7}$/).refine(v => new Set(v).size === v.length).default("12345") }).refine(v => v.windowStartMinute < v.windowEndMinute).safeParse(req.body);
    if (!id.success || !input.success) return reply.code(400).send({ success: false, message: 'Invalid schedule or permission not confirmed' });
    const startAt = new Date(input.data.startAt);
    const { windowStartMinute, windowEndMinute, sendingDays } = input.data;
    const nextAt = nextSendingTime(new Date(Math.max(startAt.getTime(), Date.now())), { windowStartMinute, windowEndMinute, sendingDays });
    const result = await prisma.$transaction(async tx => {
      const changed = await tx.emailCampaign.updateMany({ where: { id: id.data, status: 'DRAFT' }, data: { status: 'SCHEDULED', startAt, nextAt, windowStartMinute, windowEndMinute, sendingDays, dailyLimit: input.data.dailyLimit, intervalMinutes: input.data.intervalMinutes } });
      if (!changed.count) return false;
      const campaign = await tx.emailCampaign.findUniqueOrThrow({ where: { id: id.data } });
      const pending = await tx.emailCampaignRecipient.findMany({ where: { campaignId: id.data, status: 'PENDING' }, select: { leadSchoolId: true } });
      const ids = [...new Set(pending.map(r => r.leadSchoolId))];
      const valid = await tx.leadSchool.count({ where: { id: { in: ids }, institutionGroup: campaign.institutionGroup, deletedAt: null } });
      if (!ids.length || valid !== ids.length) { await tx.emailCampaign.update({ where: { id: id.data }, data: { status: 'DRAFT', startAt: null, nextAt: null } }); return false; }
      return true;
    });
    if (!result) return reply.code(409).send({ success: false, message: 'Save a draft with valid recipients from the same institution group first' });
    return { success: true };
  });
  app.post<{ Params: { id: string } }>('/campaigns/:id/control', async (req, reply) => {
    const id = idSchema.safeParse(req.params.id);
    const input = z.object({ action: z.enum(['pause', 'resume', 'stop']) }).safeParse(req.body);
    if (!id.success || !input.success) return reply.code(400).send({ success: false });
    const action = input.data.action;
    const result = await prisma.emailCampaign.updateMany({ where: { id: id.data, status: action === 'resume' ? 'PAUSED' : { in: ['SCHEDULED', 'PAUSED'] } }, data: { status: action === 'resume' ? 'SCHEDULED' : action === 'pause' ? 'PAUSED' : 'STOPPED' } });
    if (!result.count) return reply.code(409).send({ success: false, message: 'Invalid campaign state' });
    return { success: true };
  });
  app.post('/unsubscribe', async (req, reply) => {
    const parsed = z.object({ email: emailSchema }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ success: false, message: 'Invalid email' });
    await prisma.emailUnsubscribe.upsert({ where: { email: parsed.data.email }, create: { email: parsed.data.email }, update: {} });
    return { success: true };
  });
}
