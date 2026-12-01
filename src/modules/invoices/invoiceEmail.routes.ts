import { receiptSample } from '../payments/receiptTemplate.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { createInvoicePdfBuffer } from './invoicePdf.controller.js';
import { sendCrmEmail } from '../settings/smtp.service.js';
import { renderHtml, starterHtml, subjectLine } from './emailHtml.js';
const defaults = { id: 0, name: 'Professional Invoice', category: 'invoice', active: true, subject: 'Invoice {{invoice_number}} | {{company_name}}', body: starterHtml, format:'html', logoUrl:null, defaultInvoice:false };
const schema = z.object({name:z.string().trim().min(1).max(191),category:z.enum(['invoice','accounts','marketing','sales','payment_receipt']),subject:z.string().trim().min(1).max(191).regex(/^[^\r\n]+$/),body:z.string().trim().min(1).max(100000),active:z.boolean(),format:z.enum(['text','html']).default('text'),logoUrl:z.string().max(1000).refine(x=>!x||/^https:\/\//i.test(x)).nullable().optional(),defaultInvoice:z.boolean().default(false)});
const sendSchema=z.object({templateId:z.number().int().nonnegative(),to:z.string().email().max(191),subject:z.string().trim().min(1).max(191).regex(/^[^\r\n]+$/),body:z.string().trim().min(1).max(100000)});
const esc=(x:unknown)=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]||c));
const money=(n:unknown)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(Number(n));
const date=(d:Date)=>d.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Kolkata'});
const render=(s:string,v:Record<string,string>)=>s.replace(/\{\{\s*(\w+)\s*\}\}/g,(_,k:string)=>v[k]??`{{${k}}}`);
function brandValues(company:Awaited<ReturnType<typeof prisma.companySetting.findFirst>>){
 let logo_url='';try{const url=new URL(company?.logoUrl||'',env.PUBLIC_ASSET_URL);if(company?.logoUrl&&url.protocol==='https:')logo_url=url.href;}catch{}
 return {company_name:company?.companyName||'EduBridge ERP',company_email:company?.email||'',company_phone:company?.phone||'',company_website:company?.website||'',logo_url,primary_color:/^#[0-9a-f]{6}$/i.test(company?.primaryColor||'')?company!.primaryColor:'#1D4ED8'};
}
async function sampleValues(){return {...receiptSample,...brandValues(await prisma.companySetting.findFirst({orderBy:{id:'asc'}})),client_name:'Sample Institution',client_email:'sample@example.com',invoice_number:'EB-INV-DEMO',invoice_date:'01 Dec 2026',due_date:'15 Dec 2026',invoice_amount:'₹12,000.00',paid_amount:'₹2,000.00',outstanding_amount:'₹10,000.00'};}
async function context(id:number){
 const invoice=await prisma.clientInvoice.findUnique({where:{id},include:{client:true,subscription:true,payments:{orderBy:{paymentDate:'asc'}}}});
 if(!invoice)return null;
 const company=await prisma.companySetting.findFirst({orderBy:{id:'asc'}});
 const values={...brandValues(company),client_email:invoice.client.email||'',paid_amount:money(invoice.paidAmount),client_name:invoice.client.clientName,invoice_number:invoice.invoiceNo,invoice_date:date(invoice.invoiceDate),due_date:date(invoice.dueDate),invoice_amount:money(invoice.totalAmount),outstanding_amount:money(invoice.balanceAmount),company_name:company?.companyName||'EduBridge ERP'};
 return {invoice,company,values};
}
function branded(c:NonNullable<Awaited<ReturnType<typeof context>>>,body:string){
 const {company,values:v}=c;
 const color=/^#[0-9a-f]{6}$/i.test(company?.primaryColor||'')?company!.primaryColor:'#1D4ED8';
 let logo=''; try{const u=new URL(company?.logoUrl||'',env.PUBLIC_ASSET_URL);if(company?.logoUrl&&u.protocol==='https:')logo=`<img src="${esc(u.href)}" alt="" width="120" style="max-height:70px;object-fit:contain">`;}catch{/* no logo */}
 const rows=[['Invoice number',v.invoice_number],['Invoice date',v.invoice_date],['Due date',v.due_date],['Invoice amount',v.invoice_amount],['Outstanding',v.outstanding_amount]];
 return `<div style="background:#f1f5f9;padding:24px;font-family:Arial,sans-serif;color:#172033"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;margin:auto;background:white;border:1px solid #e2e8f0"><tr><td style="padding:24px;background:${color};color:white">${logo}<h2 style="margin:8px 0">${esc(v.company_name)}</h2><p style="margin:0">Invoice notification</p></td></tr><tr><td style="padding:28px;line-height:1.65"><h2>Your invoice is ready</h2><p>${esc(body).replace(/\n/g,'<br>')}</p><table width="100%" cellpadding="9" cellspacing="0" style="background:#f8fafc">${rows.map(([k,x])=>`<tr><td>${esc(k)}</td><td align="right"><strong>${esc(x)}</strong></td></tr>`).join('')}</table><p>Invoice PDF attached.</p></td></tr><tr><td style="padding:20px;background:#e2e8f0;font-size:13px">${esc(v.company_name)}<br>${esc(company?.website)}<br>${esc(company?.email)}</td></tr></table></div>`;
}
export default async function invoiceEmailRoutes(app:FastifyInstance){
 app.addHook('preHandler',app.authenticate);
 app.addHook('preHandler',async(req,reply)=>{if(!['admin','superadmin','accounts'].includes(req.user.role))return reply.code(403).send({message:'Forbidden'});});
 app.post('/email-templates/logo',async(req,reply)=>{
  if(!['admin','superadmin'].includes(req.user.role))return reply.code(403).send({message:'Forbidden'});
  try {
   const origin=new URL(env.PUBLIC_ASSET_URL);
   if(origin.protocol!=='https:')return reply.code(400).send({message:'Configure PUBLIC_ASSET_URL as the public HTTPS backend URL before uploading email logos.'});
   const file=await req.file({limits:{fileSize:2*1024*1024,files:1}});
   if(!file)return reply.code(400).send({message:'Select a PNG or JPEG logo.'});
   const buffer=await file.toBuffer();
   if(file.file.truncated||buffer.length>2*1024*1024)return reply.code(400).send({message:'Logo must be at most 2 MB.'});
   const png=file.mimetype==='image/png'&&buffer.length>24&&buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&buffer.toString('ascii',12,16)==='IHDR';
   const jpeg=file.mimetype==='image/jpeg'&&buffer.length>4&&buffer[0]===255&&buffer[1]===216&&buffer[2]===255&&buffer[buffer.length-2]===255&&buffer[buffer.length-1]===217;
   if(!png&&!jpeg)return reply.code(400).send({message:'Only PNG and JPEG logos are supported.'});
   const name=`email-logo-${randomUUID()}.${png?'png':'jpg'}`;
   const dir=path.join(process.cwd(),'uploads','branding');
   await fs.mkdir(dir,{recursive:true});
   await fs.writeFile(path.join(dir,name),buffer,{flag:'wx'});
   return {data:{logoUrl:new URL(`/uploads/branding/${name}`,origin).href}};
  }catch{req.log.warn('Email template logo upload failed');return reply.code(400).send({message:'Logo upload failed. Select a PNG or JPEG under 2 MB.'});}
 });
 app.get('/email-templates',async()=>({data:[defaults,...await prisma.emailTemplate.findMany({orderBy:{id:'desc'}})]}));
 app.post('/email-templates',async(req,reply)=>{if(req.user.role==='accounts')return reply.code(403).send({message:'Forbidden'});const p=schema.safeParse(req.body);if(!p.success)return reply.code(400).send({message:'Invalid template'});const data={...p.data,defaultInvoice:p.data.active&&p.data.category==='invoice'&&p.data.defaultInvoice};return {data:await prisma.$transaction(async tx=>{if(data.defaultInvoice)await tx.emailTemplate.updateMany({where:{defaultInvoice:true},data:{defaultInvoice:false}});return tx.emailTemplate.create({data});})};});
 app.put<{Params:{id:string}}>('/email-templates/:id',async(req,reply)=>{if(req.user.role==='accounts')return reply.code(403).send({message:'Forbidden'});const p=schema.safeParse(req.body);const id=Number(req.params.id);if(!p.success||!Number.isSafeInteger(id)||id<1)return reply.code(400).send({message:'Invalid template'});const data={...p.data,defaultInvoice:p.data.active&&p.data.category==='invoice'&&p.data.defaultInvoice};const result=await prisma.$transaction(async tx=>{const result=await tx.emailTemplate.updateMany({where:{id},data});if(result.count&&data.defaultInvoice)await tx.emailTemplate.updateMany({where:{defaultInvoice:true,id:{not:id}},data:{defaultInvoice:false}});return result;});if(!result.count)return reply.code(404).send({message:'Template not found'});return {success:true};});
 app.delete<{Params:{id:string}}>('/email-templates/:id',async(req,reply)=>{if(req.user.role==='accounts')return reply.code(403).send({message:'Forbidden'});const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return reply.code(400).send({message:'Invalid template'});const result=await prisma.emailTemplate.deleteMany({where:{id,active:false}});if(!result.count)return reply.code(400).send({message:'Only saved draft templates can be deleted'});return {success:true};});
 app.post('/email-templates/preview',async(req,reply)=>{if(req.user.role==='accounts')return reply.code(403).send({message:'Forbidden'});const p=schema.safeParse(req.body);if(!p.success)return reply.code(400).send({message:'Invalid template'});const v=await sampleValues();if(p.data.logoUrl)v.logo_url=p.data.logoUrl;return {data:{subject:subjectLine(p.data.subject,v),html:p.data.format==='html'?renderHtml(p.data.body,v):`<p>${esc(render(p.data.body,v)).replace(/\n/g,'<br>')}</p>`}};});
 app.post('/email-templates/send-test',async(req,reply)=>{if(req.user.role==='accounts')return reply.code(403).send({message:'Forbidden'});const p=schema.extend({to:z.string().email().max(191)}).safeParse(req.body);if(!p.success)return reply.code(400).send({message:'Invalid template or recipient'});const v=await sampleValues();if(p.data.logoUrl)v.logo_url=p.data.logoUrl;const text=p.data.format==='html'?'Sample template email; no real invoice is attached.':render(p.data.body,v);try{await sendCrmEmail(p.data.to,('[TEST] '+subjectLine(p.data.subject,v)).slice(0,191),text,true,p.data.format==='html'?renderHtml(p.data.body,v):undefined);return {success:true,message:'Test accepted by provider; no PDF attached.'};}catch{req.log.warn('Template test email failed or acceptance unknown');return reply.code(502).send({message:'Test failed or acceptance unknown. Check inbox before retrying.'});}});
 app.get<{Params:{id:string}}>('/invoices/:id/email-history',async(req,reply)=>{const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return reply.code(400).send({message:'Invalid invoice'});return {data:await prisma.invoiceEmailHistory.findMany({where:{invoiceId:id},orderBy:{id:'desc'},take:50})};});
 app.post<{Params:{id:string}}>('/invoices/:id/email-preview',async(req,reply)=>{const id=Number(req.params.id);const p=z.object({templateId:z.number().int().nonnegative(),body:z.string().max(100000).optional(),subject:z.string().max(191).optional()}).safeParse(req.body);if(!p.success||!Number.isSafeInteger(id)||id<1)return reply.code(400).send({message:'Invalid request'});const c=await context(id);if(!c)return reply.code(404).send({message:'Invoice not found'});const t=p.data.templateId===0?defaults:await prisma.emailTemplate.findUnique({where:{id:p.data.templateId}});if(!t||!t.active||t.category!=='invoice')return reply.code(400).send({message:'Select an active invoice template'});const v={...c.values,...(t.logoUrl?{logo_url:t.logoUrl}:{})};const body=p.data.body??t.body;const subject=p.data.subject??t.subject;return {data:{to:c.invoice.client.email||'',subject,body,previewSubject:subjectLine(subject,v),format:t.format,html:t.format==='html'?renderHtml(body,v):branded(c,render(body,v))}};});
 app.post<{Params:{id:string}}>('/invoices/:id/send-email',async(req,reply)=>{const id=Number(req.params.id);const p=sendSchema.safeParse(req.body);if(!p.success||!Number.isSafeInteger(id)||id<1)return reply.code(400).send({message:'Invalid email request'});const c=await context(id);if(!c)return reply.code(404).send({message:'Invoice not found'});const t=p.data.templateId===0?defaults:await prisma.emailTemplate.findUnique({where:{id:p.data.templateId}});if(!t||!t.active||t.category!=='invoice')return reply.code(400).send({message:'Select an active invoice template'});const {to,body}=p.data;const v={...c.values,...(t.logoUrl?{logo_url:t.logoUrl}:{})};const subject=subjectLine(p.data.subject,v);const text=t.format==='html'?'Please find your invoice attached.':render(body,v);const html=t.format==='html'?renderHtml(body,v):branded(c,text);const history=await prisma.invoiceEmailHistory.create({data:{invoiceId:id,recipient:to,subject,templateName:t.name,sentBy:req.user.id,status:'pending'}});
 try{const pdf=Buffer.from(await createInvoicePdfBuffer(c.invoice));await sendCrmEmail(to,subject,text,false,html,{filename:c.invoice.invoiceNo.replace(/[^\w.-]/g,'-')+'.pdf',content:pdf});}catch(e){const x=e as {code?:string;message?:string};const code=x.code||x.message||'';const safe=/^(ATTACHMENT_TOO_LARGE|GRAPH_(TOKEN|SEND)_HTTP_\d{3}|EAUTH|ETIMEDOUT|ECONNECTION|ESOCKET|EDNS)$/.test(code)?code:'EMAIL_ERROR';req.log.warn({code:safe,invoiceId:id},'Invoice email failed or acceptance unknown');await prisma.invoiceEmailHistory.update({where:{id:history.id},data:{status:'failed_or_unknown',error:safe}});return reply.code(502).send({message:`Email failed or acceptance unknown (${safe}). Check inbox before retrying.`});}
 try{await prisma.invoiceEmailHistory.update({where:{id:history.id},data:{status:'accepted'}});}catch{req.log.error({historyId:history.id},'Email accepted but history update failed');return {success:true,message:'Provider accepted email; history update failed. Do not resend automatically.'};}return {success:true,message:'Email accepted by provider. Inbox delivery is not confirmed.'};});
}
