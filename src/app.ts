import { publicUnsubscribe, startMarketingWorker } from "./modules/email-marketing/queue.js";
import Fastify from "fastify";
import websiteEnquiryAdminRoutes from "./modules/website-enquiries/website-enquiry-admin.routes.js";
import websiteEnquiryRoutes from "./modules/website-enquiries/website-enquiry.routes.js";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import staticPlugin from "@fastify/static";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { env } from "./config/env.js";
import jwtPlugin from "./plugins/jwt.js";
import routes from "./routes/index.js";
import leadRoutes from "./modules/lead-generation/lead.routes.js";
import whatsappWebhookRoutes from "./modules/whatsapp-webhook/webhook.routes.js";
import whatsappCampaignRoutes from "./modules/whatsapp-campaign/whatsapp-campaign.routes.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function normalizeOrigin(origin?: string | null) {
  return String(origin || "")
    .trim()
    .replace(/\/+$/, "");
}

export async function buildApp() {
  const app = Fastify({
    logger: true,
    routerOptions: {
      ignoreTrailingSlash: true,
    },
  });

  const allowedOrigins = [
    normalizeOrigin(env.APP_URL),
    "http://localhost:5173",
  ].filter(Boolean);

  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) {
        cb(null, true);
        return;
      }

      const normalizedOrigin = normalizeOrigin(origin);

      if (allowedOrigins.includes(normalizedOrigin)) {
        cb(null, true);
        return;
      }

      cb(new Error(`Origin ${origin} not allowed by CORS`), false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    maxAge: 86400,
  });

  await app.register(multipart, {
    limits: {
      fileSize: 20 * 1024 * 1024,
    },
  });

  await app.register(staticPlugin, {
    root: path.join(__dirname, "../uploads"),
    prefix: "/uploads/",
  });

  // Public WhatsApp webhook route.
  // Final URL:
  // https://api-crm.edubridgeerp.in/webhooks/whatsapp
  await app.register(whatsappWebhookRoutes, {
    prefix: "/webhooks/whatsapp",
  });

  await app.register(jwtPlugin);

  // Main CRM API routes.
  // Final URLs:
  // /api/auth/login
  // /api/crm/clients
  // /api/crm/invoices
  // etc.
  await app.register(routes, {
    prefix: "/api",
  });

  // SRM / Lead Generation routes.
  // Final URLs:
  // /api/leads
  // /api/leads/ping
  // /api/leads/dashboard
  // /api/leads/import-excel
  await app.register(leadRoutes, {
    prefix: "/api",
  });

  // WhatsApp Campaign routes.
  // Final URLs:
  // /api/whatsapp-campaigns
  // /api/whatsapp-campaigns/templates/sync
  // /api/whatsapp-campaigns/:id/send
  // /api/whatsapp-campaigns/:id/report
  await app.register(whatsappCampaignRoutes, {
    prefix: "/api/whatsapp-campaigns",
  });

  app.get("/health", async () => {
    return {
      success: true,
      message: "Edubridge CRM API running",
    };
  });

  await app.register(websiteEnquiryAdminRoutes, { prefix: "/api/crm/website-enquiries" });
  await app.register(websiteEnquiryRoutes, { prefix: "/api/integrations" });

  await app.register(publicUnsubscribe, { prefix: "/marketing-unsubscribe" });
  startMarketingWorker(app);
  return app;
}
