import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { initDb } from "./db.js";
import { backfillRegister } from "./signRegister.js";
import { checkSealing, sealHealth } from "./sealPdf.js";
import { startScheduler } from "./scheduler.js";
import { startRetention } from "./retention.js";
import { startDiskCachePruning } from "./diskCache.js";
import { TOO_LARGE_MESSAGE } from "./uploadLimits.js";

import authRoutes from "./routes/auth.js";
import webauthnRoutes from "./routes/webauthn.js";
import notificationsRoutes from "./routes/notifications.js";
import issuesRoutes from "./routes/issues.js";
import whatsNewRoutes from "./routes/whats-new.js";
import myYearRoutes from "./routes/my-year.js";
import foldersRoutes from "./routes/folders.js";
import eventsRoutes from "./events.js";
import workflowTemplatesRoutes from "./routes/workflow-templates.js";
import usersRoutes from "./routes/users.js";
import teamsRoutes from "./routes/teams.js";
import requestsRoutes from "./routes/requests.js";
import adminRoutes from "./routes/admin.js";
import registrationsRoutes from "./routes/registrations.js";
import passwordResetsRoutes from "./routes/password-resets.js";
import executiveAssistantsRoutes from "./routes/executive-assistants.js";
import assistRoutes from "./routes/assist.js";
import emailApproveRoutes from "./routes/email-approve.js";
import eaFlowRoutes from "./routes/ea-flow.js";
import eaCcRoutes from "./routes/ea-cc.js";
import shzRoutes from "./routes/shz.js";
import attachmentsRoutes from "./routes/attachments.js";
import verifyRoutes from "./routes/verify.js";
import recommendationsRoutes from "./routes/recommendations.js";
import hrmsConnectRoutes from "./routes/hrms-connect.js";
import { frameAncestors } from "./hrmsConnect.js";
import { importHrmsFromSettings, loadSystems, startRegistry } from "./connectedSystems.js";
import { startCallPruning } from "./connectLog.js";
import integrationsAdminRoutes from "./routes/integrations-admin.js";
import connectedSignerRoutes from "./routes/connected-signer.js";
// import expensesRoutes from "./routes/expenses.js"; // DISABLED: expense feature commented out

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIST = path.resolve(__dirname, "../../client/dist");

const PORT = parseInt(process.env.PORT || "5001", 10);
// Allowed browser origins. The public site is always allowed; CLIENT_ORIGIN adds
// the dev origin (or any extra) via env. This replaces echoing a single
// hard-configured value — which on prod had been the box's internal IP,
// leaking it in every CORS header.
const PUBLIC_ORIGIN = "https://signflow.umooriqtesadiyah.org";
// Only https origins and localhost dev are ever allowed. A CLIENT_ORIGIN that is
// a bare IP (prod's was set to the box's own internal IP:port) is refused, so it
// can never be reflected back in a CORS header regardless of the env value.
const okOrigin = (o) => /^https:\/\//.test(o) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
const ALLOWED_ORIGINS = new Set(
  [PUBLIC_ORIGIN, process.env.CLIENT_ORIGIN || "http://localhost:5173"].filter(okOrigin)
);

