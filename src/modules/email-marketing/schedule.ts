export const IST_OFFSET_MS = 330 * 60000;
export function istParts(now: Date) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return { day: String(ist.getUTCDay()), minute: ist.getUTCHours() * 60 + ist.getUTCMinutes(), dayStart: new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS) };
}
export type SendingWindow = { windowStartMinute: number; windowEndMinute: number; sendingDays: string };
export function isSendingTime(now: Date, window: SendingWindow) {
  const { day, minute } = istParts(now);
  return window.sendingDays.includes(day) && minute >= window.windowStartMinute && minute < window.windowEndMinute;
}
export function nextSendingTime(start: Date, window: SendingWindow): Date {
  const { dayStart } = istParts(start);
  for (let i = 0; i <= 7; i++) {
    const date = new Date(dayStart.getTime() + i * 86400000);
    const candidate = new Date(Math.max(start.getTime(), date.getTime() + window.windowStartMinute * 60000));
    if (candidate.getTime() < date.getTime() + window.windowEndMinute * 60000 && isSendingTime(candidate, window)) return candidate;
  }
  throw new Error('Invalid sending window');
}
