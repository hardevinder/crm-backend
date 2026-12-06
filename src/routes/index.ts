import proposalRoutes from "../modules/proposals/proposal.routes.js";
import invoiceEmailRoutes from "../modules/invoices/invoiceEmail.routes.js";
import type { FastifyInstance } from "fastify";
import authRoutes from "../modules/auth/auth.routes.js";
import clientRoutes from "../modules/clients/client.routes.js";
import clientPortalRoutes from "../modules/client-portal/clientPortal.routes.js";
import subscriptionRoutes from "../modules/subscriptions/subscription.routes.js";
import invoiceRoutes from "../modules/invoices/invoice.routes.js";
import companySettingsRoutes from "../modules/settings/companySettings.routes.js";
import paymentRoutes from "../modules/payments/payment.routes.js";
import smtpRoutes from "../modules/settings/smtp.routes.js";
import emailMarketingRoutes from "../modules/email-marketing/email-marketing.routes.js";

export default async function routes(app: FastifyInstance) {
  app.register(proposalRoutes, { prefix: "/crm/proposals" });
  app.register(authRoutes, { prefix: "/auth" });
  app.register(clientRoutes, { prefix: "/crm/clients" });
  app.register(subscriptionRoutes, { prefix: "/crm/subscriptions" });
  app.register(invoiceEmailRoutes, { prefix: "/crm" });
  app.register(invoiceRoutes, { prefix: "/crm/invoices" });
  app.register(paymentRoutes, { prefix: "/crm/payments" });
  app.register(companySettingsRoutes, { prefix: "/crm/settings" });
  app.register(smtpRoutes, { prefix: "/crm/settings" });
  app.register(emailMarketingRoutes, { prefix: "/crm/email-marketing" });
  app.register(clientPortalRoutes, { prefix: "/client-portal" });
}
