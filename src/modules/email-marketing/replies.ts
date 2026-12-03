import { prisma } from '../../config/prisma.js';
import { graphToken } from '../settings/smtp.service.js';

export const replyDetectionEnabled = () => process.env.MARKETING_REPLY_DETECTION_ENABLED === 'true';
const normalize = (s?: string | null) => (s || '').trim().toLowerCase();
export const replySubject = (subject: string, reference: string) => `${subject} [EB-${reference}]`;
type Root = { id: number; campaignId: number; email: string; replyReference: string | null; replyMailbox: string | null; attemptedAt: Date | null };
type Message = { subject?: string; from?: { emailAddress?: { address?: string } }; receivedDateTime?: string };
export function matchesReply(root: Root, message: Message): boolean {
  const received = Date.parse(message.receivedDateTime || '');
  return !!root.replyReference && !!root.attemptedAt && Number.isFinite(received) && received >= root.attemptedAt.getTime()
    && normalize(message.from?.emailAddress?.address) === normalize(root.email)
    && (message.subject || '').toLowerCase().includes(`[eb-${root.replyReference.toLowerCase()}]`);
}
export async function replyMailbox() {
  const settings = await prisma.smtpSettings.findUnique({ where: { id: 1 } });
  if (!settings?.enabled || settings.provider !== 'GRAPH') throw new Error('REPLY_GRAPH_REQUIRED');
  const mailbox = normalize(settings.replyTo || settings.senderEmail);
  if (!mailbox || mailbox !== normalize(settings.senderEmail)) throw new Error('REPLY_TO_MUST_MATCH_SENDER');
  return { settings, mailbox };
}
// Only basic metadata is read; no bodies, attachments or mailbox changes.
export async function scanReplies(roots: Root[], probe = false) {
  const { settings, mailbox } = await replyMailbox();
  if (roots.some(r => !r.replyReference || !r.attemptedAt || r.replyMailbox !== mailbox)) throw new Error('REPLY_REFERENCE_OR_MAILBOX_CHANGED');
  const token = await graphToken(settings);
  const since = roots.length ? new Date(Math.min(...roots.map(r => r.attemptedAt!.getTime()))) : new Date();
  const endpoint = new URL(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/messages`);
  endpoint.searchParams.set('$select', 'subject,from,receivedDateTime');
  endpoint.searchParams.set('$filter', `receivedDateTime ge ${since.toISOString()}`);
  endpoint.searchParams.set('$top', probe ? '1' : '100');
  let next: string | undefined = endpoint.href;
  const matches = new Map<number, Date>();
  for (let page = 0; next && page < 50; page++) {
    const u = new URL(next);
    if (u.origin !== endpoint.origin || u.pathname !== endpoint.pathname || u.username || u.password) throw new Error('REPLY_INVALID_PAGE');
    const response = await fetch(u, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000), redirect: 'error' });
    if (!response.ok) throw new Error(`REPLY_GRAPH_HTTP_${response.status}`);
    const data = await response.json() as { value?: Message[]; '@odata.nextLink'?: string };
    if (!Array.isArray(data.value)) throw new Error('REPLY_INVALID_RESPONSE');
    if (probe) return mailbox;
    for (const msg of data.value) for (const root of roots) {
      if (matchesReply(root, msg)) matches.set(root.id, new Date(msg.receivedDateTime!));
    }
    next = data['@odata.nextLink'];
  }
  // Persist positive matches even if the bounded scan cannot prove absence.
  for (const root of roots) {
    const at = matches.get(root.id);
    if (!at) continue;
    await prisma.$transaction(async tx => {
      await tx.emailCampaignRecipient.updateMany({ where: { id: root.id, replyDetectedAt: null }, data: { sequenceState: 'STOPPED', replyDetectedAt: at } });
      await tx.emailCampaignRecipient.updateMany({ where: { campaignId: root.campaignId, email: root.email, step: { gt: 0 }, status: 'PENDING' }, data: { status: 'STOPPED' } });
    });
  }
  if (next) throw new Error('REPLY_SCAN_PAGE_LIMIT');
  return mailbox;
}
export async function pollReplies() {
  const roots = await prisma.emailCampaignRecipient.findMany({ where: { step: 0, status: 'ACCEPTED', sequenceState: { in: ['ACTIVE','PAUSED'] }, replyReference: { not: null }, replyDetectedAt: null, campaign: { status: { in: ['SCHEDULED','PAUSED'] } } }, orderBy: { id: 'asc' }, take: 500 });
  if (roots.length) await scanReplies(roots);
}
