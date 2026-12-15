import express from "express";
import cors from "cors";
import dotenv from "dotenv";

import helmet from "helmet";
import rateLimit from "express-rate-limit";

import lessonRoute from "./routes/lesson.js";
import aiChatRoute from "./routes/aiChat.js";
import provisionRoute from "./routes/provisionSchool.js";
import resetPasswordRoute from "./routes/resetStaffPassword.js";
import userRoutes from "./routes/users.js";
import publicApplicationRoute from "./routes/publicApplication.js";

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

app.use((err, _req, res, next) => {
  if (err?.message === "CORS origin not allowed") {
    return res.status(403).json({ error: "CORS origin not allowed" });
  }
  return next(err);
});

// ── Body Parser ───────────────────────────────────────────────────
app.use(express.json({ limit: "32kb" }));

// ── Health Check (Railway uses this) ─────────────────────────────
app.get("/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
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
app.use("/api", userRoutes);

// ── 404 for unknown routes ────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});

// ── Start Server ──────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`EduTrack backend running on port ${PORT}`);
  console.log(`CORS origin: ${rawOrigins}`);
});
