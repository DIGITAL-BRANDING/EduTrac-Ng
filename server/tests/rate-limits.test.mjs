// Run (from server/):  node tests/rate-limits.test.mjs
// Boots the real Express app and checks that each rate limiter only counts ITS OWN route.
// Regression for: limiters mounted on "/api" made every call (e.g. payroll) count against
// the 3-per-hour password-reset limit, blocking users for an hour.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const procs = [];
let failed = 0;
const check = (name, ok, detail = "") => { console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : "   <-- " + detail)); if (!ok) failed = 1; };

async function boot(port, extraEnv = {}) {
  const p = spawn("node", ["index.js"], { cwd: root, stdio: "ignore", env: { ...process.env,
    SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SERVICE_ROLE_KEY: "x", CLIENT_ORIGIN: "https://app.example.com", PORT: String(port), ...extraEnv } });
  procs.push(p);
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/health`); return; } catch { await new Promise(r => setTimeout(r, 100)); } }
  throw new Error("server did not start on " + port);
}
const post = (port, route, token, extra = {}) => fetch(`http://127.0.0.1:${port}${route}`, {
  method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}), ...extra }, body: "{}" });
const tokenFor = (n) => "fake-token-" + String(n).repeat(30);

try {
  // ── Instance 1: default limits ─────────────────────────────────────────
  await boot(8101);
  let codes = [];
  for (let i = 0; i < 120; i++) codes.push((await post(8101, "/api/finance/children", tokenFor("A"))).status);
  check("120 finance calls by one user are NOT rate-limited by reset/AI limiters", !codes.includes(429), "first 429 at call " + (codes.indexOf(429) + 1));

  let r = await post(8101, "/api/ai-chat", tokenFor("A"));
  check("AI limiter was not consumed by finance traffic (first /ai-chat call is not 429)", r.status !== 429, String(r.status));

  codes = [];
  for (let i = 0; i < 11; i++) codes.push((await post(8101, "/api/reset-staff-password", tokenFor("R"))).status);
  check("reset-staff-password: first 10 allowed, 11th blocked", !codes.slice(0, 10).includes(429) && codes[10] === 429, codes.join(","));
  r = await post(8101, "/api/reset-staff-password", tokenFor("R"));
  check("blocked response carries Retry-After", /^\d+$/.test(r.headers.get("retry-after") || ""), String(r.headers.get("retry-after")));
  r = await post(8101, "/api/finance/children", tokenFor("R"));
  check("same user is still able to use finance after the reset limit is hit", r.status !== 429, String(r.status));

  r = await fetch("http://127.0.0.1:8101/api/finance/children", { method: "POST", headers: { Origin: "https://app.example.com", "Content-Type": "application/json" }, body: "{}" });
  const expose = (r.headers.get("access-control-expose-headers") || "").toLowerCase();
  check("CORS exposes Retry-After so the browser can show the real wait", expose.includes("retry-after"), expose);

  // ── Instance 2: tiny per-user limit, to prove buckets are per user ─────────
  await boot(8102, { RATE_LIMIT_USER_MAX: "5", RATE_LIMIT_IP_MAX: "500" });
  codes = [];
  for (let i = 0; i < 7; i++) codes.push((await post(8102, "/api/finance/children", tokenFor("X"))).status);
  check("per-user limit applies to that user (6th call blocked)", !codes.slice(0, 5).includes(429) && codes[5] === 429, codes.join(","));
  r = await post(8102, "/api/finance/children", tokenFor("Y"));
  check("a DIFFERENT user on the same IP is not affected", r.status !== 429, String(r.status));
} finally { procs.forEach(p => p.kill()); }
process.exit(failed);
