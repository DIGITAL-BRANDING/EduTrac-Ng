// Run:  node client/tests/profile-loader.test.js
// Loads the REAL js/supabase.js and api/database.js in a sandbox with a fake Supabase client
// and checks how getCurrentUser() behaves when the profile query succeeds / fails.
const vm = require('vm'), fs = require('fs'), path = require('path'), assert = require('assert');

const ROW = { id: 'u1', role: 'teacher', school_id: 's1', is_active: true };
const SCHOOL = { id: 's1', name: 'Test School' };
const err = (code, details, message = 'x') => ({ code, details, message });

// scenario(table, cols, calls) -> {data, error}
const SCENARIOS = {
  'happy path (embed works)': (t, c) => ({ data: { ...ROW, schools: SCHOOL }, error: null }),
  'embed breaks (PGRST201), plain works': (t, c) =>
    t === 'users' && /schools[!(]/.test(c) ? { data: null, error: err('PGRST201', 'ambiguous relationship') }
    : t === 'users' ? { data: ROW, error: null } : { data: SCHOOL, error: null },
  'embed breaks AND schools unreadable -> still logs in': (t, c) =>
    t === 'users' && /schools[!(]/.test(c) ? { data: null, error: err('PGRST201', 'x') }
    : t === 'users' ? { data: ROW, error: null } : { data: null, error: err('42501', 'permission denied') },
  'zero rows (no profile / hidden by RLS)': () => ({ data: null, error: err('PGRST116', 'The result contains 0 rows') }),
  'policy recursion (42P17) on every query': () => ({ data: null, error: err('42P17', 'infinite recursion detected in policy for relation "users"') }),
  'duplicate rows (2) is NOT "not found"': () => ({ data: null, error: err('PGRST116', 'The result contains 2 rows') }),
};
const EXPECT = {
  'happy path (embed works)':                         { user: true,  kind: null,          queries: 1, school: SCHOOL },
  'embed breaks (PGRST201), plain works':             { user: true,  kind: null,          queries: 3, school: SCHOOL },
  'embed breaks AND schools unreadable -> still logs in': { user: true, kind: null,        queries: 3, school: null },
  'zero rows (no profile / hidden by RLS)':           { user: false, kind: 'not_found',   queries: 1 },
  'policy recursion (42P17) on every query':          { user: false, kind: 'query_failed', queries: 2, code: '42P17' },
  'duplicate rows (2) is NOT "not found"':            { user: false, kind: 'query_failed', queries: 2 },
};

async function run(file, name) {
  for (const [label, handler] of Object.entries(SCENARIOS)) {
    const calls = [];
    const store = {};
    const fakeDb = {
      auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }) },
      from: (table) => { let cols = ''; const b = {
        select: (c) => { cols = c; return b; }, eq: () => b,
        single: async () => { calls.push(table); return handler(table, cols); },
        maybeSingle: async () => { calls.push(table); return handler(table, cols); },
      }; return b; },
    };
    const win = { supabase: { createClient: () => fakeDb }, __EDUTRAC_CONFIG__: { SUPABASE_URL: 'u', SUPABASE_ANON_KEY: 'k' },
                  location: { pathname: '/login.html' }, addEventListener() {} };
    const ctx = vm.createContext({ window: win, navigator: { onLine: true }, console: { ...console, error() {}, warn() {} },
      localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: k => { delete store[k]; } },
      document: new Proxy({}, { get: () => () => ({ addEventListener() {}, style: {}, classList: { add() {}, remove() {} } }) }),
      setTimeout, clearTimeout, URL, Date });
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: name });
    ctx.db = fakeDb;                                     // `db` is a top-level var in both files
    const user = await vm.runInContext('getCurrentUser()', ctx);
    const e = EXPECT[label], pe = win.__EDUTRAC_LAST_PROFILE_ERROR;
    const ok = (!!user === e.user) && ((pe ? pe.kind : null) === e.kind) && calls.length === e.queries
            && (e.school === undefined || JSON.stringify(user.schools) === JSON.stringify(e.school))
            && (e.code === undefined || pe.code === e.code)
            && (!user || store.et_user_profile);          // successful loads refresh the offline cache
    console.log((ok ? 'PASS  ' : 'FAIL  ') + name.padEnd(18) + label + (ok ? '' : `   got user=${!!user} kind=${pe && pe.kind} queries=${calls.length}`));
    if (!ok) process.exitCode = 1;
  }
}
// Static guard: a bare `schools(...)` embed on the users table breaks (PGRST201) as soon as another
// table links users and schools. These files query users, so they must use the FK hint.
function staticGuard(root) {
  let bad = 0;
  for (const f of ['api/auth.js', 'api/database.js', 'js/supabase.js', 'saas-console/users.html']) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    const m = src.match(/select\((['"`])[^'"`]*\bschools\(/g);
    const ok = !m;
    console.log((ok ? 'PASS  ' : 'FAIL  ') + f.padEnd(24) + 'no bare schools(...) embed on users' + (ok ? '' : '   ' + m.join(' | ')));
    if (!ok) { bad++; process.exitCode = 1; }
  }
  return bad;
}

(async () => {
  const root = path.join(__dirname, '..');
  staticGuard(root);
  await run(path.join(root, 'js/supabase.js'), 'js/supabase.js');
  await run(path.join(root, 'api/database.js'), 'api/database.js');
})();
