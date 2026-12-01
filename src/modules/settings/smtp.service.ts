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
export async function sendCrmEmail(to: string, subject: string, text: string, test = false) {
  const { transport, settings } = await smtpTransport(test);
  try {
    return await transport.sendMail({ from: { name: settings.senderName, address: settings.senderEmail }, to, subject, text, replyTo: settings.replyTo || undefined });
  } finally { transport.close(); }
}
