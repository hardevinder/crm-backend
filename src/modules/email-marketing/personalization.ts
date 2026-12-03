export type PersonalizationLead = { schoolName?: string | null; contactPerson?: string | null; principalName?: string | null; city?: string | null; state?: string | null; institutionGroup?: string | null };
const clean = (v?: string | null) => (v ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
const escapeHtml = (v: string) => v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
export function personalize(content: { subject: string; body: string }, lead: PersonalizationLead) {
  const name = clean(lead.schoolName), person = clean(lead.contactPerson) || clean(lead.principalName);
  const team = lead.institutionGroup === 'SCHOOL' ? 'School Administration Team' : 'Admissions Team';
  const values: Record<string, string> = { institutionName: name || 'your institution', contactPerson: person || team, city: clean(lead.city), state: clean(lead.state), greeting: `Dear ${person || (name ? name + ' ' + team : team)},` };
  const replace = (text: string, html: boolean) => text.replace(/\{\{\s*(institutionName|contactPerson|city|state|greeting)\s*\}\}/g, (_, key: string) => html ? escapeHtml(values[key]) : values[key]);
  return { subject: clean(replace(content.subject, false)).slice(0, 191), body: replace(content.body, true) };
}
