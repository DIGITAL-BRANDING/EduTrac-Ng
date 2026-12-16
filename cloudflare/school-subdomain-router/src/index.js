const TENANT_SUFFIX = ".edutrac.k-tech.com.ng";

export default {
  async fetch(request, env) {
    const incoming = new URL(request.url);
    const host = incoming.hostname.toLowerCase();
    const slug = host.endsWith(TENANT_SUFFIX)
      ? host.slice(0, -TENANT_SUFFIX.length)
      : "";

    if (!/^[a-z0-9]{1,48}$/.test(slug)) {
      return new Response("School website not found", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    const pagesOrigin = String(env.PAGES_ORIGIN || "").replace(/^https?:\/\//i, "").replace(/\/$/, "");
    if (!pagesOrigin || !pagesOrigin.endsWith(".pages.dev")) {
      return new Response("School website router is not configured", { status: 503 });
    }

    const upstream = new URL(incoming.pathname === "/" ? "/school.html" : incoming.pathname, `https://${pagesOrigin}`);
    upstream.search = incoming.search;
    const headers = new Headers(request.headers);
    headers.set("x-edutrac-school-host", host);
    headers.set("x-edutrac-school-slug", slug);
    const upstreamRequest = new Request(upstream, {
      method: request.method,
      headers,
      body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
      redirect: "manual",
    });
    return fetch(upstreamRequest);
  },
};
