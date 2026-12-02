import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';

const idSchema = z.coerce.number().int().positive().max(2147483647);
const emailSchema = z.string().trim().toLowerCase().email().max(191);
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
  app.get('/campaigns', async () => ({ success: true, data: await prisma.emailCampaign.findMany({
    orderBy: { id: 'desc' }, take: 100,
    select: { id: true, name: true, subject: true, createdAt: true, updatedAt: true, _count: { select: { recipients: true } } },
  }) }));
  app.post('/campaigns', async (req, reply) => {
    const parsed = draftSchema.safeParse(req.body);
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
    if (!await prisma.emailCampaign.findUnique({ where: { id: id.data } })) return reply.code(404).send({ success: false, message: 'Campaign not found' });
    const leads = await prisma.leadSchool.findMany({ where: { id: { in: input.data.leadIds }, deletedAt: null }, select: { id: true, schoolName: true, primaryEmail: true } });
    const candidates = leads.flatMap(lead => {
      const email = emailSchema.safeParse(lead.primaryEmail);
      return email.success ? [{ campaignId: id.data, leadSchoolId: lead.id, institutionName: lead.schoolName, email: email.data }] : [];
    });
    const suppressed = await prisma.emailUnsubscribe.findMany({ where: { email: { in: candidates.map(row => row.email) } }, select: { email: true } });
    const excluded = new Set(suppressed.map(row => row.email));
    const rows = candidates.filter(row => !excluded.has(row.email));
    const result = rows.length ? await prisma.emailCampaignRecipient.createMany({ data: rows, skipDuplicates: true }) : { count: 0 };
    return { success: true, added: result.count, eligible: rows.length, requested: new Set(input.data.leadIds).size };
  });
  app.get<{ Params: { id: string }, Querystring: { after?: string } }>('/campaigns/:id/recipients', async (req, reply) => {
    const id = idSchema.safeParse(req.params.id);
    const after = z.coerce.number().int().nonnegative().max(2147483647).safeParse(req.query.after ?? 0);
    if (!id.success || !after.success) return reply.code(400).send({ success: false, message: 'Invalid ID or cursor' });
    const data = await prisma.emailCampaignRecipient.findMany({ where: { campaignId: id.data, id: { gt: after.data } }, orderBy: { id: 'asc' }, take: 100 });
    return { success: true, data, nextAfter: data.length === 100 ? data[99].id : null };
  });
  app.post('/unsubscribe', async (req, reply) => {
    const parsed = z.object({ email: emailSchema }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ success: false, message: 'Invalid email' });
    await prisma.emailUnsubscribe.upsert({ where: { email: parsed.data.email }, create: { email: parsed.data.email }, update: {} });
    return { success: true };
  });
}
