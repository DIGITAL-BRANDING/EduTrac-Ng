const RESERVED_PATHS = new Set([
  "www", "api", "app", "admin", "login", "portal", "saas", "support",
  "mail", "ftp", "edutrac",
]);

export async function onRequestGet(context) {
  const slug = String(context.params.slug || "").toLowerCase();
  if (
    slug.length > 48 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
    RESERVED_PATHS.has(slug)
  ) {
    return context.next();
  }

  const pageUrl = new URL("/school.html", context.request.url);
  pageUrl.searchParams.set("slug", slug);
  const pageRequest = new Request(pageUrl, {
    method: "GET",
    headers: context.request.headers,
  });
  return context.env.ASSETS.fetch(pageRequest);
}

export async function onRequestHead(context) {
  const slug = String(context.params.slug || "").toLowerCase();
  if (
    slug.length > 48 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
    RESERVED_PATHS.has(slug)
  ) {
    return context.next();
  }

  const pageUrl = new URL("/school.html", context.request.url);
  pageUrl.searchParams.set("slug", slug);
  return context.env.ASSETS.fetch(new Request(pageUrl, {
    method: "HEAD",
    headers: context.request.headers,
  }));
}
