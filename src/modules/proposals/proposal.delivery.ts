import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { sendCrmEmail, type EmailAttachment } from "../settings/smtp.service.js";
import { renderProposal } from "./proposal.template.js";
import { proposalPdfFilename, renderProposalPdf } from "./proposal.pdf.js";

const idSchema = z.coerce.number().int().positive().max(2147483647);
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const esc = (v: string) => v.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c] || c));
const messageInput = z.object({ to: z.string().trim().email().max(254), subject: z.string().trim().min(1).max(191).regex(/^[^\r\n]+$/), body: z.string().trim().min(1).max(12000), updatedAt: z.iso.datetime({offset:true}) }).strict();
const sendInput = messageInput.extend({ requestKey: z.uuid() });
export const historyFields = { id:true, recipient:true, subject:true, status:true, createdAt:true, sentAt:true, viewedAt:true, expiresAt:true, revokedAt:true, proposalUpdatedAt:true } as const;
const defaultSubject = "Proposal: {{project_title}} | {{company_name}}";
const defaultBody = "Hi {{client_name}},\n\nPlease find attached our commercial proposal for {{project_title}} ({{proposal_reference}}). The proposal includes the scope, timeline, investment and payment terms.\n\nWe look forward to your feedback.\n\nThanks & Regards,\n{{company_name}}";
function baseUrl() {
  const url = new URL(process.env.PROPOSAL_PUBLIC_BASE_URL || "https://api-crm.edubridgeerp.in");
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("PROPOSAL_PUBLIC_BASE_URL must be an HTTPS origin");
  // The CRM host proxies this public path to the same API handler.
  return url.origin + (url.hostname === "crm.edubridgeerp.in" ? "/proposal-view" : "/api/proposal-view");
}
async function context(id:number) {
  const p = await prisma.proposal.findFirst({where:{id,archived:false}});
  if (!p) return null;
  const company = await prisma.companySetting.findFirst({orderBy:{id:"asc"}});
  return { p, company, values:{client_name:p.recipientName,organization:p.organization,project_title:p.title,proposal_reference:p.reference,company_name:company?.companyName||"EduBridge ERP",total_amount:`${p.currency} ${Number(p.amount.toFixed(2)).toLocaleString("en-IN",{minimumFractionDigits:2,maximumFractionDigits:2})}`,valid_until:p.validUntil?.toISOString().slice(0,10)||"Not specified"} };
}
function render(value:string, vars:Record<string,string>) { return value.replace(/\{\{([a-z_]+)\}\}/g, (match,key:string)=>vars[key] ?? match); }
async function emailLogo(url: string | null | undefined): Promise<EmailAttachment | undefined> {
  const match = /^\/uploads\/branding\/([\w.-]+\.(png|jpe?g))$/i.exec(url || "");
  if (!match) return undefined;
  try {
    const file = path.join(process.cwd(), "uploads", "branding", match[1]);
    if ((await stat(file)).size > 200000) return undefined;
    const content = await readFile(file);
    const png = match[2].toLowerCase() === "png";
    if (!(png ? content.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : content[0]===255 && content[1]===216)) return undefined;
    return {filename: png ? "company-logo.png" : "company-logo.jpg", content, contentType: png ? "image/png" : "image/jpeg", cid: "proposal-logo@edubridgeerp.in"};
  } catch { return undefined; }
}
type EmailContext = NonNullable<Awaited<ReturnType<typeof context>>>;
function emailHtml(body:string, link:string, c:EmailContext, logo?:EmailAttachment, preview=false) {
  const v=c.values;
  const brand=logo ? `<img src="${preview ? `data:${logo.contentType};base64,${logo.content.toString("base64")}` : `cid:${logo.cid}`}" alt="${esc(v.company_name)}" width="180" style="display:block;width:180px;max-width:100%;height:auto;border:0">` : `<strong style="font-size:22px;color:#102445">${esc(v.company_name)}</strong>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;color:#334155;background:#f1f5f9;padding:16px 8px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;margin:auto;background:#ffffff;border:1px solid #dbe3ed;border-collapse:collapse"><tr><td style="padding:20px 24px;background:#ffffff">${brand}</td></tr><tr><td style="background:#102445;color:#ffffff;padding:24px;border-bottom:4px solid #f59e0b"><div style="font-size:11px;color:#bfdbfe;font-weight:bold;letter-spacing:1px">PRIVATE &amp; CONFIDENTIAL</div><h1 style="font-size:24px;margin:10px 0">Commercial Proposal</h1><div style="font-size:16px;line-height:1.5">${esc(v.project_title)}</div></td></tr><tr><td style="padding:24px"><div style="font-size:14px;line-height:1.7">${esc(body).replace(/\r?\n/g,"<br>")}</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#eff6ff;margin:20px 0;border-collapse:collapse"><tr><td style="padding:16px"><div style="font-size:11px;color:#475569">PROJECT INVESTMENT</div><strong style="font-size:22px;color:#102445">${esc(v.total_amount)}</strong></td><td style="padding:16px"><div style="font-size:11px;color:#475569">VALID UNTIL</div><strong style="color:#102445">${esc(v.valid_until)}</strong></td></tr></table><p style="font-size:12px;color:#64748b">Reference: ${esc(v.proposal_reference)}</p><p style="margin:24px 0"><a href="${esc(link)}" style="display:inline-block;background:#102445;color:#ffffff;padding:13px 22px;text-decoration:none;border-radius:5px;font-weight:bold">View Commercial Proposal</a></p><p style="font-size:12px;color:#64748b;line-height:1.6">A PDF copy is attached. The private link expires and should not be forwarded.</p></td></tr><tr><td style="background:#102445;color:#e2e8f0;text-align:center;padding:20px;font-size:12px;line-height:1.7"><strong style="font-size:16px;color:#ffffff">${esc(v.company_name)}</strong><br>Building Technology. Empowering Businesses.<br>${esc(c.company?.email || "")}<br>${esc(c.company?.website || "")}</td></tr></table></div>`;
}
function ready(sendReadyProposalInput: { safeParse: (value: unknown) => {success:true;data:unknown}|{success:false;error:{issues:{message:string}[]}} }, p:NonNullable<Awaited<ReturnType<typeof context>>>["p"]) {
  return sendReadyProposalInput.safeParse({clientId:p.clientId,recipientName:p.recipientName,recipientEmail:p.recipientEmail,organization:p.organization,title:p.title,scope:p.scope,deliverables:p.deliverables,timeline:p.timeline,paymentTerms:p.paymentTerms,currency:p.currency,amount:p.amount.toFixed(2),validUntil:p.validUntil?.toISOString().slice(0,10)||null,overview:p.overview||"",terms:p.terms||"",templateHtml:p.templateHtml||"",pricingItems:p.pricingItems??[],milestones:p.milestones??[]});
}
// Register inside the existing authenticated admin proposal scope.
export function registerProposalDelivery(app:FastifyInstance, sendReadyProposalInput: Parameters<typeof ready>[0]) {
  app.get<{Params:{id:string}}>("/:id/email-composer",async(req,reply)=>{
    const id=idSchema.safeParse(req.params.id); if(!id.success)return reply.code(400).send({message:"Invalid ID"});
    const c=await context(id.data); if(!c)return reply.code(404).send({message:"Active proposal not found"});
    const templates=await prisma.emailTemplate.findMany({where:{category:"sales",active:true,format:"text"},select:{id:true,name:true,subject:true,body:true},orderBy:{updatedAt:"desc"},take:50});
    return {data:{to:c.p.recipientEmail,subject:defaultSubject,body:defaultBody,updatedAt:c.p.updatedAt.toISOString(),templates}};
  });
  app.post<{Params:{id:string}}>("/:id/email-preview",async(req,reply)=>{
    const id=idSchema.safeParse(req.params.id), body=messageInput.safeParse(req.body); if(!id.success||!body.success)return reply.code(400).send({message:"Invalid email fields"});
    const c=await context(id.data); if(!c)return reply.code(404).send({message:"Active proposal not found"});
    if(c.p.updatedAt.toISOString()!==body.data.updatedAt)return reply.code(409).send({message:"Proposal changed; reopen composer"});
    const subject=render(body.data.subject,c.values).replace(/[\r\n]/g," ").slice(0,191), text=render(body.data.body,c.values);
    return {data:{subject,text,html:emailHtml(text,baseUrl()+"#PREVIEW_ONLY",c,await emailLogo(c.company?.logoUrl),true),attachment:proposalPdfFilename(c.p.title,c.p.reference)}};
  });
  app.get<{Params:{id:string}}>("/:id/email-history",async(req,reply)=>{
    const id=idSchema.safeParse(req.params.id); if(!id.success)return reply.code(400).send({message:"Invalid ID"});
    return {data:await prisma.proposalEmailHistory.findMany({where:{proposalId:id.data},select:historyFields,orderBy:{id:"desc"},take:100})};
  });
  app.post<{Params:{id:string;historyId:string}}>("/:id/email-history/:historyId/revoke",async(req,reply)=>{
    const id=idSchema.safeParse(req.params.id), h=idSchema.safeParse(req.params.historyId); if(!id.success||!h.success)return reply.code(400).send({message:"Invalid ID"});
    const result=await prisma.proposalEmailHistory.updateMany({where:{id:h.data,proposalId:id.data,revokedAt:null},data:{revokedAt:new Date()}});
    if(!result.count)return reply.code(404).send({message:"Active link not found"});return {success:true};
  });
  app.post<{Params:{id:string}}>("/:id/send-email",async(req,reply)=>{
    const id=idSchema.safeParse(req.params.id), parsed=sendInput.safeParse(req.body); if(!id.success||!parsed.success)return reply.code(400).send({message:"Invalid email fields"});
    const body=parsed.data;
    const previous=await prisma.proposalEmailHistory.findUnique({where:{requestKey:body.requestKey},select:{proposalId:true,status:true}});
    if(previous)return reply.code(409).send({message:previous.proposalId===id.data?`Request already recorded (${previous.status}). Check history before resending.`:"Request already used"});
    const c=await context(id.data); if(!c)return reply.code(404).send({message:"Active proposal not found"});
    if(c.p.updatedAt.toISOString()!==body.updatedAt)return reply.code(409).send({message:"Proposal changed; reopen composer"});
    const valid=ready(sendReadyProposalInput,c.p); if(!valid.success)return reply.code(400).send({message:"Proposal is not ready: "+valid.error.issues.map(i=>i.message).join("; "),issues:valid.error.issues});
    if(c.p.amount.lte(0))return reply.code(400).send({message:"Quoted amount must be positive"});
    const expiresAt=new Date(Math.min(Date.now()+30*86400000,c.p.validUntil?c.p.validUntil.getTime()+86400000-1:Infinity));
    if(expiresAt.getTime()<=Date.now())return reply.code(400).send({message:"Proposal validity has expired"});
    const token=randomBytes(32).toString("hex"), link=baseUrl()+"#"+token;
    const subject=render(body.subject,c.values).replace(/[\r\n]/g," ").slice(0,191), text=render(body.body,c.values);
    let snapshotHtml:string, pdf:Buffer;
    try { snapshotHtml=await renderProposal({...c.p,overview:c.p.overview||"",terms:c.p.terms||"",templateHtml:c.p.templateHtml||""},c.p.reference); pdf=await renderProposalPdf(snapshotHtml); }
    catch { return reply.code(503).send({message:"PDF generation failed or is busy. No email was sent."}); }
    if(pdf.length>2500000)return reply.code(400).send({message:"PDF exceeds email attachment limit (2.5 MB). No email was sent."});
    // Prevent sending a stale snapshot if the proposal changed during PDF generation.
    if(!await prisma.proposal.findFirst({where:{id:id.data,archived:false,updatedAt:c.p.updatedAt},select:{id:true}}))return reply.code(409).send({message:"Proposal changed; reopen composer"});
    let historyId:number;
    try { const h=await prisma.proposalEmailHistory.create({data:{proposalId:id.data,requestKey:body.requestKey,tokenHash:hash(token),recipient:body.to,subject,status:"pending",snapshotHtml,proposalUpdatedAt:c.p.updatedAt,sentBy:req.user.id,expiresAt},select:{id:true}});historyId=h.id; }
    catch(err) { if((err as {code?:string}).code==="P2002")return reply.code(409).send({message:"Request already recorded. Check history before resending."});throw err; }
    try { const logo=await emailLogo(c.company?.logoUrl); await sendCrmEmail(body.to,subject,text+"\n\nView proposal: "+link,false,emailHtml(text,link,c,logo),{filename:proposalPdfFilename(c.p.title,c.p.reference),content:pdf},logo); }
    catch { await prisma.proposalEmailHistory.update({where:{id:historyId},data:{status:"unknown"}});req.log.warn("Proposal email provider acceptance unknown");return reply.code(502).send({message:"Email acceptance unknown. Check recipient inbox and history before resending."}); }
    await prisma.proposalEmailHistory.update({where:{id:historyId},data:{status:"sent",sentAt:new Date()}});
    return {success:true,message:"Email accepted by provider"};
  });
}

