# EduTrac NG deployment

Production hosting uses **Cloudflare Pages for the static frontend** and
**Railway for the Node.js API**. The browser talks directly to Railway, so
Railway must allow the exact Cloudflare Pages/custom-domain origin through CORS.

```text
Browser ── static pages/assets ──> Cloudflare Pages (client/)
Browser ── /api/* ───────────────> Railway Express API (server/)
Browser ── auth/database ────────> Supabase (public URL + anon key)
Railway ── privileged operations > Supabase (service-role key, server only)
```

## 1. Deploy the API to Railway

1. Connect the GitHub repository to a Railway service.
2. Set **Root Directory** to `/server` and use `/server/railway.toml` as the
   Railway config file if Railway does not detect it automatically.
3. Add these variables in the Railway service's **production** environment:

   | Variable | Value |
   | --- | --- |
   | `SUPABASE_URL` | Supabase project URL |
   | `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key; keep only in Railway |
   | `CLIENT_ORIGIN` | Exact Cloudflare Pages/custom domains, comma-separated, no trailing slash |
   | `CLIENT_URL` | Canonical production frontend URL, used for invitation/reset links |
   | `OPENAI_API_KEY` | Optional; required for lesson generation |
   | `OPENAI_LESSON_MODEL` | Optional; defaults to `gpt-4o-mini` |
   | `ANTHROPIC_API_KEY` | Optional; required for AI chat |

   Do not set `PORT`; Railway supplies it. Never put the service-role key in
   `client/`, Cloudflare variables, or browser code.

4. Generate a Railway public domain. Verify `https://<railway-domain>/health`
   returns JSON with `status: "ok"`, then verify `/ready` returns HTTP 200
   with `status: "ready"` and `checks.database: "ok"`. Railway's deployment
   health check uses `/ready`, so a deploy is not marked ready while Supabase
   is unavailable or its service credentials are missing.
5. Copy that exact API domain into `API_BASE_URL` in `client/js/config.js`
   (no trailing slash). The checked-in value is the existing Railway domain;
   update it if the Railway service uses a different domain.

## 2. Deploy the frontend to Cloudflare Pages

Create a Pages project from the same GitHub repository. Use these settings:

| Cloudflare Pages setting | Value |
| --- | --- |
| Production branch | `main` (or the branch used for production) |
| Root directory | `client` |
| Build command | `node scripts/build-cloudflare.mjs` |
| Build output directory | `dist` |

Choose the **Pages** project type. Do not create a Worker/Workers Build for this
frontend, and do not set `npx wrangler deploy` as its deploy command. A build
log that says `Executing user deploy command: npx wrangler deploy` is deploying
a Worker; that configuration will not use the Pages output-directory setting
above.

The build script copies the deployable static app to `client/dist` while leaving
Netlify-only edge functions, local config, and environment files out of the
published site. The `client/_headers` and `client/_redirects` files are copied
to the output and read by Cloudflare Pages. They set browser security/cache
headers and the favicon redirect. There is no external API proxy: the frontend
calls the Railway domain directly, which is why exact CORS configuration is
required.

After the first successful deployment, add the custom domain from the Pages
project's **Custom domains** tab. Set up `edutrac.k-tech.com.ng` there before
creating a DNS CNAME. If `k-tech.com.ng` is already managed in Cloudflare DNS,
Cloudflare can create the record. If DNS is hosted elsewhere, create this at
the authoritative DNS provider after adding the custom domain in Pages:

```text
Type:   CNAME
Name:   edutrac
Target: <your-pages-project>.pages.dev
```

This is the only frontend DNS hostname required. Individual school websites
use path URLs on this domain (for example, `/al-hujjah`) and do not need
per-school DNS records. After the custom domain becomes active, set these
Railway variables:

```text
CLIENT_ORIGIN=https://edutrac.k-tech.com.ng
CLIENT_URL=https://edutrac.k-tech.com.ng
```

If you also need to test the `pages.dev` production URL, add that exact origin
to `CLIENT_ORIGIN` as a comma-separated value. Add preview origins only when
needed and only for deployments you trust.

## 3. Configure Supabase Auth redirects

In Supabase Dashboard → **Authentication → URL Configuration**:

- Set **Site URL** to `https://edutrac.k-tech.com.ng`.
- Add `https://edutrac.k-tech.com.ng/**` to **Additional Redirect URLs**.
- Add the `pages.dev` production URL only if you intend to use it for testing.
- Keep local development URLs such as `http://127.0.0.1:5500/**` only if local
  Auth testing is needed.
- For preview deployments, add a narrowly scoped wildcard for this Pages
  project only; do not allow arbitrary preview providers/domains.

This is needed for password reset and invitation links that redirect to
`reset-password.html`.

## 4. Verify the deployment

- Open the Cloudflare site and load `/login.html`, `/saas-console/login.html`,
  and one nested portal page directly, then refresh each page.
- In browser DevTools → Network, confirm `/health` on Railway returns 200 and
  `/ready` returns 200 with its database check ready. Confirm API calls have
  the Cloudflare `Access-Control-Allow-Origin` response header and an
  `X-Request-ID` header for support correlation.
- Test sign-in and password reset with a test account, then verify each role's
  access against the intended school.
- Test AI endpoints only after adding their provider keys in Railway.
- Check the browser console for blocked CORS, Supabase Auth redirect, and
  service-worker errors. Check the Cloudflare response headers on `sw.js` and
  private HTML pages; they must not be served with long-lived shared caching.
- After changing frontend code or config, confirm the service worker updates
  and test once in a clean browser profile to rule out an older offline cache.

### Release and rollback checklist

1. Deploy the API and confirm `/health` and `/ready` before deploying the
   frontend that depends on it.
2. Verify CORS from the production frontend origin and exercise a low-risk
   read-only flow before enabling school workflows.
3. Monitor Railway request logs for elevated 5xx responses, readiness failures,
   and latency. Use each response's `X-Request-ID` to find the matching log
   entry; logs intentionally omit request bodies and query strings.
4. If a release fails, roll the Railway service or Cloudflare Pages project
   back to the last known-good deployment, verify `/ready` and login, then
   investigate using the request ID. Do not apply an unreviewed database
   migration as part of an application rollback.

## Local configuration

For local browser tests, `client/js/config.js` deliberately does not fall back
to production Supabase when the site is opened on `localhost` or `127.0.0.1`.
Configure a local/staging Supabase URL and anon key in the browser's
`EDUTRAC_LOCAL_CONFIG` localStorage entry. The backend `.env` should use the
same local/staging Supabase project, never a production service-role key.
