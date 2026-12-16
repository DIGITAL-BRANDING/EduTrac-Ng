/* EduTrac offline-first local store.
 * Stores are scoped to the authenticated user and school. The first supported
 * workflow is attendance; add other business actions only with explicit rules.
 */
(function (global) {
  'use strict';

  const DB_NAME = 'edutrac-offline-first';
  const DB_VERSION = 1;
  const ALLOWED_OUTBOX_TABLES = new Set(['attendance']);
  let opening;

  function openDb() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('snapshots')) {
          const snapshots = db.createObjectStore('snapshots', { keyPath: 'key' });
          snapshots.createIndex('scope', 'scope', { unique: false });
        }
        if (!db.objectStoreNames.contains('outbox')) {
          const outbox = db.createObjectStore('outbox', { keyPath: 'id' });
          outbox.createIndex('scope', 'scope', { unique: false });
          outbox.createIndex('status', 'status', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Offline storage is unavailable.'));
      request.onblocked = () => reject(new Error('Offline storage is busy in another tab.'));
    }).catch(error => {
      opening = null;
      throw error;
    });
    return opening;
  }

  function makeScope(user) {
    if (!user?.id || !user?.school_id) throw new Error('A signed-in school user is required for offline storage.');
    return `${user.school_id}:${user.id}`;
  }

  function transactionDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Could not save offline data.'));
      tx.onabort = () => reject(tx.error || new Error('Offline save was cancelled.'));
    });
  }

  async function saveSnapshot(scope, name, value) {
    const db = await openDb();
    const tx = db.transaction('snapshots', 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore('snapshots').put({ key: `${scope}:${name}`, scope, name, value, saved_at: new Date().toISOString() });
    await done;
  }

  async function readSnapshot(scope, name) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction('snapshots', 'readonly').objectStore('snapshots').get(`${scope}:${name}`);
      request.onsuccess = () => resolve(request.result?.value ?? null);
      request.onerror = () => reject(request.error || new Error('Could not read offline data.'));
    });
  }

  function sameConflict(a, b, fields) {
    return fields.every(field => String(a?.[field] ?? '') === String(b?.[field] ?? ''));
  }

  async function enqueueUpsert(user, table, rows, conflictFields) {
    if (!ALLOWED_OUTBOX_TABLES.has(table)) throw new Error(`Offline writes are not enabled for ${table}.`);
    if (!Array.isArray(rows) || !rows.length || rows.some(row => !row || row.school_id !== user.school_id)) {
      throw new Error('Offline records must belong to the signed-in school.');
    }
    if (!Array.isArray(conflictFields) || !conflictFields.length) throw new Error('A server conflict key is required.');
    if (rows.some(row => conflictFields.some(field => row[field] === undefined || row[field] === null || row[field] === ''))) {
      throw new Error('Each offline record must include its full server conflict key.');
    }
    const scope = makeScope(user);
    const db = await openDb();
    const tx = db.transaction('outbox', 'readwrite');
    const done = transactionDone(tx);
    const store = tx.objectStore('outbox');
    const batchKey = table === 'attendance'
      ? `${rows[0].term_id || 'no-term'}:${rows[0].date}`
      : conflictFields.map(field => rows[0]?.[field] ?? '').join('|');
    const id = `${scope}:${table}:${batchKey}`;
    await new Promise((resolve, reject) => {
      const request = store.get(id);
      request.onsuccess = () => {
        try {
          const previous = request.result;
          let merged = Array.isArray(previous?.payload) ? previous.payload.slice() : [];
          for (const row of rows) {
            const index = merged.findIndex(item => sameConflict(item, row, conflictFields));
            if (index < 0) merged.push(row);
            else merged[index] = { ...merged[index], ...row };
          }
          store.put({
            id, scope, owner_id: user.id, school_id: user.school_id, table,
            operation: 'UPSERT', conflict_fields: conflictFields, payload: merged,
            status: 'pending', attempts: previous?.attempts || 0,
            created_at: previous?.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString(), last_error: null,
          });
          resolve();
        } catch (error) { reject(error); }
      };
      request.onerror = () => reject(request.error);
    });
    await done;
    return { id, scope };
  }

  async function listOutbox(scope) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction('outbox', 'readonly').objectStore('outbox').index('scope').getAll(scope);
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error('Could not read pending offline changes.'));
    });
  }

  async function clearSnapshots() {
    const db = await openDb();
    const tx = db.transaction('snapshots', 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore('snapshots').clear();
    await done;
  }

  async function updateOutbox(item) {
    const db = await openDb();
    const tx = db.transaction('outbox', 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore('outbox').put(item);
    await done;
  }

  async function flush(user, supabase) {
    const scope = makeScope(user);
    if (!navigator.onLine || !supabase?.auth || !supabase?.from) return { synced: 0, pending: (await listOutbox(scope)).filter(item => item.status === 'pending').length };
    let session;
    try {
      const result = await supabase.auth.getSession();
      session = result?.data?.session;
    } catch {
      return { synced: 0, pending: (await listOutbox(scope)).filter(item => item.status === 'pending').length };
    }
    if (!session?.user?.id || session.user.id !== user.id) return { synced: 0, pending: 0, blocked: true };
    const items = (await listOutbox(scope)).filter(item => item.status === 'pending');
    let synced = 0;
    for (const item of items) {
      try {
        if (item.owner_id !== user.id || item.school_id !== user.school_id || !ALLOWED_OUTBOX_TABLES.has(item.table)) {
          item.status = 'blocked';
          item.last_error = 'User or school scope changed.';
          await updateOutbox(item);
          continue;
        }
        const { error } = await supabase.from(item.table).upsert(item.payload, { onConflict: item.conflict_fields.join(',') });
        if (error) throw error;
        item.status = 'synced';
        item.last_error = null;
        item.synced_at = new Date().toISOString();
        await updateOutbox(item);
        synced++;
      } catch (error) {
        item.attempts = (item.attempts || 0) + 1;
        item.last_error = String(error?.message || 'Sync failed').slice(0, 500);
        item.updated_at = new Date().toISOString();
        await updateOutbox(item);
      }
    }
    const remaining = (await listOutbox(scope)).filter(item => item.status === 'pending').length;
    return { synced, pending: remaining };
  }

  global.EduOfflineStore = { makeScope, saveSnapshot, readSnapshot, enqueueUpsert, listOutbox, clearSnapshots, flush };
})(window);
