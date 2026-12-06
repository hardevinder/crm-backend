import sanitizeHtml from "sanitize-html";
import { prisma } from "../../config/prisma.js";
import fs from "node:fs/promises";
import path from "node:path";

export const defaultTemplate = `<div style="color:#17365d"><p>{{company_logo}}</p><h1>{{project_title}}</h1><p>COMMERCIAL PROPOSAL · {{proposal_reference}}</p><p>Prepared for {{client_name}} · {{organization}}</p><p>Valid until: {{valid_until}}</p><hr><h2>Project overview</h2>{{project_overview}}<h2>Scope of work</h2>{{scope_of_work}}<h2>Deliverables</h2>{{deliverables}}<h2>Commercial proposal</h2>{{pricing_table}}<h3>Total: {{total_amount}}</h3><h2>Timeline</h2>{{timeline}}<h2>Milestones & payment schedule</h2>{{milestones_table}}<h2>Payment terms</h2>{{payment_terms}}<h2>Terms & conditions</h2>{{terms_conditions}}<hr><p>{{company_name}} · {{company_email}} · {{company_website}}</p></div>`;
const escape = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, c => (({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as Record<string,string>)[c]));
const clean = (html: string) => sanitizeHtml(html, {
  allowedTags: ["div","span","p","br","hr","h1","h2","h3","h4","strong","b","em","i","u","ul","ol","li","table","thead","tbody","tfoot","tr","td","th","blockquote"],
  allowedAttributes: { "*": ["style"], td:["colspan","rowspan","style"], th:["colspan","rowspan","style"] },
  allowedStyles: { "*": {
    color: [/^#[0-9a-f]{3,8}$/i], "background-color": [/^#[0-9a-f]{3,8}$/i],
    "text-align": [/^(left|right|center|justify)$/], "font-weight": [/^(normal|bold|[1-9]00)$/],
    "font-size": [/^\d{1,2}(px|pt)$/], "padding": [/^\d{1,2}(px|pt)$/], "margin": [/^\d{1,2}(px|pt)$/],
    "border": [/^\dpx solid #[0-9a-f]{3,8}$/i], "width": [/^\d{1,3}%$/]
  }}
});
const section = (v: string) => clean(v.replace(/\r?\n/g,"<br>"));
type Item = { description: string; amount: string };
type Milestone = { title: string; duration: string; amount: string };
type RenderInput = { title:string; recipientName:string; organization:string; scope:string; deliverables:string; timeline:string; paymentTerms:string; currency:string; amount:unknown; validUntil:unknown; overview?:string; terms?:string; templateHtml?:string; pricingItems?:unknown; milestones?:unknown };
function table(headers:string[], rows:string[][]) { return `<table><thead><tr>${headers.map(x=>`<th>${escape(x)}</th>`).join("")}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(x=>`<td>${escape(x)}</td>`).join("")}</tr>`).join("")}</tbody></table>`; }
export async function renderProposal(p: RenderInput, reference: string) {
  const company = await prisma.companySetting.findFirst({orderBy:{id:"asc"}});
  let logo = "";
  const match = /^\/uploads\/branding\/([\w.-]+\.(png|jpe?g))$/i.exec(company?.logoUrl || "");
  if (match) { try { const file = path.join(process.cwd(),"uploads","branding",match[1]); const stat=await fs.stat(file); if(stat.size<=2*1024*1024) { const bytes=await fs.readFile(file); const png=match[2].toLowerCase()==="png"; if(png ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : bytes[0]===255&&bytes[1]===216) logo=`<img alt="Company logo" style="max-width:180px;max-height:75px" src="data:image/${png?"png":"jpeg"};base64,${bytes.toString("base64")}">`; } } catch { /* missing logo: text branding remains */ } }
  const money = (v:unknown) => `${p.currency} ${Number(v).toFixed(2)}`;
  const items = Array.isArray(p.pricingItems) ? p.pricingItems as Item[] : [];
  const milestones = Array.isArray(p.milestones) ? p.milestones as Milestone[] : [];
  const vars:Record<string,string> = {
    company_name:escape(company?.companyName||"EduBridge ERP"), company_email:escape(company?.email), company_website:escape(company?.website), company_logo:logo,
    project_title:escape(p.title), proposal_reference:escape(reference), client_name:escape(p.recipientName), organization:escape(p.organization),
    valid_until:escape(p.validUntil ? String(p.validUntil instanceof Date ? p.validUntil.toISOString() : p.validUntil).slice(0,10) : "Not specified"),
    project_overview:section(p.overview||""), scope_of_work:section(p.scope), deliverables:section(p.deliverables), timeline:section(p.timeline), payment_terms:section(p.paymentTerms), terms_conditions:section(p.terms||""),
    total_amount:escape(money(p.amount)), pricing_table:table(["Description","Amount"],items.length?items.map(i=>[i.description,money(i.amount)]):[[p.title,money(p.amount)]]),
    milestones_table:table(["Milestone","Duration","Payment"],milestones.map(m=>[m.title,m.duration,money(m.amount)]))
  };
  // Substitute only in text nodes, never in attributes. User HTML has no scripts, links or remote assets.
  const sanitized=clean(p.templateHtml || defaultTemplate);
  const body=sanitized.split(/(<[^>]*>)/g).map(part=>part.startsWith("<")?part:part.replace(/\{\{([a-z_]+)\}\}/g, (all,key:string)=>vars[key]??all)).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><style>@page{size:A4;margin:16mm}body{font:14px Arial,sans-serif;color:#182638;margin:24px;line-height:1.55}h1{font-size:30px}h2{font-size:19px;color:#17365d;margin-top:25px;break-after:avoid}table{width:100%;border-collapse:collapse;margin:10px 0}th,td{padding:9px;border:1px solid #dbe2ea;text-align:left;overflow-wrap:anywhere}th{background:#eef3f8}tr{break-inside:avoid}thead{display:table-header-group}*{box-sizing:border-box} @media print{body{margin:0}*{print-color-adjust:exact}}</style></head><body>${body}</body></html>`;
}
