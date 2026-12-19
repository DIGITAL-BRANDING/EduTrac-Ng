// ============================================================
//  EduTrack NG — Supabase Client & Shared Utilities
//  Credentials are loaded from js/config.js
// ============================================================

const SUPABASE_URL      = (window.__EDUTRAC_CONFIG__ || {}).SUPABASE_URL;
const SUPABASE_ANON_KEY = (window.__EDUTRAC_CONFIG__ || {}).SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error(
    'EduTrack NG: SUPABASE_URL or SUPABASE_ANON_KEY missing.\n' +
    'Check js/config.js for production, or EDUTRAC_LOCAL_CONFIG for localhost.'
  );
}

const { createClient } = window.supabase;
var db = (SUPABASE_URL && SUPABASE_ANON_KEY)
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null;


// ── Path Helpers ─────────────────────────────────────────────
// Returns correct relative path to root based on actual folder depth
function getRootPath() {
  const depth = window.location.pathname.split('/').filter(Boolean).length;
  return depth <= 1 ? './' : '../'.repeat(depth - 1);
}

// ── Auth Helpers ─────────────────────────────────────────────
async function getSession() {
  const { data: { session } } = await db.auth.getSession();
  return session;
}

async function apiRequest(path, options = {}) {
  const session = await getSession();
  if (!session?.access_token) throw new Error('Your session has expired. Please sign in again.');
  const apiBase = String((window.__EDUTRAC_CONFIG__ || {}).API_BASE_URL || '').replace(/\/$/, '');
  const response = await fetch(apiBase + path, {
    method: options.method || 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${session.access_token}`,
    },
    body: JSON.stringify(options.body || {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  let result = {};
  try { result = await response.json(); } catch (_) {}
  if (!response.ok) {
    const error = new Error(result.error || ('The service returned an unexpected response (HTTP ' + response.status + '). Please try again.'));
    error.status = response.status;
    error.retryAfter = response.headers.get('Retry-After');
    throw error;
  }
  return result;
}

async function publicApiRequest(path, body = {}) {
  const apiBase = String((window.__EDUTRAC_CONFIG__ || {}).API_BASE_URL || '').replace(/\/$/, '');
  const response = await fetch(apiBase + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let result = {};
  try { result = await response.json(); } catch (_) {}
  if (!response.ok) throw new Error(result.error || 'The request could not be completed. Please try again.');
  return result;
}

// Loads the signed-in user's profile + school. Never swallows the reason for a failure:
//  - embed (schools(*)) failing must not block login -> retry without the embed
//  - "no row" and "query failed" are different problems and are reported differently
async function _edutracFetchProfile(userId) {
  // The FK hint is REQUIRED: users and schools are also linked through payroll_profiles and
  // institution_staff_titles, so a bare `schools(*)` fails with PGRST201 (ambiguous relationship).
  const first = await db.from('users').select('*, schools!users_school_id_fkey(*)').eq('id', userId).single();
  if (!first.error && first.data) return { data: first.data };

  const notFound = (e) => !!e && e.code === 'PGRST116' && /\b0 rows\b/.test(String(e.details || ''));
  if (notFound(first.error)) return { error: first.error, kind: 'not_found' };

  // Retry WITHOUT the embed (ambiguous relationship, schools RLS error, etc.)
  const plain = await db.from('users').select('*').eq('id', userId).single();
  if (!plain.error && plain.data) {
    let school = null;
    if (plain.data.school_id) {
      const s = await db.from('schools').select('*').eq('id', plain.data.school_id).maybeSingle();
      if (!s.error) school = s.data || null;
    }
    console.warn('[AUTH] Profile loaded without the schools embed. Embed error was:', first.error);
    return { data: { ...plain.data, schools: school } };
  }
  const err = plain.error || first.error;
  return { error: err, kind: notFound(err) ? 'not_found' : 'query_failed' };
}

function _edutracRememberProfileError(kind, err) {
  window.__EDUTRAC_LAST_PROFILE_ERROR = kind
    ? { kind, code: err && err.code, message: err && err.message, details: err && err.details }
    : null;
  if (kind) console.error('[AUTH] Could not load profile:', window.__EDUTRAC_LAST_PROFILE_ERROR);
}

async function getCurrentUser() {
  const session = await getSession();
  if (!session) return null;

  if (navigator.onLine) {
    try {
      const r = await _edutracFetchProfile(session.user.id);
      if (r.data) {
        _edutracRememberProfileError(null);
        try {
          localStorage.setItem('et_user_profile', JSON.stringify(r.data));
          localStorage.setItem('et_user_profile_verified_at', String(Date.now()));
        } catch {}
        return r.data;
      }
      _edutracRememberProfileError(r.kind, r.error);
    } catch (error) {
      console.warn('[AUTH] Profile refresh failed; checking this device cache:', error?.message);
    }
  }

  // A local profile is accepted only with the current Supabase session and a
  // recent successful online verification. This supports temporary outages,
  // but never creates an offline password login after the user signed out.
  try {
    const verifiedAt = Number(localStorage.getItem('et_user_profile_verified_at'));
    const maxAge = 72 * 60 * 60 * 1000;
    if (!verifiedAt || Date.now() - verifiedAt > maxAge || verifiedAt > Date.now() + 5 * 60 * 1000) return null;
    const cached = JSON.parse(localStorage.getItem('et_user_profile') || 'null');
    return cached?.id === session.user.id ? cached : null;
  } catch {
    return null;
  }
}

async function requireAuth(allowedRoles = []) {
  const offlineSession = window.EduOfflineAuth?.getSession?.();
  if (offlineSession) {
    const user = offlineSession.user;
    const route = window.location.pathname;
    const localRouteAllowed = (user.role === 'admin' && route === '/admin/timetable.html') ||
      (user.role === 'teacher' && route === '/portals/staff/timetable.html');
    if (!localRouteAllowed || (allowedRoles.length && !allowedRoles.includes(user.role))) {
      const destination = user.role === 'teacher' ? '/portals/staff/timetable.html' : '/admin/timetable.html';
      window.location.replace(destination);
      return null;
    }
    return user;
  }

  const session = await getSession();
  if (!session) { window.location.href = '/login.html'; return null; }
  const user = await getCurrentUser();
  if (!user) {
    if (navigator.onLine) window.location.href = '/login.html';
    return null;
  }
  if (user.is_active === false) {
    await db.auth.signOut();
    window.location.href = '/login.html'; return null;
  }
  if (allowedRoles.length && !allowedRoles.includes(user.role)) {
    window.location.href = '/login.html'; return null;
  }
  return user;
}

// Current-browser logout. The server revoke is best-effort; navigation/local
// sign-out must still work when the network is unavailable.
async function logout() {
  // Run cache cleanup in the background. Clearing the local session must not
  // depend on IndexedDB or a successful network request.
  try {
    if (typeof clearPortalCacheOnLogout === 'function') {
      Promise.resolve(clearPortalCacheOnLogout()).catch(error => console.warn('Offline cache cleanup will retry later:', error));
    }
  } catch (error) {
    console.warn('Could not clear the offline portal cache:', error);
  }
  try {
    if (db?.auth?.signOut) {
      await Promise.race([
        db.auth.signOut({ scope: 'local' }),
        new Promise(resolve => setTimeout(resolve, 250))
      ]);
    }
  } catch (error) {
    console.warn('Remote sign-out could not complete; clearing this browser session:', error);
  } finally {
    try {
      const authKeys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
        .filter(key => key && (
          key.includes('supabase') || key.includes('auth-token') ||
          key.startsWith('et_user') || key.startsWith('et_student') ||
          key === 'user' || key === 'et_pending_logout'
        ));
      authKeys.forEach(key => localStorage.removeItem(key));
      sessionStorage.clear();
    } catch (error) {
      console.warn('Could not clear local session storage:', error);
    }
    let loginPath = '/login.html';
    try {
      const saved = localStorage.getItem('et_school_login_return_url');
      if (saved && /^\/[a-z0-9]+(?:-[a-z0-9]+)*\/login$/.test(saved)) loginPath = saved;
    } catch {}
    if (!navigator.onLine) {
      _showOfflineLogoutNotice(loginPath);
      return;
    }
    window.location.replace(new URL(loginPath, window.location.origin).href);
  }
}

function _showOfflineLogoutNotice(loginPath) {
  try { history.replaceState(null, '', '/offline.html?logout=complete'); } catch {}
  document.title = 'Signed out — EduTrac NG';
  const main = document.createElement('main');
  main.style.cssText = 'min-height:100vh;display:grid;place-content:center;padding:24px;background:#0d1117;color:#e2e8f0;font:16px system-ui,sans-serif;text-align:center';
  const card = document.createElement('section');
  card.style.cssText = 'max-width:420px;padding:32px 26px;background:#161d2e;border:1px solid #293246;border-radius:18px';
  const title = document.createElement('h1');
  title.textContent = 'You are signed out';
  title.style.cssText = 'font-size:22px;margin:0 0 12px';
  const message = document.createElement('p');
  message.textContent = 'Your session has been cleared on this device. You are offline; reconnect to sign in again.';
  message.style.cssText = 'color:#aab5c7;line-height:1.6;margin:0 0 18px';
  const link = document.createElement('a');
  link.href = loginPath;
  link.textContent = 'Open login page';
  link.style.cssText = 'display:inline-block;color:#fff;background:#087447;padding:11px 18px;border-radius:9px;text-decoration:none;font-weight:700';
  card.append(title, message, link);
  main.append(card);
  document.body.replaceChildren(main);
  window.addEventListener('online', () => window.location.replace(loginPath), { once: true });
}

// ── Notification Toast ───────────────────────────────────────
function toast(message, type = 'success') {
  const existing = document.getElementById('et-toast');
  if (existing) existing.remove();
  const t = document.createElement('div');
  t.id = 'et-toast';
  // Sanitize type to only allow safe CSS class characters
  t.className = 'et-toast et-toast--' + String(type).replace(/[^a-zA-Z0-9_-]/g, '');
  const span = document.createElement('span');
  span.textContent = message; // textContent prevents XSS — no HTML parsing
  t.appendChild(span);
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('et-toast--show'), 10);
  setTimeout(() => { t.classList.remove('et-toast--show'); setTimeout(() => t.remove(), 300); }, 3000);
}

// ── Format Helpers ───────────────────────────────────────────
function formatDate(dateStr) {
  if (!dateStr) return '—';
  return new Date(dateStr).toLocaleDateString('en-NG', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatMoney(amount) {
  if (amount === null || amount === undefined) return '₦0';
  return '₦' + Number(amount).toLocaleString('en-NG');
}

function formatPercent(val, total) {
  if (!total) return '0%';
  return Math.round((val / total) * 100) + '%';
}

function gradeFromScale(score, scale) {
  if (!scale || !scale.length) return { grade: '—', remark: '—' };
  const match = scale.find(s => score >= s.min_score && score <= s.max_score);
  return match || { grade: 'F9', remark: 'Fail' };
}

// ── Loading / Empty / Error ──────────────────────────────────
function showLoader(container, message = 'Loading…') {
  if (typeof container === 'string') container = document.querySelector(container);
  if (!container) return;
  container.innerHTML = '';
  const loader = document.createElement('div');
  loader.className = 'et-loader';
  const spinner = document.createElement('div');
  spinner.className = 'et-spinner';
  loader.appendChild(spinner);
  const p = document.createElement('p');
  p.textContent = message; // textContent prevents XSS
  loader.appendChild(p);
  container.appendChild(loader);
}

function showError(container, message) {
  if (typeof container === 'string') container = document.querySelector(container);
  if (!container) return;
  container.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'et-empty';
  const icon = document.createElement('div');
  icon.className = 'et-empty__icon';
  icon.textContent = '⚠️';
  wrap.appendChild(icon);
  const p = document.createElement('p');
  p.textContent = message; // textContent prevents XSS
  wrap.appendChild(p);
  container.appendChild(wrap);
}

function showEmpty(container, message, icon = '(empty)') {
  if (typeof container === 'string') container = document.querySelector(container);
  if (!container) return;
  const wrap = document.createElement('div');
  wrap.className = 'et-empty';
  const iconEl = document.createElement('div');
  iconEl.className = 'et-empty__icon';
  iconEl.textContent = String(icon ?? '');
  wrap.appendChild(iconEl);
  const p = document.createElement('p');
  p.textContent = String(message ?? '');
  wrap.appendChild(p);
  container.replaceChildren(wrap);
}

// ── Modal Helpers ────────────────────────────────────────────
function openModal(id) {
  const m = document.getElementById(id);
  if (m) { m.classList.add('active'); document.body.style.overflow = 'hidden'; }
}

function closeModal(id) {
  const m = document.getElementById(id);
  if (m) { m.classList.remove('active'); document.body.style.overflow = ''; }
}

document.addEventListener('click', e => {
  if (e.target.classList.contains('modal')) closeModal(e.target.id);
});
