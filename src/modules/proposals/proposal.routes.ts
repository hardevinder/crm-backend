import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";

const text = (max: number) => z.string().trim().min(1).max(max);
const idSchema = z.coerce.number().int().positive().max(2147483647);
const input = z.object({
  clientId: idSchema.nullable(), recipientName: text(200),
  recipientEmail: z.string().trim().max(254).email(), organization: text(200), title: text(200),
  scope: text(12000), deliverables: z.string().trim().max(12000),
  timeline: z.string().trim().max(12000), paymentTerms: z.string().trim().max(12000),
  currency: z.enum(["INR", "GBP", "USD", "EUR"]),
  amount: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),
  validUntil: z.iso.date().nullable(),
}).strict();
const filters = z.object({ search: z.string().trim().max(200).default(""),
  archived: z.enum(["true", "false"]).default("false"),
  page: z.coerce.number().int().min(1).max(100000).default(1) });

export default async function proposalRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);
  app.addHook("preHandler", async (req, reply) => {
    if (!["admin", "superadmin"].includes(req.user.role)) return reply.code(403).send({ message: "Forbidden" });
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { role: true, status: true } });
    if (!user || user.status !== "active" || !["admin", "superadmin"].includes(user.role)) return reply.code(403).send({ message: "Forbidden" });
  });
  app.addHook("onSend", async (_req, reply, payload) => { reply.header("Cache-Control", "no-store"); return payload; });
  app.get("/", async (req, reply) => {
    const parsed = filters.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ message: "Invalid filters" });
    const q = parsed.data;
    const where: Prisma.ProposalWhereInput = { archived: q.archived === "true", OR: q.search ? [
      { reference: { contains: q.search } }, { title: { contains: q.search } }, { organization: { contains: q.search } }, { recipientName: { contains: q.search } },
    ] : undefined };
    const [data, total] = await prisma.$transaction([prisma.proposal.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (q.page - 1) * 20, take: 20 }), prisma.proposal.count({ where })]);
    return { success: true, data, total, page: q.page, pageSize: 20 };
  });
  app.post("/", async (req, reply) => {
    const parsed = input.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ message: "Invalid proposal fields", issues: parsed.error.issues });
    const p = parsed.data;
    if (p.clientId !== null && !(await prisma.client.findUnique({ where: { id: p.clientId }, select: { id: true } }))) return reply.code(400).send({ message: "Client not found" });
    const reference = `PROP-${new Date().getUTCFullYear()}-${randomBytes(8).toString("hex").toUpperCase()}`;
    const data = await prisma.proposal.create({ data: { ...p, reference, validUntil: p.validUntil ? new Date(`${p.validUntil}T00:00:00Z`) : null } });
    return reply.code(201).send({ success: true, data });
  });
  app.put<{ Params: { id: string } }>("/:id", async (req, reply) => {
    const id = idSchema.safeParse(req.params.id); const parsed = input.safeParse(req.body);
    if (!id.success || !parsed.success) return reply.code(400).send({ message: "Invalid proposal fields", issues: parsed.success ? undefined : parsed.error.issues });
    const p = parsed.data;
    if (p.clientId !== null && !(await prisma.client.findUnique({ where: { id: p.clientId }, select: { id: true } }))) return reply.code(400).send({ message: "Client not found" });
    const result = await prisma.proposal.updateMany({ where: { id: id.data, archived: false }, data: { ...p, validUntil: p.validUntil ? new Date(`${p.validUntil}T00:00:00Z`) : null } });
    if (!result.count) return reply.code(404).send({ message: "Active draft not found" });
    return { success: true };
  });
  app.patch<{ Params: { id: string } }>("/:id/archive", async (req, reply) => {
    const id = idSchema.safeParse(req.params.id); const body = z.object({ archived: z.boolean() }).strict().safeParse(req.body);
    if (!id.success || !body.success) return reply.code(400).send({ message: "Invalid request" });
    const result = await prisma.proposal.updateMany({ where: { id: id.data }, data: { archived: body.data.archived } });
    if (!result.count) return reply.code(404).send({ message: "Proposal not found" });
    return { success: true };
  });
}