// Public capability link. Fragment stays out of server request URLs and referrers.
export async function publicProposalRoutes(app:FastifyInstance) {
  app.addHook("onSend",async(_req,reply,payload)=>{reply.header("Cache-Control","no-store").header("Referrer-Policy","no-referrer").header("X-Content-Type-Options","nosniff").header("X-Frame-Options","DENY");return payload;});
  const tokenInput=z.object({token:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
  async function lookup(token:string) {
    const h=await prisma.proposalEmailHistory.findUnique({where:{tokenHash:hash(token)},select:{id:true,status:true,subject:true,expiresAt:true,revokedAt:true,snapshotHtml:true,proposal:{select:{archived:true,reference:true}}}});
    return !h||h.revokedAt||h.expiresAt<=new Date()||h.proposal.archived||!["sent","unknown"].includes(h.status)?null:h;
  }
  app.get("/",async(_req,reply)=>{
    const nonce=randomBytes(18).toString("base64");
    return reply.header("Content-Security-Policy",`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self' about:; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`).type("text/html; charset=utf-8").send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Proposal portal | EduBridge ERP</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#eef2f7;color:#142238;font:16px/1.6 Arial,sans-serif}header{background:#0f172a;color:white;border-bottom:4px solid #f59e0b}header .wrap{display:flex;align-items:center;justify-content:space-between;padding:18px 24px;gap:16px}.wrap{max-width:1120px;margin:auto}.brand{font-size:22px;font-weight:700;letter-spacing:.2px}.brand span{color:#fbbf24}.tag{font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#cbd5e1}main{padding:44px 24px}.card{background:white;border:1px solid #dce4ed;border-radius:16px;padding:36px;box-shadow:0 12px 38px #0f172a0d}.intro{max-width:700px;margin:auto}.eyebrow{color:#946000;font-size:12px;letter-spacing:1.4px;font-weight:700;text-transform:uppercase}h1{font-size:clamp(26px,4vw,38px);line-height:1.2;margin:12px 0}p{margin:12px 0;color:#475569}.actions{display:flex;gap:12px;flex-wrap:wrap;margin:24px 0 10px}button{font:inherit;font-weight:700;border:1px solid #0f172a;border-radius:8px;background:#0f172a;color:white;padding:12px 20px;cursor:pointer}button.secondary{background:white;color:#0f172a}button:disabled{opacity:.55;cursor:wait}button:focus-visible{outline:3px solid #f59e0b;outline-offset:3px}.note{font-size:13px;color:#64748b}.notice{background:#f1f5f9;padding:14px 18px;border-radius:8px;font-size:14px}iframe{display:block;width:100%;height:78vh;min-height:440px;border:1px solid #dce4ed;border-radius:8px;background:white;margin-top:22px}footer{text-align:center;padding:0 24px 36px;font-size:13px;color:#64748b}footer a{color:#334155} [hidden]{display:none!important}@media(max-width:600px){main{padding:24px 12px}.card{padding:20px}header .wrap{padding:14px}.tag{font-size:10px}iframe{height:75vh;min-height:350px}.actions button{width:100%}}
</style></head><body><header><div class="wrap"><div class="brand">EduBridge <span>ERP</span></div><div class="tag">Client proposal portal</div></div></header>
<main class="wrap"><section class="card intro" id="card"><div class="eyebrow">Private &amp; confidential</div><h1 id="heading">Your commercial proposal</h1><p id="message" role="status" aria-live="polite">Welcome. Review the project scope, investment and payment schedule prepared for you by EduBridge ERP.</p><div class="actions"><button id="open" type="button">View proposal</button><button id="download" class="secondary" type="button" hidden>Download PDF</button></div><p class="note" id="note">No account is required. This private link is intended only for its recipient.</p><div id="details" class="notice" hidden></div><div id="document"></div></section></main><footer>EduBridge ERP &middot; Confidential client communication<br><a href="mailto:info@edubridgeerp.in">Contact our team</a></footer>
<script nonce="${nonce}">
const token=location.hash.slice(1);history.replaceState(null,'',location.pathname);const endpoint=location.pathname.replace(/\\/$/,'');const openButton=document.getElementById('open'),downloadButton=document.getElementById('download'),message=document.getElementById('message');let filename='EduBridge-Proposal.pdf';
const request=path=>fetch(endpoint+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token}),cache:'no-store',credentials:'omit'});
if(!/^[a-f0-9]{64}$/.test(token)){openButton.disabled=true;message.textContent='Please reopen the original private link from your email.';}
openButton.addEventListener('click',async()=>{openButton.disabled=true;message.textContent='Opening your proposal…';try{const response=await request('/open');if(!response.ok)throw Error();const data=await response.json();const frame=document.createElement('iframe');frame.setAttribute('sandbox','');frame.title='Commercial proposal';frame.srcdoc=data.html;document.getElementById('document').replaceChildren(frame);document.getElementById('card').classList.remove('intro');document.getElementById('heading').textContent=data.subject||'Your commercial proposal';const details=document.getElementById('details');details.textContent='Reference: '+data.reference+'  •  Link expires: '+new Date(data.expiresAt).toLocaleDateString();details.hidden=false;filename=data.filename||filename;message.textContent='Review the private copy of the proposal below, or download it as a PDF.';openButton.hidden=true;downloadButton.hidden=false;}catch{message.textContent='This link is invalid, expired or unavailable. Please contact EduBridge ERP.';openButton.disabled=false;}});
downloadButton.addEventListener('click',async()=>{downloadButton.disabled=true;message.textContent='Preparing your PDF…';try{const response=await request('/pdf');if(!response.ok)throw Error();const blob=await response.blob();if(blob.type!=='application/pdf')throw Error();const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);message.textContent='Your PDF is ready.';}catch{message.textContent='PDF unavailable. Please retry or use the attachment in your email.';}finally{downloadButton.disabled=false;}});
</script></body></html>`);
  });
  app.post("/open",async(req,reply)=>{
    const body=tokenInput.safeParse(req.body);
    if(!body.success)return reply.code(404).send({message:"Proposal unavailable"});
    const h=await lookup(body.data.token);
    if(!h)return reply.code(404).send({message:"Proposal unavailable"});
    await prisma.proposalEmailHistory.updateMany({where:{id:h.id,viewedAt:null},data:{viewedAt:new Date()}});
    return {html:h.snapshotHtml,subject:h.subject,reference:h.proposal.reference,expiresAt:h.expiresAt,filename:proposalPdfFilename("Proposal",h.proposal.reference)};
  });
  app.post("/pdf",async(req,reply)=>{
    const body=tokenInput.safeParse(req.body);
    if(!body.success)return reply.code(404).send({message:"Proposal unavailable"});
    const h=await lookup(body.data.token);
    if(!h)return reply.code(404).send({message:"Proposal unavailable"});
    try {
      const pdf=await renderProposalPdf(h.snapshotHtml);
      if(!await lookup(body.data.token))return reply.code(404).send({message:"Proposal unavailable"});
      return reply.type("application/pdf").header("Content-Disposition",`attachment; filename="${proposalPdfFilename("Proposal",h.proposal.reference)}"`).send(pdf);
    } catch {return reply.code(503).send({message:"PDF temporarily unavailable"});}
  });
}
