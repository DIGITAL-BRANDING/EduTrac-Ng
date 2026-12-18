const RESERVED_PATHS = new Set([
  'www', 'api', 'app', 'admin', 'login', 'portal', 'saas', 'support',
  'mail', 'ftp', 'edutrac',
]);

const SCHOOL_ACTIONS = new Map([
  ['login', '/login.html'],
  ['apply', '/student-application.html'],
  ['track-admission', '/student-application.html?mode=track'],
  ['results', '/portals/parent/result-checker.html'],
  ['student-login', '/portals/student/login.html'],
]);

function buildSchoolActionRequest(context) {
  const slug = String(context.params.slug || '').toLowerCase();
  const action = String(context.params.action || '').toLowerCase();
  const assetPath = SCHOOL_ACTIONS.get(action);

  if (
    !assetPath ||
    slug.length > 48 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
    RESERVED_PATHS.has(slug)
  ) return null;

  const pageUrl = new URL(assetPath, context.request.url);
  pageUrl.searchParams.set('school_slug', slug);
  return new Request(pageUrl, {
    method: context.request.method,
    headers: context.request.headers,
  });
}

export async function onRequestGet(context) {
  const pageRequest = buildSchoolActionRequest(context);
  return pageRequest ? context.env.ASSETS.fetch(pageRequest) : context.next();
}

export async function onRequestHead(context) {
  const pageRequest = buildSchoolActionRequest(context);
  return pageRequest ? context.env.ASSETS.fetch(pageRequest) : context.next();
}