async function main() {
  try {
    await initDb();
  } catch (e) {
    console.error("\n[FATAL] Could not connect to MySQL:", e.message);
    console.error("  Verify DB_HOST / DB_PORT / DB_USER / DB_PASSWORD in your .env file,");
    console.error("  and that the MySQL server is running and reachable.\n");
    process.exit(1);
  }
  // HQHB: number every signature made before Sign Numbers existed, oldest first,
  // BEFORE the server takes a new one — so the register runs in signing order.
  // Never fatal: a failure here must not keep the site down.
  await backfillRegister().catch((e) => console.error("[sign-register] backfill failed:", e.message));
  // Not waited for: signing works without it, and /api/health says how it went.
  checkSealing();
  // Connected systems (Admin → Integrations, HQHB): bring an HRMS connection
  // still held in the server settings into its row, then load the rows into
  // memory and keep them fresh. Never fatal — a failure leaves the connection
  // off (404), it must not keep the site down.
  await importHrmsFromSettings().catch((e) => console.error("[integrations] could not bring HRMS in:", e.message));
  await loadSystems().catch((e) => console.error("[integrations] could not load systems:", e.message));
  startRegistry();

  const app = express();
  // One front proxy (nginx/Cloudflare) sits ahead of us, so trust exactly one
  // hop — this makes req.ip the real client for rate limiting without letting a
  // client forge X-Forwarded-For to dodge it.
  app.set("trust proxy", 1);
  // Don't advertise the framework.
  app.disable("x-powered-by");

  // Security headers on every response. No external dependency; conservative so
  // nothing breaks. (CSP is deliberately omitted — a wrong policy would break
  // the SPA; nginx is the right place for it once tuned.)
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Never inside another site's page — except a connected system's (HRMS), which
    // shows the signing screen in a panel (hrmsConnect.frameAncestors: the return
    // addresses of every system switched on in Admin → Integrations).
    // frame-ancestors replaces X-Frame-Options when set.
    const frames = frameAncestors();
    if (frames.length) res.setHeader("Content-Security-Policy", `frame-ancestors 'self' ${frames.join(" ")}`);
    else res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    next();
  });

  app.use(cors({
    // Reflect only known origins; never emit the server's own address.
    origin: (origin, cb) => cb(null, !origin || ALLOWED_ORIGINS.has(origin) ? (origin || PUBLIC_ORIGIN) : false),
    credentials: false,
  }));
  app.use(express.json({ limit: "5mb" }));
  app.use(express.urlencoded({ extended: true, limit: "5mb" }));

  app.get("/api/health", (req, res) => res.json({ ok: true, time: Date.now(), pdfSeal: sealHealth() }));

  // Public on purpose: whoever receives a signed document can check its tag
  // without an account. Rate-limited inside.
  app.use("/api/verify", verifyRoutes);
  app.use("/api/auth", authRoutes);
  app.use("/api/webauthn", webauthnRoutes);
  app.use("/api/notifications", notificationsRoutes);
  app.use("/api/issues", issuesRoutes);
  app.use("/api/whats-new", whatsNewRoutes);
  app.use("/api/my-year", myYearRoutes);
  app.use("/api/folders", foldersRoutes);
  app.use("/api/events", eventsRoutes);
  app.use("/api/workflow-templates", workflowTemplatesRoutes);
  app.use("/api/users", usersRoutes);
  app.use("/api/teams", teamsRoutes);
  // Mounted BEFORE requestsRoutes so /:id/attachments is matched here rather
  // than falling through to a /:id route. HQHB only — 404 elsewhere.
  app.use("/api/requests", attachmentsRoutes);
  app.use("/api/requests", recommendationsRoutes); // "Recommend changes" — HQHB only
  app.use("/api/requests", requestsRoutes);
  // app.use("/api/expenses", expensesRoutes); // DISABLED: expense feature commented out
  app.use("/api/registrations", registrationsRoutes);
  app.use("/api/password-resets", passwordResetsRoutes);
  app.use("/api/executive-assistants", executiveAssistantsRoutes);
  app.use("/api/assist", assistRoutes);
  app.use("/api/email-approve", emailApproveRoutes);
  app.use("/api/ea-flow", eaFlowRoutes);        // absent on any deployment other than HQHB
  // The reading side of a CC stage. A separate router because its callers are
  // executives and approvers, not the assistant ea-flow is locked to.
  app.use("/api/ea-cc", eaCcRoutes);
  app.use("/api/shz", shzRoutes);               // "Send for Shz Saab Approval" — WAQF only
  // A connected system (HRMS) sends approval files to be signed. 404 unless the
  // system is set up and switched on in Admin → Integrations (HQHB only).
  app.use("/api/connect/:system", hrmsConnectRoutes);
  // The signer's side of every connected system: my documents, where to go back
  // to, and spending a one-time pass. No system in the address — the document says.
  app.use("/api/connected", connectedSignerRoutes);
  // Admin → Integrations: the Super Admin alone, HQHB alone. Mounted ahead of
  // the general admin router so nothing there can answer for these paths.
  app.use("/api/admin/integrations", integrationsAdminRoutes);
  app.use("/api", adminRoutes);

  // Serve built client assets in production
  if (fs.existsSync(CLIENT_DIST)) {
    app.use(express.static(CLIENT_DIST, {
      setHeaders(res, filePath) {
        if (filePath.endsWith(".mjs")) {
          res.setHeader("Content-Type", "application/javascript");
        }
      }
    }));
    // SPA fallback — non-API requests serve index.html
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.sendFile(path.join(CLIENT_DIST, "index.html"));
    });
  }

  app.use((err, req, res, next) => {
    // multer stopped an upload at the ceiling: a person's mistake, not a crash.
    if (err?.code === "LIMIT_FILE_SIZE") {
      if (res.headersSent) return next(err);
      return res.status(413).json({ error: TOO_LARGE_MESSAGE });
    }
    console.error("[error]", err);          // full detail stays server-side
    if (res.headersSent) return next(err);
    const status = err.status || 500;
    // Only deliberate 4xx errors (thrown with a .status) may show their message.
    // An unexpected 500 returns a generic string so raw library errors — SQL
    // bind failures, type crashes — never reach the client.
    const body = status < 500 && err.message ? err.message : "Something went wrong. Please try again.";
    res.status(status).json({ error: body });
  });

  app.listen(PORT, () => {
    const banner = [
      "",
      "╔══════════════════════════════════════════════════════════╗",
      "║           HQHB · SignFlow · API server (MySQL)           ║",
      "╚══════════════════════════════════════════════════════════╝",
      `  ▸ http://localhost:${PORT}/api`,
      `  ▸ CORS origins: ${[...ALLOWED_ORIGINS].join(", ")}`,
      `  ▸ SendGrid: ${process.env.SENDGRID_API_KEY ? "LIVE" : "logged only (set SENDGRID_API_KEY to enable)"}`,
      "",
      "  Seeded accounts:",
      "    admin     · it@hqhb.in / Taha@011023",
      "    requestor · mufaddal.safdari@hqhb.in / Mufaddal@1995",
      "    approver  · moiz.barwani@hqhb.in / Moiz@9207",
      ""
    ];
    console.log(banner.join("\n"));
    startScheduler();
    startRetention(); // HQHB storage periods by request type (retention.js)
    startDiskCachePruning(); // remove disk copies the bucket verifiably holds (diskCache.js)
    startCallPruning();      // connected systems' activity log: keep 90 days (connectLog.js)
  });
}

main();
