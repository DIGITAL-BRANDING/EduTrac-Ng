// ============================================================
//  EduTrack NG v2 — api/auth.js
//  Unified Auth Guard: checks login status, role vs folder,
//  redirects instantly on mismatch.
//
//  OFFLINE FIX (v2.1):
//   • User profile is cached in localStorage after every
//     successful network fetch (key: 'et_user_profile').
//   • When offline, authGuard falls back to the cached profile
//     instead of redirecting to login.
//   • Redirects to login ONLY when navigator.onLine is true
//     AND the network fetch genuinely returns no user.
//   • On reconnect, the next successful fetch refreshes the
//     cache so it never goes stale.
// ============================================================

const PROFILE_CACHE_KEY = 'et_user_profile';
const PROFILE_CACHE_TIME_KEY = 'et_user_profile_verified_at';
const PROFILE_CACHE_MAX_AGE_MS = 72 * 60 * 60 * 1000;

// Map each role to its portal folder
const ROLE_PORTALS = {
  admin:        '/admin/',
  exam_officer: '/portals/academic-office/',
  vp_academic:  '/portals/academic-office/',
  vp_admin:     '/portals/admin-office/',
  registrar:    '/portals/admin-office/',
  accountant:   '/portals/bursary/',
  bursary:      '/portals/bursary/',
  teacher:      '/portals/staff/',
  parent:       '/portals/parent/',
  student:      '/portals/student/',
  saas_owner:   '/saas-console/',
};

// Which roles are allowed in each portal folder
const PORTAL_ALLOWED_ROLES = {
  '/admin/':                   ['admin', 'saas_owner'],
  '/portals/academic-office/': ['exam_officer', 'vp_academic', 'admin'],
  '/portals/admin-office/':    ['vp_admin', 'registrar', 'admin'],
  '/portals/bursary/':         ['accountant', 'bursary', 'admin'],
  '/portals/staff/':           ['teacher', 'admin'],
  '/portals/parent/':          ['parent'],
  '/portals/student/':         ['student'],
  '/saas-console/':            ['saas_owner'],
};

// ── Profile cache helpers ──────────────────────────────────────
function _saveProfileCache(user) {
  try {
    localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(user));
    localStorage.setItem(PROFILE_CACHE_TIME_KEY, String(Date.now()));
  } catch {}
}

