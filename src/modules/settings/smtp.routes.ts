import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { encryptPassword, smtpTransport, sendCrmEmail } from './smtp.service.js';

const email = z.string().email().max(191);
const schema = z.object({
  host: z.string().trim().min(1).max(191).regex(/^[a-zA-Z0-9.-]+$/),
  port: z.number().int().min(1).max(65535),
  encryption: z.enum(['STARTTLS', 'TLS']),
  username: z.string().trim().min(1).max(191),
  password: z.string().max(4096).optional(),
  senderName: z.string().trim().min(1).max(191).regex(/^[^\r\n]+$/),
  senderEmail: email, replyTo: z.union([email, z.literal('')]), enabled: z.boolean(),
});
function safe(row: Awaited<ReturnType<typeof prisma.smtpSettings.findUnique>>) {
  if (!row) return null;
  const { encryptedPassword, ...rest } = row;
  return { ...rest, hasPassword: Boolean(encryptedPassword) };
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
    const { password, ...fields } = parsed.data;
    const existing = await prisma.smtpSettings.findUnique({ where: { id: 1 } });
    if (!password && !existing?.encryptedPassword) return reply.code(400).send({ success: false, message: 'SMTP password is required.' });
    let encryptedPassword: string;
    try { encryptedPassword = password ? encryptPassword(password) : existing!.encryptedPassword; }
    catch { return reply.code(500).send({ success: false, message: 'SMTP encryption key is not configured correctly.' }); }
    const row = await prisma.smtpSettings.upsert({ where: { id: 1 }, create: { id: 1, ...fields, encryptedPassword }, update: { ...fields, ...(password ? { encryptedPassword } : {}) } });
    return { success: true, message: 'SMTP settings saved.', data: safe(row) };
  });
  app.post('/smtp/test', async (_req, reply) => {
    try {
      const { transport } = await smtpTransport(true);
      try { await transport.verify(); } finally { transport.close(); }
      return { success: true, message: 'SMTP connection verified.' };
    } catch { return reply.code(400).send({ success: false, message: 'SMTP connection failed. Check saved credentials, TLS and provider SMTP access.' }); }
  });
  app.post('/smtp/send-test', async (req, reply) => {
    const parsed = z.object({ to: email }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ success: false, message: 'Enter a valid recipient email.' });
    try {
      await sendCrmEmail(parsed.data.to, 'EduBridge CRM SMTP Test', 'Your EduBridge CRM SMTP configuration is working.', true);
      return { success: true, message: 'Test email accepted by SMTP server.' };
    } catch { return reply.code(400).send({ success: false, message: 'Test email failed. Check credentials and sender permissions.' }); }
  });
}
