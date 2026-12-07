import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { sendCrmEmail } from "../settings/smtp.service.js";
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
  return url.origin + "/api/proposal-view";
}
async function context(id:number) {
  const p = await prisma.proposal.findFirst({where:{id,archived:false}});
  if (!p) return null;
  const company = await prisma.companySetting.findFirst({orderBy:{id:"asc"}});
  return { p, values:{client_name:p.recipientName,organization:p.organization,project_title:p.title,proposal_reference:p.reference,company_name:company?.companyName||"EduBridge ERP",total_amount:`${p.currency} ${p.amount.toFixed(2)}`,valid_until:p.validUntil?.toISOString().slice(0,10)||"Not specified"} };
}
function render(value:string, vars:Record<string,string>) { return value.replace(/\{\{([a-z_]+)\}\}/g, (match,key:string)=>vars[key] ?? match); }
function emailHtml(body:string, link:string) { return `<div style="font-family:Arial,sans-serif;color:#25364b;max-width:640px;margin:auto"><div style="background:#0f172a;color:white;padding:20px;border-bottom:4px solid #f59e0b;font-size:19px;font-weight:bold">Commercial proposal</div><div style="padding:22px;border:1px solid #e2e8f0"><div style="line-height:1.6">${esc(body).replace(/\r?\n/g,"<br>")}</div><p style="margin:24px 0"><a href="${esc(link)}" style="background:#0f172a;color:white;padding:12px 20px;text-decoration:none;border-radius:5px">View proposal online</a></p><p style="font-size:12px;color:#64748b">A PDF copy is attached. The private link expires and should not be forwarded.</p></div></div>`; }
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
    return {data:{subject,text,html:emailHtml(text,baseUrl()+"#PREVIEW_ONLY"),attachment:proposalPdfFilename(c.p.title,c.p.reference)}};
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
    try { await sendCrmEmail(body.to,subject,text+"\n\nView proposal: "+link,false,emailHtml(text,link),{filename:proposalPdfFilename(c.p.title,c.p.reference),content:pdf}); }
    catch { await prisma.proposalEmailHistory.update({where:{id:historyId},data:{status:"unknown"}});req.log.warn("Proposal email provider acceptance unknown");return reply.code(502).send({message:"Email acceptance unknown. Check recipient inbox and history before resending."}); }
    await prisma.proposalEmailHistory.update({where:{id:historyId},data:{status:"sent",sentAt:new Date()}});
    return {success:true,message:"Email accepted by provider"};
  });
}

// Public capability link. Fragment stays out of server request URLs and referrers.
export async function publicProposalRoutes(app:FastifyInstance) {
  app.addHook("onSend",async(_req,reply,payload)=>{reply.header("Cache-Control","no-store").header("Referrer-Policy","no-referrer").header("X-Content-Type-Options","nosniff").header("X-Frame-Options","DENY");return payload;});
  app.get("/",async(_req,reply)=>{
    const nonce=randomBytes(18).toString("base64");
    return reply.header("Content-Security-Policy",`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self' about:; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`).type("text/html; charset=utf-8").send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Private proposal | EduBridge ERP</title><style>body{font:16px Arial;color:#0f172a;background:#f1f5f9;margin:0;padding:24px}main{max-width:1000px;margin:auto;background:white;padding:24px;border-top:4px solid #f59e0b}button{background:#0f172a;color:white;padding:12px 20px;border:0;border-radius:5px;cursor:pointer}iframe{width:100%;height:85vh;border:0}</style></head><body><main><h1>Private commercial proposal</h1><p id="message">Open the proposal using your private link.</p><button id="open">View proposal</button><div id="document"></div></main><script nonce="${nonce}">const token=location.hash.slice(1);history.replaceState(null,'',location.pathname);const button=document.getElementById('open'), message=document.getElementById('message');button.addEventListener('click',async()=>{button.disabled=true;try{const response=await fetch(location.pathname.replace(/\/$/,'')+'/open',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token}),cache:'no-store'});if(!response.ok)throw Error();const data=await response.json();const frame=document.createElement('iframe');frame.setAttribute('sandbox','');frame.title='Commercial proposal';frame.srcdoc=data.html;document.getElementById('document').replaceChildren(frame);message.textContent='This is a private copy of the proposal sent to you.';button.hidden=true;}catch{message.textContent='This link is invalid, expired or unavailable. Please contact EduBridge ERP.';button.disabled=false;}});</script></body></html>`);
  });
  app.post("/open",async(req,reply)=>{
    const body=z.object({token:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(req.body);
    if(!body.success)return reply.code(404).send({message:"Proposal unavailable"});
    const h=await prisma.proposalEmailHistory.findUnique({where:{tokenHash:hash(body.data.token)},select:{id:true,status:true,expiresAt:true,revokedAt:true,snapshotHtml:true,proposal:{select:{archived:true}}}});
    if(!h||h.revokedAt||h.expiresAt<=new Date()||h.proposal.archived||!["sent","unknown"].includes(h.status))return reply.code(404).send({message:"Proposal unavailable"});
    await prisma.proposalEmailHistory.updateMany({where:{id:h.id,viewedAt:null},data:{viewedAt:new Date()}});
    return {html:h.snapshotHtml};
  });
}
