import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { sendWebsiteEnquiryEmails } from "./website-enquiry.routes.js";

const status = z.enum(["PENDING", "ACCEPTED", "SENDING", "REVIEW", "SKIPPED"]);
const query = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  search: z.string().trim().max(255).optional(),
  group: z.enum(["SCHOOL", "COLLEGE"]).optional(),
  product: z.string().trim().max(255).optional(),
  clientStatus: status.optional(), teamStatus: status.optional(),
  from: z.string().datetime({ offset: true }).optional(),
  until: z.string().datetime({ offset: true }).optional(),
});
const idSchema = z.coerce.number().int().positive().max(2147483647);
const select = { id: true, publicReference: true, leadSchoolId: true, contactName: true, institutionName: true,
  institutionGroup: true, state: true, email: true, phone: true, product: true, message: true,
  sourcePage: true, utmSource: true, utmCampaign: true, clientEmailStatus: true, teamEmailStatus: true,
  createdAt: true, updatedAt: true } as const;

export default async function websiteEnquiryAdminRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);
  app.addHook("preHandler", async (req, reply) => {
    if (!["admin", "superadmin"].includes(req.user.role)) return reply.code(403).send({ message: "Forbidden" });
  });
  app.get("/", async (req, reply) => {
    const parsed = query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ message: "Invalid filters" });
    const q = parsed.data;
    if (q.from && q.until && new Date(q.from) >= new Date(q.until)) return reply.code(400).send({ message: "Invalid date range" });
    const where: Prisma.WebsiteEnquiryWhereInput = {
      institutionGroup: q.group, product: q.product ? { contains: q.product } : undefined,
      clientEmailStatus: q.clientStatus, teamEmailStatus: q.teamStatus,
      createdAt: q.from || q.until ? { gte: q.from ? new Date(q.from) : undefined, lt: q.until ? new Date(q.until) : undefined } : undefined,
      OR: q.search ? [ { publicReference: { contains: q.search } }, { institutionName: { contains: q.search } }, { contactName: { contains: q.search } },
        { email: { contains: q.search } }, { phone: { contains: q.search } }, { utmCampaign: { contains: q.search } } ] : undefined,
    };
    // Dashboard business day is IST, independent of the server timezone.
    const now = new Date();
    const today = new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
    const start = new Date(`${today}T00:00:00+05:30`);
    const [data, filtered, total, daily, school, college] = await prisma.$transaction([
      prisma.websiteEnquiry.findMany({ where, select, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (q.page - 1) * 20, take: 20 }),
      prisma.websiteEnquiry.count({ where }), prisma.websiteEnquiry.count(),
      prisma.websiteEnquiry.count({ where: { createdAt: { gte: start, lt: new Date(start.getTime() + 86400000) } } }),
      prisma.websiteEnquiry.count({ where: { institutionGroup: "SCHOOL" } }),
      prisma.websiteEnquiry.count({ where: { institutionGroup: "COLLEGE" } }),
    ]);
    reply.header("Cache-Control", "no-store");
    return { success: true, data, filtered, page: q.page, pageSize: 20, stats: { total, today: daily, school, college }, emailEnabled: process.env.WEBSITE_ENQUIRY_EMAIL_ENABLED === "true" };
  });
  app.post<{ Params: { id: string } }>("/:id/send-email", async (req, reply) => {
    const id = idSchema.safeParse(req.params.id);
    const body = z.object({ kind: z.enum(["client", "team"]) }).strict().safeParse(req.body);
    if (!id.success || !body.success) return reply.code(400).send({ message: "Invalid request" });
    if (process.env.WEBSITE_ENQUIRY_EMAIL_ENABLED !== "true") return reply.code(409).send({ message: "Website enquiry email sending is disabled" });
    const row = await prisma.websiteEnquiry.findUnique({ where: { id: id.data } });
    if (!row) return reply.code(404).send({ message: "Enquiry not found" });
    const kind = body.data.kind;
    if ((kind === "client" ? row.clientEmailStatus : row.teamEmailStatus) !== "PENDING")
      return reply.code(409).send({ message: "Only pending emails may be sent. Review uncertain deliveries manually." });
    if (kind === "client" && !row.email) return reply.code(409).send({ message: "No client email" });
    if (kind === "team" && !z.string().email().safeParse(process.env.WEBSITE_ENQUIRY_NOTIFICATION_EMAIL).success)
      return reply.code(409).send({ message: "Notification email is not configured" });
    await sendWebsiteEnquiryEmails(row, kind);
    const current = await prisma.websiteEnquiry.findUniqueOrThrow({ where: { id: row.id }, select });
    return { success: true, data: current };
  });
}
