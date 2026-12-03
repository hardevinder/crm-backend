import { personalize } from './personalization.js';
import type { FastifyInstance } from 'fastify';
import { istParts, isSendingTime } from './schedule.js';
import { randomBytes } from 'node:crypto';
import { prisma } from '../../config/prisma.js';
import { replyDetectionEnabled, replySubject, scanReplies, pollReplies } from './replies.js';
import { sendCrmEmail } from '../settings/smtp.service.js';

type FollowupStep = { delayDays: number; subject: string; body: string };
const closedStatuses = new Set(['REPLY_RECEIVED','DEMO_INTERESTED','DEMO_SCHEDULED','DEMO_DONE','QUOTATION_SENT','CONVERTED','NOT_INTERESTED','WRONG_NUMBER','DUPLICATE']);
function steps(value: unknown): FollowupStep[] { return Array.isArray(value) ? value as FollowupStep[] : []; }
export async function publicUnsubscribe(app: FastifyInstance) {
  app.get<{ Params: { token: string } }>('/:token', async (req, reply) => {
    if (!/^[a-f0-9]{64}$/.test(req.params.token)) return reply.code(404).send('Invalid link');
    return reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer').type('text/html').send('<h1>Unsubscribe from marketing emails</h1><form method="post" enctype="text/plain"><button>Confirm unsubscribe</button></form>');
  });
  app.post<{ Params: { token: string } }>('/:token', async (req, reply) => {
    if (!/^[a-f0-9]{64}$/.test(req.params.token)) return reply.code(404).send('Invalid link');
    const row = await prisma.emailCampaignRecipient.findUnique({ where: { unsubscribeToken: req.params.token } });
    if (!row) return reply.code(404).send('Invalid link');
    await prisma.emailUnsubscribe.upsert({ where: { email: row.email }, create: { email: row.email }, update: {} });
    return reply.type('text/html').send('<h1>You have unsubscribed from marketing emails.</h1>');
  });
}

