import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import puppeteer from 'puppeteer';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { esc, renderHtml, subjectLine, substitute } from '../invoices/emailHtml.js';
import { sendCrmEmail } from '../settings/smtp.service.js';
import { refundDefault } from './refundTemplate.js';
const money=(n:unknown)=>n==null?'Not available':new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(Number(n));
const date=(d:Date|null|undefined)=>d?d.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Kolkata'}):'Not available';
async function context(id:number){
 const r=await prisma.paymentRefund.findUnique({where:{id},include:{payment:{include:{client:true}},invoice:true}});
 if(!r)return null;
 const c=await prisma.companySetting.findFirst({orderBy:{id:'asc'}});
 let logo_url='';try{if(c?.logoUrl){const u=new URL(c.logoUrl,env.PUBLIC_ASSET_URL);if(u.protocol==='https:')logo_url=u.href;}}catch{}
 const v={refund_number:`EB-RF-${String(r.id).padStart(6,'0')}`,receipt_number:`EB-RCP-${String(r.paymentId).padStart(6,'0')}`,client_name:r.payment.client.clientName,client_email:r.payment.client.email||'',invoice_number:r.invoice.invoiceNo,invoice_date:date(r.invoice.invoiceDate),due_date:date(r.invoice.dueDate),invoice_amount:money(r.invoice.totalAmount),paid_amount:money(r.invoice.paidAmount),outstanding_amount:money(r.invoice.balanceAmount),original_payment_amount:money(r.payment.amount),refund_amount:money(r.amount),refund_date:date(r.refundDate),refund_mode:r.mode,refund_reason:r.reason,transaction_reference:r.reference,company_name:c?.companyName||'EduBridge ERP',company_email:c?.email||'',company_phone:c?.phone||'',company_website:c?.website||'',logo_url,primary_color:/^#[0-9a-f]{6}$/i.test(c?.primaryColor||'')?c!.primaryColor:'#1D4ED8'};
 return {r,v};
}
async function template(id:number){if(id===0)return refundDefault;const t=await prisma.emailTemplate.findUnique({where:{id}});return t?.active&&t.category==='refund_confirmation'?t:null;}
function content(t:NonNullable<Awaited<ReturnType<typeof template>>>,v:Record<string,string>){const values={...v,...(t.logoUrl?{logo_url:t.logoUrl}:{})};return {subject:subjectLine(t.subject,values),html:t.format==='html'?renderHtml(t.body,values):`<p>${esc(substitute(t.body,values)).replace(/\n/g,'<br>')}</p>`};}
async function pdf(v:Record<string,string>){
 const rows=[['Refund number',v.refund_number],['Client',v.client_name],['Invoice number',v.invoice_number],['Refund date',v.refund_date],['Refund mode',v.refund_mode],['Reference',v.transaction_reference],['Original receipt',v.receipt_number],['Original payment',v.original_payment_amount],['Reason',v.refund_reason]];
 const html=`<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;color:#172033;margin:0;padding:32px}header{background:#070e1c;color:white;padding:24px;border-bottom:5px solid #f5a623}table{width:100%;border-collapse:collapse}td{padding:12px;border-bottom:1px solid #e2e8f0;overflow-wrap:anywhere}td:first-child{width:35%;color:#64748b}.amount{background:#ecfdf5;padding:20px;color:#166534;margin:24px 0}footer{margin-top:36px;color:#475569;font-size:12px}</style></head><body><header><h2>${esc(v.company_name)}</h2><h1>Refund Acknowledgement</h1></header><div class="amount">Amount refunded<h2>${esc(v.refund_amount)}</h2></div><table>${rows.map(([k,x])=>`<tr><td>${esc(k)}</td><td>${esc(x)}</td></tr>`).join('')}</table><p>This document acknowledges the completed refund recorded above. It is not a tax credit note.</p><footer>${esc(v.company_name)} · ${esc(v.company_email)} · ${esc(v.company_phone)}<br>${esc(v.company_website)}</footer></body></html>`;
 const browser=await puppeteer.launch({headless:true,args:['--no-sandbox','--disable-setuid-sandbox']});try{const page=await browser.newPage();await page.setJavaScriptEnabled(false);await page.setRequestInterception(true);page.on('request',r=>{void r.abort();});await page.setContent(html,{waitUntil:'domcontentloaded',timeout:15000});return Buffer.from(await page.pdf({format:'A4',printBackground:true}));}finally{await browser.close();}
}
export default async function refundEmailRoutes(app:FastifyInstance){
 app.addHook('preHandler',app.authenticate);app.addHook('preHandler',async(req,reply)=>{if(!['admin','superadmin','accounts'].includes(req.user.role))return reply.code(403).send({message:'Forbidden'});});
 const idOf=(id:string)=>{const n=Number(id);return Number.isSafeInteger(n)&&n>0?n:0;};
 app.get<{Params:{id:string}}>('/:id/refunds',async(req,reply)=>{
 const id=idOf(req.params.id);if(!id)return reply.code(400).send({message:'Invalid payment'});
 const payment=await prisma.clientPayment.findUnique({where:{id},include:{refunds:{orderBy:{id:'desc'}}}});
 if(!payment)return reply.code(404).send({message:'Payment not found'});
 const remaining=Number(payment.amount)-payment.refunds.reduce((sum,r)=>sum+Number(r.amount),0);
 return {data:{amount:payment.amount,refundable:remaining.toFixed(2),refunds:payment.refunds}};
 });
 app.post<{Params:{id:string}}>('/:id/refunds',async(req,reply)=>{
 const id=idOf(req.params.id);
 const input=z.object({amount:z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),refundDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),mode:z.enum(['UPI','Bank Transfer','Cash','Other']),reference:z.string().trim().min(1).max(191),reason:z.string().trim().min(1).max(2000),requestKey:z.string().uuid(),confirmed:z.literal(true)}).safeParse(req.body);
 if(!id||!input.success)return reply.code(400).send({message:'Invalid refund details or missing confirmation'});
 const x=input.data;const amount=Math.round(Number(x.amount)*100);const d=new Date(x.refundDate+'T00:00:00.000Z');
 const istDay=(value:Date)=>new Date(value.getTime()+19800000).toISOString().slice(0,10);const today=istDay(new Date());
 if(amount<=0||!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==x.refundDate||x.refundDate>today)return reply.code(400).send({message:'Enter a positive amount and valid non-future refund date'});
 try{
 const result=await prisma.$transaction(async tx=>{
 const prior=await tx.paymentRefund.findUnique({where:{requestKey:x.requestKey}});if(prior){if(prior.paymentId!==id||Number(prior.amount)!==amount/100||prior.reference!==x.reference||prior.mode!==x.mode||prior.reason!==x.reason||prior.refundDate.getTime()!==d.getTime())throw new Error('REFUND_CONFLICT');return prior;}
 const p=await tx.clientPayment.findUnique({where:{id},include:{invoice:true}});
 if(!p||p.paymentStatus!=='success'||!p.invoice||p.invoice.status==='cancelled')throw new Error('INVALID_PAYMENT');
 if(d.toISOString().slice(0,10)<istDay(p.paymentDate))throw new Error('INVALID_DATE');
 const sum=await tx.paymentRefund.aggregate({where:{paymentId:id},_sum:{amount:true}});
 const remaining=Math.round(Number(p.amount)*100)-Math.round(Number(sum._sum.amount||0)*100);
 const paid=Math.round(Number(p.invoice.paidAmount)*100);const total=Math.round(Number(p.invoice.totalAmount)*100);
 if(amount>remaining||amount>paid||paid>total)throw new Error('REFUND_LIMIT');
 const net=paid-amount;const balance=total-net;
 const updated=await tx.clientInvoice.updateMany({where:{id:p.invoice.id,paidAmount:p.invoice.paidAmount,balanceAmount:p.invoice.balanceAmount,status:p.invoice.status},data:{paidAmount:(net/100).toFixed(2),balanceAmount:(balance/100).toFixed(2),status:balance===0?'paid':net>0?'partial':'unpaid'}});
 if(updated.count!==1)throw new Error('REFUND_CONFLICT');
 return tx.paymentRefund.create({data:{paymentId:id,invoiceId:p.invoice.id,amount:(amount/100).toFixed(2),refundDate:d,mode:x.mode,reference:x.reference,reason:x.reason,recordedBy:req.user.id,requestKey:x.requestKey}});
 },{isolationLevel:'Serializable'});
 return reply.code(201).send({data:result,message:'Completed refund recorded. Invoice balance updated.'});
 }catch(e){const code=(e as {code?:string;message?:string}).code||(e as Error).message;const messages:Record<string,string>={REFUND_LIMIT:'Refund exceeds available payment or invoice balance.',INVALID_PAYMENT:'Only successful payments linked to non-cancelled invoices can be refunded.',INVALID_DATE:'Refund date cannot precede payment date.',REFUND_CONFLICT:'Payment changed or request conflicts. Refresh before retrying.',P2034:'Concurrent payment update. Refresh before retrying.',P2002:'Refund reference already recorded. Check refund history.'};if(messages[code])return reply.code(409).send({message:messages[code]});req.log.error({paymentId:id},'Refund recording failed');return reply.code(500).send({message:'Unable to confirm refund recording. Check history before retrying.'});}
 });
 app.get('/refund-templates',async()=>({data:[...await prisma.emailTemplate.findMany({where:{category:'refund_confirmation',active:true},orderBy:{id:'desc'}}),refundDefault]}));
 app.get<{Params:{id:string}}>('/refunds/:id/refund-pdf',async(req,reply)=>{const id=idOf(req.params.id);if(!id)return reply.code(400).send({message:'Invalid refund'});const c=await context(id);if(!c)return reply.code(404).send({message:'Refund not found'});return reply.type('application/pdf').header('Content-Disposition',`attachment; filename="${c.v.refund_number}.pdf"`).send(await pdf(c.v));});
 app.get<{Params:{id:string}}>('/refunds/:id/refund-history',async(req,reply)=>{const id=idOf(req.params.id);if(!id)return reply.code(400).send({message:'Invalid refund'});return {data:await prisma.refundEmailHistory.findMany({where:{refundId:id},orderBy:{id:'desc'},take:50})};});
 app.post<{Params:{id:string}}>('/refunds/:id/refund-preview',async(req,reply)=>{const id=idOf(req.params.id);const p=z.object({templateId:z.number().int().nonnegative()}).safeParse(req.body);if(!id||!p.success)return reply.code(400).send({message:'Invalid request'});const c=await context(id);const t=await template(p.data.templateId);if(!c||!t)return reply.code(404).send({message:'Refund or published refund template not found'});return {data:{...content(t,c.v),to:c.v.client_email,filename:c.v.refund_number+'.pdf'}};});
 app.post<{Params:{id:string}}>('/refunds/:id/send-refund',async(req,reply)=>{const id=idOf(req.params.id);const p=z.object({templateId:z.number().int().nonnegative(),to:z.string().trim().email().max(191)}).safeParse(req.body);if(!id||!p.success)return reply.code(400).send({message:'Invalid recipient or request'});const c=await context(id);const t=await template(p.data.templateId);if(!c||!t)return reply.code(404).send({message:'Refund or published refund template not found'});const {subject,html}=content(t,c.v);const history=await prisma.refundEmailHistory.create({data:{refundId:id,recipient:p.data.to,subject,templateName:t.name,sentBy:req.user.id,status:'pending'}});let attachment:Buffer;try{attachment=await pdf(c.v);}catch{await prisma.refundEmailHistory.update({where:{id:history.id},data:{status:'failed',error:'PDF_ERROR'}});return reply.code(500).send({message:'Refund PDF generation failed; no email sent.'});}try{await sendCrmEmail(p.data.to,subject,'Please find your refund acknowledgement attached.',false,html,{filename:c.v.refund_number+'.pdf',content:attachment});}catch(e){const x=e as {code?:string;message?:string};const raw=x.code||x.message||'';const safe=/^(ATTACHMENT_TOO_LARGE|GRAPH_(TOKEN|SEND)_HTTP_\d{3}|EAUTH|ETIMEDOUT|ECONNECTION|ESOCKET|EDNS)$/.test(raw)?raw:'EMAIL_ERROR';req.log.warn({code:safe,refundId:id},'Refund email failed or acceptance unknown');await prisma.refundEmailHistory.update({where:{id:history.id},data:{status:'failed_or_unknown',error:safe}});return reply.code(502).send({message:`Email failed or acceptance unknown (${safe}). Check inbox before retrying.`});}try{await prisma.refundEmailHistory.update({where:{id:history.id},data:{status:'accepted'}});}catch{req.log.error({historyId:history.id},'Refund accepted but history update failed');return {success:true,message:'Provider accepted refund; history update failed. Do not automatically resend.'};}return {success:true,message:'Refund accepted by email provider; inbox delivery is not confirmed.'};});
}
