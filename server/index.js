import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import crypto from "node:crypto";

import helmet from "helmet";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";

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
    // Without this the browser hides Retry-After, so the UI can only guess the wait.
    exposedHeaders: ["Retry-After", "RateLimit-Reset", "RateLimit-Remaining"],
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
// Who is making the request? A signed-in user gets their OWN bucket (hash of the bearer
// token, never stored raw). Everyone else is keyed by IP. This matters in Nigeria: a school's
// Wi-Fi, or a mobile carrier (CGNAT), puts many different people behind ONE public IP, so
// IP-only limits make colleagues block each other.
// The token is not verified here, so a rotating fake token could dodge the per-user limit;
// that is why the (higher) per-IP limiter below stays as a backstop.
const identityKey = (req) => {
  const m = /^Bearer\s+(.{20,})$/i.exec(req.headers.authorization || "");
  return m
    ? "u:" + crypto.createHash("sha256").update(m[1]).digest("hex").slice(0, 32)
    : "ip:" + ipKeyGenerator(req.ip);
};

const envInt = (name, fallback) => {
  const n = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// Backstop for the whole API: per IP, generous enough for a school sharing one connection.
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: envInt("RATE_LIMIT_IP_MAX", 3000),
  message: { success: false, message: "Too many API requests from this network. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false
});

// Per signed-in user across the whole API.
const userLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: envInt("RATE_LIMIT_USER_MAX", 600),
  keyGenerator: identityKey,
  message: { success: false, message: "Too many requests. Please slow down and try again shortly." },
  standardHeaders: true,
  legacyHeaders: false
});

// IMPORTANT: the three limiters below are mounted on their OWN path only (see below).
// Mounting them on "/api" would count every API call, e.g. payroll, against them.
const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  keyGenerator: identityKey,
  message: { success: false, message: "AI request limit exceeded. Please wait before trying again." },
  standardHeaders: true,
  legacyHeaders: false
});

const passwordResetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyGenerator: identityKey,
  message: { success: false, message: "Too many password reset attempts. Try again later." },
  standardHeaders: true,
  legacyHeaders: false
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
app.use("/api", globalLimiter, userLimiter);

// ── API Routes ────────────────────────────────────────────────────
app.use("/api", lessonRoute);
app.use("/api/ai-chat", aiLimiter);
app.use("/api", aiChatRoute);
app.use("/api", provisionRoute);
app.use("/api/reset-staff-password", passwordResetLimiter);
app.use("/api", resetPasswordRoute);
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