// Enable on exactly one server process. Never automatically resend ambiguous attempts.
export function startMarketingWorker(app: FastifyInstance) {
  if (process.env.MARKETING_WORKER_ENABLED !== 'true') return;
  const url = new URL(process.env.MARKETING_PUBLIC_API_URL || '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Marketing requires a public HTTPS API URL');
  const base = url.href.replace(/\/$/, '');
  let running = false;
  let closed = false;
  let lastReplyPoll = 0;
  async function tick() {
    if (running || closed) return;
    running = true;
    try {
      const now = new Date();
      if (replyDetectionEnabled() && now.getTime() - lastReplyPoll >= 300000) {
        lastReplyPoll = now.getTime();
        try { await pollReplies(); } catch { app.log.warn('Marketing reply poll failed; follow-ups will be checked individually before sending'); }
      }
      const { day, minute, dayStart } = istParts(now);
      const settings = await prisma.smtpSettings.findUnique({ where: { id: 1 }, select: { enabled: true } });
      if (!settings?.enabled) return;
      const job = await prisma.$transaction(async tx => {
        const campaigns = await tx.emailCampaign.findMany({ where: { status: 'SCHEDULED', nextAt: { lte: now }, windowStartMinute: { lte: minute }, windowEndMinute: { gt: minute }, sendingDays: { contains: day } }, orderBy: { nextAt: 'asc' }, take: 100 });
        // Global limit and interval across marketing campaigns; single worker deployment required.
        const attempts = await tx.emailCampaignRecipient.count({ where: { attemptedAt: { gte: dayStart } } });
        if (attempts >= 10) return null;
        const latest = await tx.emailCampaignRecipient.findFirst({ where: { attemptedAt: { not: null } }, orderBy: { attemptedAt: 'desc' } });
        if (latest?.attemptedAt && now.getTime() - latest.attemptedAt.getTime() < 600000) return null;
        for (const c of campaigns) {
          if (await tx.emailCampaignRecipient.count({ where: { campaignId: c.id, attemptedAt: { gte: dayStart } } }) >= c.dailyLimit) continue;
          const lock = await tx.emailCampaign.updateMany({ where: { id: c.id, status: 'SCHEDULED', nextAt: c.nextAt }, data: { nextAt: new Date(now.getTime() + c.intervalMinutes * 60000) } });
          if (!lock.count) continue;
          const pending = await tx.emailCampaignRecipient.findMany({ where: { campaignId: c.id, status: 'PENDING', OR: [{ dueAt: null }, { dueAt: { lte: now } }] }, orderBy: { id: 'asc' } });
          let r: (typeof pending)[number] | undefined;
          for (const candidate of pending) {
            const root = await tx.emailCampaignRecipient.findUnique({ where: { campaignId_email_step: { campaignId: c.id, email: candidate.email, step: 0 } } });
            if (root?.sequenceState === 'PAUSED') continue;
            if (root?.sequenceState === 'STOPPED') { await tx.emailCampaignRecipient.update({ where: { id: candidate.id }, data: { status: 'STOPPED' } }); continue; }
            r = candidate; break;
          }
          if (!r) { if (!await tx.emailCampaignRecipient.count({ where: { campaignId: c.id, status: { in: ['PENDING','SENDING'] } } })) await tx.emailCampaign.update({ where: { id: c.id }, data: { status: 'COMPLETED' } }); continue; }
          const lead = await tx.leadSchool.findFirst({ where: { id: r.leadSchoolId, institutionGroup: c.institutionGroup, deletedAt: null }, select: { id: true, status: true, primaryEmail: true } });
          if (!lead || (steps(c.followupSteps).length > 0 && (closedStatuses.has(lead.status) || lead.primaryEmail?.trim().toLowerCase() !== r.email))) { await tx.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'REVIEW_REQUIRED' } }); continue; }
          if (await tx.emailUnsubscribe.findUnique({ where: { email: r.email } })) { await tx.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'UNSUBSCRIBED' } }); continue; }
          const token = randomBytes(32).toString('hex');
          await tx.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'SENDING', attemptedAt: now, unsubscribeToken: token } });
          return { c, r, token };
        }
        return null;
      });
      if (!job) return;
      const { c, r, token } = job;
      if (await prisma.emailUnsubscribe.findUnique({ where: { email: r.email } })) { await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'UNSUBSCRIBED' } }); return; }
      const current = await prisma.emailCampaign.findUnique({ where: { id: c.id } });
      if (current?.status !== 'SCHEDULED') { await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'PENDING', attemptedAt: null } }); return; }
      const root = await prisma.emailCampaignRecipient.findUnique({ where: { campaignId_email_step: { campaignId: c.id, email: r.email, step: 0 } } });
      if (root?.sequenceState !== 'ACTIVE') { await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: root?.sequenceState === 'PAUSED' ? 'PENDING' : 'STOPPED', attemptedAt: null } }); return; }
      if (steps(c.followupSteps).length) {
        const lead = await prisma.leadSchool.findFirst({ where: { id: r.leadSchoolId, deletedAt: null, institutionGroup: c.institutionGroup } });
        if (!lead || closedStatuses.has(lead.status) || lead.primaryEmail?.trim().toLowerCase() !== r.email) { await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'STOPPED' } }); return; }
      }
      const content = r.step === 0 ? c : steps(c.followupSteps)[r.step - 1];
      if (!content) { await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'REVIEW_REQUIRED' } }); return; }
      const personalizationLead = await prisma.leadSchool.findFirst({ where: { id: r.leadSchoolId, institutionGroup: c.institutionGroup, deletedAt: null }, select: { schoolName: true, contactPerson: true, principalName: true, city: true, state: true, institutionGroup: true } });
      if (!personalizationLead) { await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'REVIEW_REQUIRED' } }); return; }
      const rendered = personalize(content, personalizationLead);
      let subject = rendered.subject;
      if (steps(c.followupSteps).length && (replyDetectionEnabled() || root.replyReference)) {
        try {
          if (!replyDetectionEnabled()) throw new Error('REPLY_DETECTION_DISABLED');
          if (r.step === 0) {
            const mailbox = await scanReplies([], true);
            const reference = randomBytes(16).toString('hex');
            await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { replyReference: reference, replyMailbox: mailbox } });
            subject = replySubject(subject, reference);
          } else {
            if (!root.replyReference || !root.replyMailbox) {
              await prisma.$transaction(async tx => {
                await tx.emailCampaignRecipient.update({ where: { id: root.id }, data: { sequenceState: 'PAUSED' } });
                await tx.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'REVIEW_REQUIRED', attemptedAt: null } });
              });
              return;
            }
            await scanReplies([root]);
            subject = replySubject(subject, root.replyReference);
          }
        } catch {
          app.log.warn({ recipientId: r.id }, 'Reply check unavailable; email deferred');
          await prisma.$transaction(async tx => {
            await tx.emailCampaignRecipient.updateMany({ where: { id: r.id, status: 'SENDING' }, data: { status: 'PENDING', attemptedAt: null } });
            await tx.emailCampaign.updateMany({ where: { id: c.id, status: 'SCHEDULED' }, data: { nextAt: new Date(Date.now() + 600000) } });
          });
          return;
        }
      }
      const finalRoot = await prisma.emailCampaignRecipient.findUnique({ where: { id: root.id } });
      if (finalRoot?.sequenceState !== 'ACTIVE') {
        await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: finalRoot?.sequenceState === 'PAUSED' ? 'PENDING' : 'STOPPED', attemptedAt: null } }); return;
      }
      const finalCampaign = await prisma.emailCampaign.findUnique({ where: { id: c.id } });
      if (finalCampaign?.status !== 'SCHEDULED' || !isSendingTime(new Date(), finalCampaign) || await prisma.emailUnsubscribe.findUnique({ where: { email: r.email } })) {
        await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'PENDING', attemptedAt: null } }); return;
      }
      const link = `${base}/marketing-unsubscribe/${token}`;
      try {
        await sendCrmEmail(r.email, subject, `Marketing email. Unsubscribe: ${link}`, false, `${rendered.body}<p style="font-size:12px"><a href="${link}">Unsubscribe from marketing emails</a></p>`);
      } catch (err) {
        app.log.error({ err, recipientId: r.id }, 'Marketing attempt requires review');
        await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'REVIEW_REQUIRED' } });
        return;
      }
      await prisma.$transaction(async tx => {
        const acceptedAt = new Date();
        await tx.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'ACCEPTED', acceptedAt } });
        const next = steps(c.followupSteps)[r.step];
        if (next) await tx.emailCampaignRecipient.create({ data: { campaignId: c.id, leadSchoolId: r.leadSchoolId, institutionName: r.institutionName, email: r.email, step: r.step + 1, dueAt: new Date(acceptedAt.getTime() + next.delayDays * 86400000) } });
      });
    } catch (err) { app.log.error({ err }, 'Marketing worker error'); }
    finally { running = false; }
  }
  // A crash after a provider request leaves SENDING; do not automatically resend.
  const timer = setInterval(() => { void tick(); }, 30000);
  app.addHook('onClose', async () => { closed = true; clearInterval(timer); });
}
