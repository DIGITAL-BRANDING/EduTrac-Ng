import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import crypto from "node:crypto";

import helmet from "helmet";
import rateLimit from "express-rate-limit";

import lessonRoute from "./routes/lesson.js";
import aiChatRoute from "./routes/aiChat.js";
import provisionRoute from "./routes/provisionSchool.js";
import resetPasswordRoute from "./routes/resetStaffPassword.js";
import userRoutes from "./routes/users.js";
import publicApplicationRoute from "./routes/publicApplication.js";
import schoolFinanceRoute, { startFeeReconciliation } from "./routes/schoolFinance.js";
import institutionWorkflowsRoute from "./routes/institutionWorkflows.js";

dotenv.config();

const app = express();
app.set("trust proxy", 1);

// ── Security Middleware ───────────────────────────────────────────
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false
  })
);

// Give every request a server-generated correlation ID. Keep operational logs
// useful without recording headers, query strings, request bodies, or user data.
app.use((req, res, next) => {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  req.requestId = requestId;
  res.setHeader("X-Request-ID", requestId);
  res.on("finish", () => {
    console.log(JSON.stringify({
      level: "info",
      event: "http_request",
      request_id: requestId,
      method: req.method,
      path: req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path,
      status_code: res.statusCode,
      duration_ms: Date.now() - startedAt,
    }));
  });
  next();
});

// ── CORS ──────────────────────────────────────────────────────────
// In production, set CLIENT_ORIGIN to the exact Cloudflare Pages/custom domain.
// Multiple trusted origins can be comma-separated, without trailing slashes.
const rawOrigins = process.env.CLIENT_ORIGIN || "";
const allowedOrigins = rawOrigins.split(",").map((o) => o.trim()).filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new Error("CORS origin not allowed"));
    },
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true
  })
);

// ── Body Parser ───────────────────────────────────────────────────
app.use(express.json({ limit: "32kb" }));

// ── Liveness and readiness ────────────────────────────────────────
app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "edutrac-api", timestamp: new Date().toISOString() });
});

app.get("/ready", async (req, res) => {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(503).json({
      status: "not_ready",
      checks: { database: "not_configured" },
      request_id: req.requestId,
    });
  }

  try {
    const { error } = await supabase.from("schools").select("id").limit(1);
    if (error) throw error;
    return res.json({ status: "ready", checks: { database: "ok" } });
  } catch (error) {
    console.error(JSON.stringify({
      level: "error",
      event: "readiness_check_failed",
      request_id: req.requestId,
      error_code: error?.code || "DATABASE_UNAVAILABLE",
    }));
    return res.status(503).json({
      status: "not_ready",
      checks: { database: "unavailable" },
      request_id: req.requestId,
    });
  }
});

/*
|--------------------------------------------------------------------------
| RATE LIMITERS
|--------------------------------------------------------------------------
*/
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: { success: false, message: "Too many API requests. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false
});

const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { success: false, message: "AI request limit exceeded. Please wait before trying again." }
});

const passwordResetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  message: { success: false, message: "Too many password reset attempts. Try again later." }
});

const accountInviteLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 15,
  message: { error: "Too many account invitations. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

const publicTrackingLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: "Too many status checks. Please wait a few minutes and try again." },
  standardHeaders: true,
  legacyHeaders: false,
});

// ── Apply Global Limiter to all /api Routes ───────────────────────
app.use("/api", globalLimiter);

// ── API Routes ────────────────────────────────────────────────────
app.use("/api", lessonRoute);
app.use("/api", aiLimiter, aiChatRoute);
app.use("/api", provisionRoute);
app.use("/api", passwordResetLimiter, resetPasswordRoute);
app.use("/api/create-staff", accountInviteLimiter);
app.use("/api/create-platform-user", accountInviteLimiter);
app.use("/api/create-school-admin", accountInviteLimiter);
app.use("/api/link-parent-students", accountInviteLimiter);
app.use("/api/track-application", publicTrackingLimiter);
app.use("/api", publicApplicationRoute);
app.use("/api/finance", schoolFinanceRoute);
app.use("/api/institution", institutionWorkflowsRoute);
app.use("/api", userRoutes);

// ── 404 for unknown routes ────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: "Route not found", request_id: req.requestId });
});

// ── Central safe error response ───────────────────────────────────
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);

  const isCorsError = err?.message === "CORS origin not allowed";
  const parsedStatus = Number(err?.status);
  const status = isCorsError
    ? 403
    : Number.isInteger(parsedStatus) && parsedStatus >= 400 && parsedStatus < 500
      ? parsedStatus
      : 500;
  const error = isCorsError
    ? "Origin is not allowed"
    : status === 400
      ? "Invalid request body"
      : status === 413
        ? "Request body too large"
        : "Internal server error";

  console.error(JSON.stringify({
    level: "error",
    event: "request_failed",
    request_id: req.requestId,
    method: req.method,
    path: req.path,
    status_code: status,
    error_code: err?.code || err?.name || "REQUEST_ERROR",
  }));

  res.status(status).json({ error, request_id: req.requestId });
});

// ── Start Server ──────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  startFeeReconciliation();
  console.log(`EduTrack backend running on port ${PORT}`);
  console.log(`CORS origin: ${rawOrigins}`);
});
