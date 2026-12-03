import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { prisma } from '../../config/prisma.js';
import { sendCrmEmail } from '../settings/smtp.service.js';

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
  async function tick() {
    if (running || closed) return;
    running = true;
    try {
      const now = new Date();
      const ist = new Date(now.getTime() + 330 * 60000);
      const dayStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 330 * 60000);
      if ([0,6].includes(ist.getUTCDay()) || ist.getUTCHours() < 10 || ist.getUTCHours() >= 16) return;
      const settings = await prisma.smtpSettings.findUnique({ where: { id: 1 }, select: { enabled: true } });
      if (!settings?.enabled) return;
      const job = await prisma.$transaction(async tx => {
        const campaigns = await tx.emailCampaign.findMany({ where: { status: 'SCHEDULED', nextAt: { lte: now } }, orderBy: { nextAt: 'asc' }, take: 100 });
        // Global limit and interval across marketing campaigns; single worker deployment required.
        const attempts = await tx.emailCampaignRecipient.count({ where: { attemptedAt: { gte: dayStart } } });
        if (attempts >= 10) return null;
        const latest = await tx.emailCampaignRecipient.findFirst({ where: { attemptedAt: { not: null } }, orderBy: { attemptedAt: 'desc' } });
        if (latest?.attemptedAt && now.getTime() - latest.attemptedAt.getTime() < 600000) return null;
        for (const c of campaigns) {
          if (await tx.emailCampaignRecipient.count({ where: { campaignId: c.id, attemptedAt: { gte: dayStart } } }) >= c.dailyLimit) continue;
          const lock = await tx.emailCampaign.updateMany({ where: { id: c.id, status: 'SCHEDULED', nextAt: c.nextAt }, data: { nextAt: new Date(now.getTime() + c.intervalMinutes * 60000) } });
          if (!lock.count) continue;
          const r = await tx.emailCampaignRecipient.findFirst({ where: { campaignId: c.id, status: 'PENDING' }, orderBy: { id: 'asc' } });
          if (!r) { await tx.emailCampaign.update({ where: { id: c.id }, data: { status: 'COMPLETED' } }); continue; }
          const lead = await tx.leadSchool.findFirst({ where: { id: r.leadSchoolId, institutionGroup: c.institutionGroup, deletedAt: null }, select: { id: true } });
          if (!lead) { await tx.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'REVIEW_REQUIRED' } }); continue; }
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
      const link = `${base}/marketing-unsubscribe/${token}`;
      try {
        await sendCrmEmail(r.email, c.subject, `Marketing email. Unsubscribe: ${link}`, false, `${c.body}<p style="font-size:12px"><a href="${link}">Unsubscribe from marketing emails</a></p>`);
      } catch (err) {
        app.log.error({ err, recipientId: r.id }, 'Marketing attempt requires review');
        await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'REVIEW_REQUIRED' } });
        return;
      }
      await prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'ACCEPTED', acceptedAt: new Date() } });
    } catch (err) { app.log.error({ err }, 'Marketing worker error'); }
    finally { running = false; }
  }
  // A crash after a provider request leaves SENDING; do not automatically resend.
  const timer = setInterval(() => { void tick(); }, 30000);
  app.addHook('onClose', async () => { closed = true; clearInterval(timer); });
}