function _loadProfileCache() {
  try {
    const verifiedAt = Number(localStorage.getItem(PROFILE_CACHE_TIME_KEY));
    if (!Number.isFinite(verifiedAt) || verifiedAt <= 0 || Date.now() - verifiedAt > PROFILE_CACHE_MAX_AGE_MS || verifiedAt > Date.now() + 5 * 60 * 1000) {
      _clearProfileCache();
      return null;
    }
    const raw = localStorage.getItem(PROFILE_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function _clearProfileCache() {
  try {
    localStorage.removeItem(PROFILE_CACHE_KEY);
    localStorage.removeItem(PROFILE_CACHE_TIME_KEY);
  } catch {}
}

// ── Main Auth Guard ────────────────────────────────────────────
// Call at top of every portal page. Returns user or null.
// Pass explicit allowedRoles to override folder-based check.
async function authGuard(allowedRoles = null) {
  const offlineSession = window.EduOfflineAuth?.getSession?.();
  if (offlineSession) {
    const user = offlineSession.user;
    const route = window.location.pathname;
    const localRouteAllowed = (user.role === 'admin' && route === '/admin/timetable.html') ||
      (user.role === 'teacher' && route === '/portals/staff/timetable.html');
    if (!localRouteAllowed || (allowedRoles?.length && !allowedRoles.includes(user.role))) {
      const destination = user.role === 'teacher' ? '/portals/staff/timetable.html' : '/admin/timetable.html';
      window.location.replace(destination);
      return null;
    }
    return user;
  }

  // ── 1. Check Supabase session (works offline — stored in localStorage)
  let session = null;
  try {
    session = await db.auth.getSession().then(r => r.data.session);
  } catch { session = null; }

  if (!session) {
    // No session at all — must login regardless of connectivity
    _redirectToLogin();
    return null;
  }

  // ── 2. Try fetching fresh user profile from Supabase
  let user = null;
  let fetchedFromNetwork = false;

  try {
    const { data, error } = await db.from('users')
      .select('*, schools!users_school_id_fkey(*)')
      .eq('id', session.user.id)
      .single();

    if (data && !error) {
      user = data;
      fetchedFromNetwork = true;
      _saveProfileCache(user); // ← keep cache fresh on every successful load
    }
  } catch {
    // Network unavailable — will fall back to cache below
  }

  // ── 3. If network fetch failed, fall back to cached profile
  if (!user) {
    user = _loadProfileCache();

    if (user) {
      // Validate cached profile belongs to this session
      if (user.id !== session.user.id) {
        _clearProfileCache();
        user = null;
      }
    }
  }

  // ── 4. No user at all — only redirect if we are truly online
  //       (offline with no cache → show offline page, don't kick out)
  if (!user) {
    if (navigator.onLine) {
      _redirectToLogin();
    } else {
      _showOfflineBanner();
    }
    return null;
  }

  // ── 5. Account deactivated — only enforce when online
  //       (avoid signing out someone who is offline)
  if (user.is_active === false && fetchedFromNetwork) {
    _clearProfileCache();
    await db.auth.signOut();
    _redirectToLogin();
    return null;
  }

  // ── 6. Role check
  const roles = allowedRoles || _getRolesForCurrentPath();

  if (roles.length && !roles.includes(user.role)) {
    const correctPortal = ROLE_PORTALS[user.role];
    if (correctPortal) {
      window.location.href = correctPortal + 'index.html';
    } else {
      _redirectToLogin();
    }
    return null;
  }

  return user;
}

// ── Login page: redirect if already authed ─────────────────────
async function redirectIfLoggedIn() {
  // Only try to redirect if we're online OR have a valid cached session
  const session = await db.auth.getSession().then(r => r.data.session).catch(() => null);
  if (!session) {
    // No session at all — don't block login page
    return;
  }

  // Session exists — try to get user role
  let user = null;
  
  // Online: fetch fresh user data
  if (navigator.onLine) {
    try {
      const { data } = await db.from('users')
        .select('*, schools!users_school_id_fkey(*)')
        .eq('id', session.user.id)
        .single();
      if (data) {
        user = data;
        _saveProfileCache(data);
      }
    } catch (err) {
      // Network fetch failed — fall through to cache
      console.warn('[AUTH] Network fetch failed, trying cache:', err.message);
    }
  }

  // Offline OR network fetch failed: use cache
  if (!user) {
    const cached = _loadProfileCache();
    if (cached && cached.id === session.user.id) user = cached;
  }

  // Only redirect if we have an active user
  if (!user || user.is_active === false) return;
  
  const portal = ROLE_PORTALS[user.role];
  if (portal) window.location.href = portal + 'index.html';
}

// ── Role-based redirect after login ───────────────────────────
function redirectByRole(role) {
  const portal = ROLE_PORTALS[role];
  window.location.href = portal ? portal + 'index.html' : '/login.html';
}

// ── Logout ─────────────────────────────────────────────────────
async function logout() {
  // Start cache cleanup before dropping profile/session context, but never let
  // IndexedDB or a missing network delay the security-critical local logout.
  try {
    if (typeof clearPortalCacheOnLogout === 'function') {
      Promise.resolve(clearPortalCacheOnLogout()).catch(e => console.warn('Offline cache cleanup will retry later:', e));
    }
  } catch (e) {
    console.warn('Could not clear the offline portal cache:', e);
  }
  try {
    if (typeof db !== 'undefined' && db?.auth?.signOut) {
      await Promise.race([
        db.auth.signOut({ scope: 'local' }),
        new Promise(resolve => setTimeout(resolve, 250))
      ]);
    }
  } catch (e) {
    console.warn('Remote sign-out could not complete; clearing this browser session:', e);
  }

  // Always clear local auth state and navigate, even if Supabase is unreachable.
  try {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (
        key.includes('supabase') || key.includes('auth-token') ||
        key.includes('et_user') || key.includes('et_student') ||
        key === 'user' || key === 'et_pending_logout'
      )) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach(key => localStorage.removeItem(key));
    sessionStorage.clear();
  } catch (e) {
    console.warn('Error clearing auth storage:', e);
  } finally {
    _clearProfileCache();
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

// ── Student Portal Auth (PIN-based, no Supabase auth) ──────────
function getStudentSession() {
  try {
    const s = sessionStorage.getItem('et_student_session');
    return s ? JSON.parse(s) : null;
  } catch { return null; }
}

function requireStudentAuth() {
  const s = getStudentSession();
  if (!s) { window.location.href = _studentLoginPath(); return null; }
  if (Date.now() - new Date(s.logged_in_at).getTime() > 8 * 60 * 60 * 1000) {
    sessionStorage.removeItem('et_student_session');
    window.location.href = _studentLoginPath();
    return null;
  }
  return s;
}

function studentLogout() {
  sessionStorage.removeItem('et_student_session');
  const loginPath = _studentLoginPath();
  if (!navigator.onLine) {
    _showOfflineLogoutNotice(loginPath);
    return;
  }
  window.location.replace(new URL(loginPath, window.location.origin).href);
}

function _studentLoginPath() {
  try {
    const saved = localStorage.getItem('et_school_student_login_return_url');
    if (saved && /^\/[a-z0-9]+(?:-[a-z0-9]+)*\/student-login$/.test(saved)) return saved;
  } catch {}
  return '/portals/student/login.html';
}

// ── Private Helpers ────────────────────────────────────────────
function _redirectToLogin() {
  window.location.href = '/login.html';
}

function _getRolesForCurrentPath() {
  const path = window.location.pathname;
  for (const [folder, roles] of Object.entries(PORTAL_ALLOWED_ROLES)) {
    if (path.startsWith(folder)) return roles;
  }
  return [];
}

// ── Offline banner (non-blocking — keeps user on current page) ─
function _showOfflineBanner() {
  if (document.getElementById('_et_offline_banner')) return;
  const bar = document.createElement('div');
  bar.id = '_et_offline_banner';
  bar.style.cssText =
    'position:fixed;top:0;left:0;right:0;z-index:99999;' +
    'background:#b45309;color:#fff;font-size:13px;font-family:system-ui;' +
    'padding:10px 16px;text-align:center;';
  bar.textContent = '📶 You are offline. Some data may be unavailable until you reconnect.';
  document.body.prepend(bar);

  // Auto-dismiss when connectivity returns and refresh user data
  window.addEventListener('online', async () => {
    bar.remove();
    // Silently refresh profile cache in background
    try {
      const session = await db.auth.getSession().then(r => r.data.session);
      if (session) {
        const { data } = await db.from('users')
          .select('*, schools!users_school_id_fkey(*)')
          .eq('id', session.user.id)
          .single();
        if (data) _saveProfileCache(data);
      }
    } catch {}
  }, { once: true });
}
