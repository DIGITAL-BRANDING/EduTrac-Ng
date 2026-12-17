/*
 * Trusted-device local unlock.
 * This creates a local-only session; it never creates or restores a Supabase
 * session. Keep the allowed offline routes narrow in the auth guards.
 */
(function (global) {
  'use strict';

  const CREDENTIAL_KEY = 'et_offline_auth_v1';
  const SESSION_KEY = 'et_offline_local_session';
  const MAX_AGE_MS = 72 * 60 * 60 * 1000;
  const PBKDF2_ITERATIONS = 310000;
  const MIN_PASSPHRASE_LENGTH = 10;

  function toBase64(bytes) {
    let binary = '';
    new Uint8Array(bytes).forEach(byte => { binary += String.fromCharCode(byte); });
    return btoa(binary);
  }

  function fromBase64(value) {
    return Uint8Array.from(atob(value), char => char.charCodeAt(0));
  }

  async function deriveKeys(passphrase, salt) {
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' }, material, 512));
    const encryptionKey = await crypto.subtle.importKey('raw', bits.slice(0, 32), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    const verifier = await crypto.subtle.digest('SHA-256', bits.slice(32));
    bits.fill(0);
    return { encryptionKey, verifier: toBase64(verifier) };
  }

  function readCredential() {
    try { return JSON.parse(localStorage.getItem(CREDENTIAL_KEY) || 'null'); }
    catch { return null; }
  }

  function credentialIsAvailable() {
    const credential = readCredential();
    const now = Date.now();
    return Boolean(credential?.expires_at && Date.parse(credential.expires_at) > now && Date.parse(credential.created_at) <= now + 5 * 60 * 1000);
  }

  function getCredentialInfo() {
    const credential = readCredential();
    if (!credentialIsAvailable()) return null;
    return { email: credential.email, user_id: credential.user_id, school_id: credential.school_id, expires_at: credential.expires_at };
  }

  async function enroll(user, passphrase, confirmation) {
    if (!global.isSecureContext || !crypto?.subtle) throw new Error('Offline access requires HTTPS or localhost and a supported browser.');
    if (!user?.id || !user?.school_id || user.is_active === false || !['admin', 'teacher'].includes(user.role)) throw new Error('Offline timetable access is available only to active school administrators and teachers.');
    if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH) throw new Error(`Use an offline passphrase with at least ${MIN_PASSPHRASE_LENGTH} characters.`);
    if (passphrase !== confirmation) throw new Error('The offline passphrases do not match.');

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const { encryptionKey, verifier } = await deriveKeys(passphrase, salt);
    const profile = {
      id: user.id,
      school_id: user.school_id,
      role: user.role,
      roles: Array.isArray(user.roles) ? user.roles : [user.role],
      full_name: user.full_name || '',
      email: String(user.email || '').trim().toLowerCase(),
      is_active: user.is_active !== false,
      schools: user.schools ? { name: user.schools.name || '', logo_url: user.schools.logo_url || '' } : null,
    };
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, encryptionKey, new TextEncoder().encode(JSON.stringify(profile)));
    const createdAt = Date.now();
    localStorage.setItem(CREDENTIAL_KEY, JSON.stringify({
      version: 1,
      email: profile.email,
      user_id: profile.id,
      school_id: profile.school_id,
      salt: toBase64(salt),
      iv: toBase64(iv),
      verifier,
      encrypted_profile: toBase64(encrypted),
      created_at: new Date(createdAt).toISOString(),
      expires_at: new Date(createdAt + MAX_AGE_MS).toISOString(),
    }));
    return true;
  }

  async function unlock(email, passphrase) {
    if (!global.isSecureContext || !crypto?.subtle) throw new Error('Offline access requires HTTPS or localhost and a supported browser.');
    const credential = readCredential();
    if (!credentialIsAvailable()) {
      localStorage.removeItem(CREDENTIAL_KEY);
      throw new Error('Offline access has expired. Connect to the internet and sign in again.');
    }
    if (credential.version !== 1 || String(email || '').trim().toLowerCase() !== credential.email) throw new Error('Email or offline passphrase is incorrect.');

    let keys;
    try {
      keys = await deriveKeys(passphrase, fromBase64(credential.salt));
      if (keys.verifier !== credential.verifier) throw new Error('Invalid offline credential.');
      const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(credential.iv) }, keys.encryptionKey, fromBase64(credential.encrypted_profile));
      const user = JSON.parse(new TextDecoder().decode(bytes));
      if (user.id !== credential.user_id || user.school_id !== credential.school_id || user.email !== credential.email || user.is_active === false) {
        throw new Error('Offline account data could not be verified.');
      }
      if (!['admin', 'teacher'].includes(user.role)) throw new Error('Offline timetable access is not enabled for this role.');
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ user, offline_local: true, expires_at: credential.expires_at }));
      return user;
    } catch {
      throw new Error('Email or offline passphrase is incorrect.');
    }
  }

  function getSession() {
    try {
      const session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
      if (!session?.offline_local || Date.parse(session.expires_at) <= Date.now() || !credentialIsAvailable()) {
        sessionStorage.removeItem(SESSION_KEY);
        return null;
      }
      return session;
    } catch {
      sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
  }

  function revoke() {
    localStorage.removeItem(CREDENTIAL_KEY);
    sessionStorage.removeItem(SESSION_KEY);
  }

  global.EduOfflineAuth = {
    credentialIsAvailable,
    getCredentialInfo,
    enroll,
    unlock,
    getSession,
    revoke,
    get minPassphraseLength() { return MIN_PASSPHRASE_LENGTH; },
    get maxAgeMs() { return MAX_AGE_MS; },
  };
})(window);
