import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import nodemailer from 'nodemailer';
import { prisma } from '../../config/prisma.js';

function key() {
  const value = process.env.SMTP_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error('SMTP encryption key is not configured correctly');
  return Buffer.from(value, 'hex');
}
export function encryptPassword(password: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const encrypted = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(v => v.toString('hex')).join(':');
}
function decryptPassword(value: string) {
  const [iv, tag, data] = value.split(':').map(v => Buffer.from(v, 'hex'));
  const decipher = createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
export async function smtpTransport(test = false) {
  const settings = await prisma.smtpSettings.findUnique({ where: { id: 1 } });
  if (!settings || (!test && !settings.enabled)) throw new Error('SMTP is not configured or enabled');
  const transport = nodemailer.createTransport({
    host: settings.host, port: settings.port,
    secure: settings.encryption === 'TLS',
    requireTLS: settings.encryption === 'STARTTLS',
    auth: { user: settings.username, pass: decryptPassword(settings.encryptedPassword) },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    tls: { rejectUnauthorized: true },
  });
  return { transport, settings };
}
type Settings = NonNullable<Awaited<ReturnType<typeof prisma.smtpSettings.findUnique>>>;
export async function graphToken(settings: Settings): Promise<string> {
  if (!settings.graphSecret) throw new Error('GRAPH_SECRET_MISSING');
  const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(settings.graphTenantId)}/oauth2/v2.0/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: settings.graphClientId, client_secret: decryptPassword(settings.graphSecret), scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`GRAPH_TOKEN_HTTP_${response.status}`);
  const data = await response.json() as { access_token?: string };
  if (!data.access_token) throw new Error('GRAPH_TOKEN_MISSING');
  return data.access_token;
}
export type EmailAttachment = { filename: string; content: Buffer; contentType?: string; cid?: string };
async function graphSend(settings: Settings, to: string, subject: string, text: string, html?: string, attachment?: EmailAttachment, inline?: EmailAttachment) {
  const token = await graphToken(settings);
  const response = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(settings.senderEmail)}/sendMail`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { subject, body: { contentType: html ? 'HTML' : 'Text', content: html || text }, toRecipients: [{ emailAddress: { address: to } }], ...((attachment || inline) ? { attachments: [attachment, inline].filter((a): a is EmailAttachment => !!a).map(a => ({ "@odata.type": "#microsoft.graph.fileAttachment", name: a.filename, contentType: a.contentType || "application/pdf", contentBytes: a.content.toString("base64"), ...(a.cid ? {isInline:true, contentId:a.cid} : {}) })) } : {}), ...(settings.replyTo ? { replyTo: [{ emailAddress: { address: settings.replyTo } }] } : {}) }, saveToSentItems: true }),
    signal: AbortSignal.timeout(20000),
  });
  if (response.status !== 202) throw new Error(`GRAPH_SEND_HTTP_${response.status}`);
}
export async function verifyEmailProvider() {
  const settings = await prisma.smtpSettings.findUnique({ where: { id: 1 } });
  if (!settings) throw new Error('EMAIL_NOT_CONFIGURED');
  if (settings.provider === 'GRAPH') { await graphToken(settings); return 'Microsoft Graph token acquired. Send a test email to verify mailbox permissions.'; }
  const { transport } = await smtpTransport(true);
  try { await transport.verify(); return 'SMTP connection verified.'; } finally { transport.close(); }
}
export async function sendCrmEmail(to: string, subject: string, text: string, test = false, html?: string, attachment?: EmailAttachment, inline?: EmailAttachment) {
  const saved = await prisma.smtpSettings.findUnique({ where: { id: 1 } });
  if (!saved || (!test && !saved.enabled)) throw new Error('Email is not configured or enabled');
  if (attachment && attachment.content.length > 2500000) throw new Error("ATTACHMENT_TOO_LARGE");
  if (inline && inline.content.length > 200000) throw new Error("INLINE_IMAGE_TOO_LARGE");
  if (saved.provider === 'GRAPH') return graphSend(saved, to, subject, text, html, attachment, inline);
  const { transport, settings } = await smtpTransport(test);
  try {
    return await transport.sendMail({ from: { name: settings.senderName, address: settings.senderEmail }, to, subject, text, html, ...((attachment || inline) ? { attachments: [attachment, inline].filter((a): a is EmailAttachment => !!a).map(a => ({ ...a, contentType: a.contentType || "application/pdf" })) } : {}), replyTo: settings.replyTo || undefined });
  } finally { transport.close(); }
}
