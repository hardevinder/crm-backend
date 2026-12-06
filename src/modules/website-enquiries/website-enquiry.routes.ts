import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { Prisma, type WebsiteEnquiry } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { normalizeName, normalizeState, normalizePhone } from "../lead-generation/lead.utils.js";
import { sendCrmEmail } from "../settings/smtp.service.js";

import { brandValues } from "../invoices/invoiceEmail.routes.js";
import { renderHtml, subjectLine, substitute } from "../invoices/emailHtml.js";

const text = (max: number) => z.string().trim().min(1).max(max);
const input = z.object({
  requestId: z.string().uuid().transform(v => v.toLowerCase()),
  contactName: text(255), institutionName: text(255),
  institutionGroup: z.enum(["SCHOOL", "COLLEGE"]), state: text(100),
  email: z.string().trim().email().max(255).transform(v => v.toLowerCase()).optional(),
  phone: text(30).regex(/^\+?[0-9 ()-]{7,30}$/).optional(),
  product: text(255), message: z.string().trim().max(4000).optional(),
  sourcePage: text(1024).optional(), utmSource: text(255).optional(), utmCampaign: text(255).optional(),
}).strict().refine(v => !!(v.email || v.phone), { message: "Email or phone is required" });

const newPublicReference = () => `EDB-${new Date().getUTCFullYear()}-${randomBytes(6).toString("hex").toUpperCase()}`;
// Keep existing saved templates compatible, including the old # prefix.
const referenceTemplate = (value: string) => value.replace(/#\s*(\{\{\s*(?:enquiry_id|enquiry_reference)\s*\}\})/g, "$1");

const digest = (v: string) => createHash("sha256").update(v).digest();
const escapeHtml = (v: string) => v.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c] || c));
const html = (body: string) => `<div style="font-family:Arial,sans-serif;color:#243449;max-width:600px;margin:auto"><h2 style="color:#174b87">EduBridge ERP</h2><div style="white-space:pre-wrap">${escapeHtml(body)}</div><hr><p>Team EduBridge ERP</p></div>`;

// Claim a pending notification before sending. A crash or ambiguous provider
// failure is deliberately NOT automatically retried (avoid duplicate mail).
async function notify(row: WebsiteEnquiry, kind: "client" | "team", to: string, subject: string, body: string) {
  const client = kind === "client";
  const where = client ? { id: row.id, clientEmailStatus: "PENDING" } : { id: row.id, teamEmailStatus: "PENDING" };
  const field = (status: string) => client ? { clientEmailStatus: status } : { teamEmailStatus: status };
  const claim = await prisma.websiteEnquiry.updateMany({ where, data: field("SENDING") });
  if (!claim.count) {
    console.info("[Website Enquiry] Notification claim skipped", { enquiryId: row.id, kind });
    return;
  }
  console.info("[Website Enquiry] Notification claimed", { enquiryId: row.id, kind });
  let status = "ACCEPTED";
  try {
    let emailSubject = subject, emailBody = body, emailHtml = html(body);
    if (client) {
      try {
        const template = await prisma.emailTemplate.findFirst({
          where: { category: "website_enquiry", active: true },
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        });
        if (template) {
          const company = await prisma.companySetting.findFirst({ orderBy: { id: "asc" } });
          const values = { ...brandValues(company), ...(template.logoUrl ? { logo_url: template.logoUrl } : {}),
            contact_name: row.contactName, institution_name: row.institutionName,
            institution_group: row.institutionGroup, product: row.product, enquiry_id: row.publicReference, enquiry_reference: row.publicReference };
          const renderedSubject = subjectLine(referenceTemplate(template.subject), values).trim();
          const renderedBody = template.format === "html" ? body : substitute(referenceTemplate(template.body), values);
          const renderedHtml = template.format === "html" ? renderHtml(referenceTemplate(template.body), values) : html(renderedBody);
          if (renderedSubject && renderedHtml.trim()) {
            emailSubject = renderedSubject; emailBody = renderedBody; emailHtml = renderedHtml;
          }
        }
      } catch {
        console.warn("[Website Enquiry] Template unavailable; using default", { enquiryId: row.id });
      }
    }
    const result = await sendCrmEmail(to, emailSubject, emailBody, false, emailHtml);
    if (result && Array.isArray(result.accepted) && result.accepted.length === 0) status = "REVIEW";
  } catch (error) {
    status = "REVIEW";
    console.error("[Website Enquiry] Provider error", { enquiryId: row.id, kind, ...notificationErrorDetails(error) });
  }
  await prisma.websiteEnquiry.update({ where: { id: row.id }, data: field(status) });
  console.info("[Website Enquiry] Notification finished", { enquiryId: row.id, kind, status });
}

// Avoid logging addresses, message bodies, credentials or raw provider responses.
function notificationErrorDetails(error: unknown) {
  const value = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const code = typeof value.code === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value.code) ? value.code : undefined;
  const responseCode = typeof value.responseCode === "number" ? value.responseCode : undefined;
  return { code, responseCode };
}

