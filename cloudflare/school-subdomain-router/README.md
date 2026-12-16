# School subdomain routing

This Worker routes `https://{school-slug}.edutrac.k-tech.com.ng` to the existing Cloudflare Pages deployment. It serves `/school.html` at each tenant's root and proxies the rest of the static assets to Pages.

## Before enabling it

1. Run `supabase/audit/20261216_school_subdomains_and_landing_templates.sql` in the Supabase SQL Editor.
2. Deploy the updated frontend to the existing Pages project.
3. Check that the Pages deployment's permanent hostname is `edutrac-ng.pages.dev`. If it differs, update `PAGES_ORIGIN` in `wrangler.toml`.
4. In Cloudflare DNS for `k-tech.com.ng`, add a proxied wildcard CNAME named `*.edutrac` pointing to the Pages project's `*.pages.dev` hostname.
5. Ensure the edge certificate covers `*.edutrac.k-tech.com.ng`. Cloudflare Pages does not support wildcard custom domains, so the wildcard requests must be handled by this Worker route. Cloudflare Universal SSL on the parent zone may not cover this two-level hostname; use a certificate that covers the nested wildcard, or delegate `edutrac.k-tech.com.ng` as its own Cloudflare zone and enable Universal SSL there.
6. From this directory, deploy with `npx wrangler deploy` and bind the Worker route `*.edutrac.k-tech.com.ng/*` to the `k-tech.com.ng` zone.

Use a test school first. A slug such as `alhujja` should resolve to `https://alhujja.edutrac.k-tech.com.ng` after the database, DNS, certificate, Worker, and Pages deployment are ready.
