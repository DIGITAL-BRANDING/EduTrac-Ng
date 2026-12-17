# EduTrac NG frontend

This directory contains the static HTML/CSS/JavaScript frontend. Production
hosting is Cloudflare Pages; the Node.js API is a separate Railway service and
the database/auth provider is Supabase.

## Cloudflare Pages settings

- Repository root directory: `client`
- Build command: `node scripts/build-cloudflare.mjs`
- Build output directory: `dist`
- Project type: **Pages** (not a Worker)
- Production branch: `main` (or the branch selected for production)

The build script excludes Netlify-only functions and local config files.
Cloudflare reads `_headers` and `_redirects` from the generated output. The
frontend calls the Railway API directly using `API_BASE_URL` in
`js/config.js`. Set that to the exact Railway public domain, without a trailing
slash. Add the exact Cloudflare Pages/custom frontend origins to Railway's
`CLIENT_ORIGIN`; see [`../server/DEPLOYMENT.md`](../server/DEPLOYMENT.md).

School public websites use path-based URLs such as
`https://edutrac.k-tech.com.ng/al-hujjah`. The Pages Function in `functions/`
rewrites a valid one-segment school slug to `school.html` and leaves the
browser-visible URL unchanged. School portals use the same slug, for example
`/al-hujjah/login`, `/al-hujjah/apply`, `/al-hujjah/results`, and
`/al-hujjah/student-login`; a second Pages Function maps those routes to their
existing pages, which read the school slug from the visible path. The `_routes.json` file
keeps static assets outside the Functions runtime. Deploy this through the
connected Pages Git project (or a Wrangler Pages deployment that includes the
`functions/` directory); dashboard direct upload does not bundle Pages
Functions.

The intended custom frontend domain is `edutrac.k-tech.com.ng`. The frontend
uses `window.location.origin` for Auth return links, so once Cloudflare Pages
serves that hostname, password-reset links use it automatically. The Railway
API URL remains in `API_BASE_URL` and is a separate domain.

## Supabase client configuration

The deployed frontend uses the Supabase project URL and **anon/public key** in
`js/config.js`. These are browser-visible values and must be protected by
correct Auth policies and RLS. Never put a Supabase service-role key in this
directory or in Cloudflare Pages.

On `localhost` or `127.0.0.1`, `js/config.js` uses only the local values stored
in the browser's `EDUTRAC_LOCAL_CONFIG` entry. For example, in DevTools Console:

```js
localStorage.setItem('EDUTRAC_LOCAL_CONFIG', JSON.stringify({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: '<local anon key>'
}));
location.reload();
```

Use the local Supabase keys printed by `supabase start`; never copy the service
role key into the browser.

## Local static server

From this directory:

```powershell
npx --yes http-server . -a 127.0.0.1 -p 5500 -c-1
```

Open `http://127.0.0.1:5500/`. The API defaults to
`http://127.0.0.1:5000`; configure the backend with the same local/staging
Supabase project and allow the local origin in `CLIENT_ORIGIN`.

## Main areas

- `admin/` — school administration
- `portals/` — staff, academic office, bursary, parent, and student portals
- `saas-console/` — platform owner console
- `report-card/` — printable student documents
- `api/` and `js/` — shared auth, database, synchronization, and UI code
- `sw.js` — offline support and static shell caching