export async function sendWebsiteEnquiryEmails(row: WebsiteEnquiry, kind?: "client" | "team") {
      const jobs: Promise<void>[] = [];
      if ((!kind || kind === "client") && row.email) jobs.push(notify(row, "client", row.email, "Thank you for your interest in EduBridge ERP", `Dear ${row.contactName},\n\nWe received your enquiry for ${row.institutionName} about ${row.product}. Our team will contact you to discuss your requirements.\n\nEnquiry Reference: ${row.publicReference}\n\nVisit www.edubridgeerp.in to explore our solutions.`));
      const team = z.string().email().safeParse(process.env.WEBSITE_ENQUIRY_NOTIFICATION_EMAIL);
      if (!kind || kind === "team") {
        console.info("[Website Enquiry] Team notification configuration", {
          enquiryId: row.id,
          configured: !!process.env.WEBSITE_ENQUIRY_NOTIFICATION_EMAIL,
          valid: team.success,
          status: row.teamEmailStatus
        });
      }
      if ((!kind || kind === "team") && team.success) jobs.push(notify(row, "team", team.data, `New EduBridge website enquiry ${row.publicReference}`, `Institution: ${row.institutionName}\nContact: ${row.contactName}\nEmail: ${row.email || "Not supplied"}\nPhone: ${row.phone || "Not supplied"}\nProduct: ${row.product}\nCRM lead ID: ${row.leadSchoolId}\nMessage: ${row.message || ""}`));
      const results = await Promise.allSettled(jobs);
      results.forEach((result, index) => {
        if (result.status === "rejected") {
          console.error("[Website Enquiry] Notification job rejected", {
            enquiryId: row.id,
            job: index,
            ...notificationErrorDetails(result.reason)
          });
        }
      });
}

export default async function websiteEnquiryRoutes(app: FastifyInstance) {
  app.post("/website-enquiries", { bodyLimit: 16384 }, async (request, reply) => {
    const secret = process.env.WEBSITE_INTEGRATION_SECRET || "";
    const supplied = request.headers["x-website-integration-secret"];
    if (secret.length < 32) return reply.code(503).send({ success: false, message: "Integration disabled" });
    if (typeof supplied !== "string" || !timingSafeEqual(digest(secret), digest(supplied)))
      return reply.code(401).send({ success: false, message: "Unauthorized" });
    const parsed = input.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ success: false, message: "Invalid enquiry", issues: parsed.error.issues.map(i => ({ path: i.path, message: i.message })) });
    const v = parsed.data;
    const normalizedName = normalizeName(v.institutionName), normalizedState = normalizeState(v.state);
    const phone = v.phone ? normalizePhone(v.phone) : null;
    if (!normalizedName || normalizedState === "UNKNOWN" || (v.phone && (!phone || phone.length < 7 || phone.length > 15)))
      return reply.code(400).send({ success: false, message: "Valid institution, state and phone (if supplied) required" });
    const payloadHash = digest(JSON.stringify(v)).toString("hex");
    let row: WebsiteEnquiry | undefined;
    let created = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const result = await prisma.$transaction(async tx => {
          const prior = await tx.websiteEnquiry.findUnique({ where: { requestId: v.requestId } });
          if (prior) return { row: prior, created: false };
          const lead = await tx.leadSchool.upsert({
            where: { normalizedName_normalizedState_institutionGroup: { normalizedName, normalizedState, institutionGroup: v.institutionGroup } },
            update: {}, create: { schoolName: v.institutionName, normalizedName, state: v.state, normalizedState,
              institutionGroup: v.institutionGroup, contactPerson: v.contactName, primaryEmail: v.email, primaryMobile: phone,
              interestedProduct: v.product, source: "WEBSITE", sourceLabel: "EduBridge Website", status: "DEMO_INTERESTED", priority: "HOT" },
          });
          // Preserve deleted leads and avoid silently reactivating them.
          if (lead.deletedAt) throw new Error("DELETED_LEAD");
          // Do not add new contact details to marketing contact lists for existing leads.
          // The enquiry record and follow-up retain the visitor's details separately.
          const saved = await tx.websiteEnquiry.create({ data: { ...v, payloadHash, leadSchoolId: lead.id, publicReference: newPublicReference(),
            clientEmailStatus: v.email ? "PENDING" : "SKIPPED" } });
          await tx.leadFollowUp.create({ data: { leadSchoolId: lead.id, followUpType: "NOTE",
            remarks: `Website enquiry ${saved.publicReference}\nContact: ${v.contactName}\nEmail: ${v.email || "Not supplied"}\nPhone: ${v.phone || "Not supplied"}\nProduct: ${v.product}\n${v.message || ""}`,
            nextFollowUpAt: new Date() } });
          return { row: saved, created: true };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        row = result.row; created = result.created; break;
      } catch (error) {
        if (error instanceof Error && error.message === "DELETED_LEAD") return reply.code(409).send({ success: false, message: "Institution requires manual review" });
        if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code) && attempt < 2) continue;
        request.log.error({ code: error instanceof Prisma.PrismaClientKnownRequestError ? error.code : "ENQUIRY_SAVE" }, "Website enquiry save failed");
        return reply.code(503).send({ success: false, message: "Could not save enquiry; retry with same requestId" });
      }
    }
    if (!row) return reply.code(503).send({ success: false, message: "Retry with same requestId" });
    if (row.payloadHash !== payloadHash) return reply.code(409).send({ success: false, message: "requestId already used for different enquiry" });
    // Explicit opt-in: local tests can save enquiries without sending emails.
    if (process.env.WEBSITE_ENQUIRY_EMAIL_ENABLED === "true") {
      await sendWebsiteEnquiryEmails(row);
    }
    const current = await prisma.websiteEnquiry.findUniqueOrThrow({ where: { id: row.id } });
    return reply.code(created ? 201 : 200).send({ success: true, enquiryId: current.id, publicReference: current.publicReference, leadId: current.leadSchoolId, clientEmailStatus: current.clientEmailStatus, teamEmailStatus: current.teamEmailStatus });
  });
}
