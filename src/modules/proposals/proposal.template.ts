import sanitizeHtml from "sanitize-html";
import { prisma } from "../../config/prisma.js";
import fs from "node:fs/promises";
import path from "node:path";

export const defaultTemplate = `<div class="proposal-brand"><p>{{company_logo}}</p><p><strong>{{company_name}}</strong> · COMMERCIAL PROPOSAL</p></div><div class="proposal-hero"><p>PROJECT PROPOSAL</p><h1>{{project_title}}</h1><p>{{proposal_reference}}</p></div><table class="proposal-meta"><tbody><tr><td><strong>PREPARED FOR</strong><br>{{client_name}}<br>{{organization}}</td><td><strong>PREPARED BY</strong><br>{{company_name}}<br>{{company_email}}</td></tr><tr><td><strong>REFERENCE</strong><br>{{proposal_reference}}</td><td><strong>VALID UNTIL</strong><br>{{valid_until}}</td></tr></tbody></table>{{overview_section}}{{scope_section}}{{deliverables_section}}<h2>Commercial investment</h2>{{pricing_table}}<div class="proposal-total"><p>TOTAL PROJECT INVESTMENT</p><h3>{{total_amount}}</h3></div>{{timeline_section}}{{milestones_section}}{{payment_section}}{{terms_section}}<div class="proposal-acceptance"><h2>Proposal acceptance</h2><p>Acceptance is subject to confirmation of the final scope, commercial terms and payment schedule.</p><p>Authorized representative: ____________________</p><p>Date: ____________________</p></div><div class="proposal-footer">CONFIDENTIAL · {{company_name}}<br>{{company_email}} · {{company_website}}</div>`;
const escape = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, c => (({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as Record<string,string>)[c]));
const clean = (html: string) => sanitizeHtml(html, {
  allowedTags: ["div","span","p","br","hr","h1","h2","h3","h4","strong","b","em","i","u","ul","ol","li","table","thead","tbody","tfoot","tr","td","th","blockquote"],
  allowedAttributes: { "*": ["style", "class"], table:["class","style"], td:["colspan","rowspan","style"], th:["colspan","rowspan","style"] },
  allowedClasses: { "*": ["proposal-brand","proposal-hero","proposal-meta","proposal-total","proposal-acceptance","proposal-footer"] },
  allowedStyles: { "*": {
    color: [/^#[0-9a-f]{3,8}$/i], "background-color": [/^#[0-9a-f]{3,8}$/i],
    "text-align": [/^(left|right|center|justify)$/], "font-weight": [/^(normal|bold|[1-9]00)$/],
    "font-size": [/^\d{1,2}(px|pt)$/], "padding": [/^(?:0|\d{1,2}(?:px|pt))(?: (?:0|\d{1,2}(?:px|pt))){0,3}$/], "margin": [/^(?:0|\d{1,2}(?:px|pt))(?: (?:0|\d{1,2}(?:px|pt))){0,3}$/],
    "border": [/^\dpx solid #[0-9a-f]{3,8}$/i], "width": [/^\d{1,3}(?:%|px)$/],
    "min-width": [/^\d{1,3}px$/], "white-space": [/^(normal|nowrap)$/],
    "vertical-align": [/^(top|middle|bottom)$/], "border-collapse": [/^collapse$/],
    "break-inside": [/^avoid$/], "break-after": [/^avoid$/],
    "page-break-inside": [/^avoid$/], "page-break-after": [/^avoid$/]
  }}
});
const section = (v: string) => clean(/<\/?[a-z][^>]*>/i.test(v) ? v : escape(v).replace(/\r?\n/g,"<br>"));
const optionalSection = (heading:string, value:string) => value.trim() ? `<h2>${escape(heading)}</h2>${section(value)}` : "";
type Item = { description: string; amount: string };
type Milestone = { title: string; duration: string; amount: string };
type RenderInput = { title:string; recipientName:string; organization:string; scope:string; deliverables:string; timeline:string; paymentTerms:string; currency:string; amount:unknown; validUntil:unknown; overview?:string; terms?:string; templateHtml?:string; pricingItems?:unknown; milestones?:unknown };
function table(headers:string[], rows:string[][]) { return `<table><thead><tr>${headers.map(x=>`<th>${escape(x)}</th>`).join("")}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(x=>`<td>${escape(x)}</td>`).join("")}</tr>`).join("")}</tbody></table>`; }
export async function renderProposal(p: RenderInput, reference: string) {
  const company = await prisma.companySetting.findFirst({orderBy:{id:"asc"}});
  let logo = "";
  const match = /^\/uploads\/branding\/([\w.-]+\.(png|jpe?g))$/i.exec(company?.logoUrl || "");
  if (match) { try { const file = path.join(process.cwd(),"uploads","branding",match[1]); const stat=await fs.stat(file); if(stat.size<=2*1024*1024) { const bytes=await fs.readFile(file); const png=match[2].toLowerCase()==="png"; if(png ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : bytes[0]===255&&bytes[1]===216) logo=`<img alt="Company logo" style="max-width:180px;max-height:75px" src="data:image/${png?"png":"jpeg"};base64,${bytes.toString("base64")}">`; } } catch { /* missing logo: text branding remains */ } }
  const money = (v:unknown) => `${p.currency} ${Number(v).toLocaleString("en-IN", {minimumFractionDigits:2, maximumFractionDigits:2})}`;
  const items = Array.isArray(p.pricingItems) ? p.pricingItems as Item[] : [];
  const milestones = Array.isArray(p.milestones) ? p.milestones as Milestone[] : [];
  const vars:Record<string,string> = {
    company_name:escape(company?.companyName||"EduBridge ERP"), company_email:escape(company?.email), company_website:escape(company?.website), company_logo:logo,
    project_title:escape(p.title), proposal_reference:escape(reference), client_name:escape(p.recipientName), organization:escape(p.organization),
    valid_until:escape(p.validUntil ? String(p.validUntil instanceof Date ? p.validUntil.toISOString() : p.validUntil).slice(0,10) : "Not specified"),
    project_overview:section(p.overview||""), scope_of_work:section(p.scope), deliverables:section(p.deliverables), timeline:section(p.timeline), payment_terms:section(p.paymentTerms), terms_conditions:section(p.terms||""),
    total_amount:escape(money(p.amount)), pricing_table:table(["Description","Amount"],items.length?items.map(i=>[i.description,money(i.amount)]):[[p.title,money(p.amount)]]),
    milestones_table:table(["Milestone","Duration","Share","Payment"],milestones.map(m=>[m.title,m.duration,Number(p.amount)>0?`${(Number(m.amount)/Number(p.amount)*100).toFixed(2)}%`:"—",money(m.amount)])),
    overview_section:optionalSection("Executive summary",p.overview||""), scope_section:optionalSection("Scope of work",p.scope), deliverables_section:optionalSection("Project deliverables",p.deliverables), timeline_section:optionalSection("Project timeline",p.timeline), payment_section:optionalSection("Payment terms",p.paymentTerms), terms_section:optionalSection("Terms & conditions",p.terms||"")
  };
  vars.milestones_section = milestones.length ? `<h2>Milestones & payment schedule</h2>${vars.milestones_table}` : "";
  // Substitute only in text nodes, never in attributes. User HTML has no scripts, links or remote assets.
  const sanitized=clean(p.templateHtml || defaultTemplate);
  const body=sanitized.split(/(<[^>]*>)/g).map(part=>part.startsWith("<")?part:part.replace(/\{\{([a-z_]+)\}\}/g, (all,key:string)=>vars[key]??all)).join("");
  const title = escape(`EduBridge-${p.title.replace(/[^a-zA-Z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,100)||"Project"}-Proposal`);
  const totalCents = Math.round(Number(p.amount)*100);
  const mismatch = [items,milestones].some(rows=>rows.length && rows.reduce((n,r)=>n+Math.round(Number(r.amount)*100),0)!==totalCents);
  const warning = mismatch ? '<p class="proposal-warning">DRAFT — Pricing or milestone totals are not fully allocated. Review before sharing.</p>' : "";
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><style>@page{size:A4;margin:15mm 16mm;@bottom-center{content:"Page " counter(page) " of " counter(pages);font:9pt Arial;color:#64748b}}*{box-sizing:border-box}body{font:12px Arial,sans-serif;color:#25364b;margin:24px;line-height:1.45;overflow-wrap:anywhere}p{margin:5px 0 8px}ul,ol{margin:6px 0 10px;padding-left:20px}li{margin:3px 0}h1{font-size:29px;line-height:1.15;margin:8px 0}h2{font-size:16px;color:#0f172a;margin:20px 0 8px;border-bottom:1px solid #dbe2ea;padding-bottom:5px;break-after:avoid}h3{font-size:20px;margin:4px 0}table{width:100%;border-collapse:collapse;margin:8px 0 12px}th,td{padding:8px;border-bottom:1px solid #dbe2ea;text-align:left;vertical-align:top}th{background:#e8eef5;color:#0f172a}tr{break-inside:avoid}thead{display:table-header-group}.proposal-brand{border-bottom:3px solid #f59e0b;margin-bottom:12px;padding-bottom:8px;color:#475569;break-inside:avoid}.proposal-hero{background:#0f172a;color:#fff;padding:20px;margin-bottom:12px;break-inside:avoid}.proposal-hero p{color:#fbbf24;font-weight:bold;letter-spacing:.6px}.proposal-meta{background:#f1f5f9;break-inside:avoid}.proposal-meta td{width:50%;padding:10px}.proposal-meta strong{font-size:10px;color:#475569}.proposal-total{background:#0f172a;color:white;padding:12px 16px;text-align:right;break-inside:avoid}.proposal-total p{font-size:10px;color:#fbbf24;letter-spacing:1px}.proposal-acceptance{break-inside:avoid}.proposal-footer{border-top:2px solid #f59e0b;color:#475569;font-size:10px;margin-top:20px;padding-top:8px;break-inside:avoid}.proposal-warning{background:#fff4d6;color:#854d0e;padding:10px;font-weight:bold} @media print{body{margin:0;font-size:11px;line-height:1.38}*{print-color-adjust:exact;-webkit-print-color-adjust:exact}h1,h2,h3,h4{break-after:avoid;page-break-after:avoid}p,li{orphans:2;widows:2}tr{break-inside:avoid;page-break-inside:avoid}td:first-child{overflow-wrap:normal;word-break:normal}table:has(+ div),table:has(+ p){break-after:avoid}div:has(> table:first-child + div:last-child){break-inside:avoid;page-break-inside:avoid}div:has(> h3:first-child):not(:has(table)){break-inside:avoid;page-break-inside:avoid}table{margin-top:5px;margin-bottom:8px}td,th{padding:6px}}</style></head><body>${warning}${body}</body></html>`;
}
