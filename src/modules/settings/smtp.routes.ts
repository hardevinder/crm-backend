import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { encryptPassword, verifyEmailProvider, sendCrmEmail } from './smtp.service.js';

const email = z.string().email().max(191);
const schema = z.object({
  provider: z.enum(['SMTP', 'GRAPH']).default('SMTP'),
  graphTenantId: z.string().max(191).default(''),
  graphClientId: z.string().max(191).default(''),
  graphClientSecret: z.string().max(4096).optional(),
  host: z.string().trim().min(1).max(191).regex(/^[a-zA-Z0-9.-]+$/),
  port: z.number().int().min(1).max(65535),
  encryption: z.enum(['STARTTLS', 'TLS']),
  username: z.string().trim().max(191),
  password: z.string().max(4096).optional(),
  senderName: z.string().trim().min(1).max(191).regex(/^[^\r\n]+$/),
  senderEmail: email, replyTo: z.union([email, z.literal('')]), enabled: z.boolean(),
});
function safe(row: Awaited<ReturnType<typeof prisma.smtpSettings.findUnique>>) {
  if (!row) return null;
  const { encryptedPassword, graphSecret, ...rest } = row;
  return { ...rest, hasPassword: Boolean(encryptedPassword), hasGraphSecret: Boolean(graphSecret) };
}
export default async function smtpRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.authenticate);
  app.addHook('preHandler', async (req, reply) => {
    if (!['admin', 'superadmin'].includes(req.user.role)) return reply.code(403).send({ success: false, message: 'Forbidden' });
  });
  app.get('/smtp', async () => ({ success: true, data: safe(await prisma.smtpSettings.findUnique({ where: { id: 1 } })) }));
  app.put('/smtp', async (req, reply) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ success: false, message: 'Check SMTP fields and email addresses.' });
    const { password, graphClientSecret, ...fields } = parsed.data;
    const existing = await prisma.smtpSettings.findUnique({ where: { id: 1 } });
    if (fields.provider === 'SMTP' && (!fields.username || (!password && !existing?.encryptedPassword))) return reply.code(400).send({ success: false, message: 'SMTP username and password are required.' });
    if (fields.provider === 'GRAPH' && (!z.string().uuid().safeParse(fields.graphTenantId).success || !z.string().uuid().safeParse(fields.graphClientId).success || (!graphClientSecret && !existing?.graphSecret))) return reply.code(400).send({ success: false, message: 'Valid Graph tenant ID, client ID and client secret are required.' });
    let encryptedPassword: string;
    let graphSecret: string | null;
    try { encryptedPassword = password ? encryptPassword(password) : existing?.encryptedPassword || ''; graphSecret = graphClientSecret ? encryptPassword(graphClientSecret) : existing?.graphSecret || null; }
    catch { return reply.code(500).send({ success: false, message: 'Email encryption key is not configured correctly.' }); }
    const row = await prisma.smtpSettings.upsert({ where: { id: 1 }, create: { id: 1, ...fields, encryptedPassword, graphSecret }, update: { ...fields, ...(password ? { encryptedPassword } : {}), ...(graphClientSecret ? { graphSecret } : {}) } });
    return { success: true, message: 'Email settings saved.', data: safe(row) };
  });
  app.post('/smtp/test', async (_req, reply) => {
    try {
      return { success: true, message: await verifyEmailProvider() };
    } catch (error) { return emailFailure(error, _req, reply); }
  });
  app.post('/smtp/send-test', async (req, reply) => {
    const parsed = z.object({ to: email }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ success: false, message: 'Enter a valid recipient email.' });
    try {
      await sendCrmEmail(parsed.data.to, 'EduBridge CRM Email Test', 'Your EduBridge CRM email provider accepted this test.', true);
      return { success: true, message: 'Test email accepted by email provider.' };
    } catch (error) { return emailFailure(error, req, reply); }
  });
}

function emailFailure(error: unknown, req: FastifyRequest, reply: FastifyReply) {
  const e = error as { code?: string; message?: string; name?: string };
  const candidate = e.code || e.message || e.name || '';
  const code = /^(GRAPH_(TOKEN|SEND)_HTTP_\d{3}|GRAPH_SECRET_MISSING|GRAPH_TOKEN_MISSING|EAUTH|ETIMEDOUT|ECONNECTION|ESOCKET|EDNS|TimeoutError|AbortError)$/.test(candidate) ? candidate : 'EMAIL_PROVIDER_ERROR';
  req.log.warn({ code }, 'Email provider request failed');
  return reply.code(400).send({ success: false, message: `Email provider request failed (${code}). Check configuration and provider permissions.` });
}
