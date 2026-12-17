/* EduTrac offline-first local store.
 * Stores are scoped to the authenticated user and school. Each writable
 * workflow has an explicit validation and sync rule.
 */
(function (global) {
  'use strict';

  const DB_NAME = 'edutrac-offline-first';
  const DB_VERSION = 2;
  const ALLOWED_OUTBOX_TABLES = new Set(['attendance']);
  const ALLOWED_SYNC_TABLES = new Set(['attendance', 'timetables']);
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
        if (!db.objectStoreNames.contains('deviceKeys')) {
          db.createObjectStore('deviceKeys', { keyPath: 'scope' });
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

  function bytesToBase64(bytes) {
    let binary = '';
    new Uint8Array(bytes).forEach(byte => { binary += String.fromCharCode(byte); });
    return btoa(binary);
  }

  function base64ToBytes(value) {
    return Uint8Array.from(atob(value), char => char.charCodeAt(0));
  }

  async function getDeviceKey(scope) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction('deviceKeys', 'readonly').objectStore('deviceKeys').get(scope);
      request.onsuccess = () => resolve(request.result?.key || null);
      request.onerror = () => reject(request.error || new Error('Could not access this device encryption key.'));
    });
  }

  async function ensureDeviceKey(scope) {
    const existing = await getDeviceKey(scope);
    if (existing) return existing;
    const generated = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const db = await openDb();
    const tx = db.transaction('deviceKeys', 'readwrite');
    const done = transactionDone(tx);
    const store = tx.objectStore('deviceKeys');
    const currentRequest = store.get(scope);
    let selectedKey = generated;
    await new Promise((resolve, reject) => {
      currentRequest.onsuccess = () => {
        if (currentRequest.result?.key) selectedKey = currentRequest.result.key;
        else store.put({ scope, key: generated, created_at: new Date().toISOString() });
        resolve(generated);
      };
      currentRequest.onerror = () => reject(currentRequest.error || new Error('Could not initialize local encryption.'));
    });
    await done;
    return selectedKey;
  }

  async function encryptScopedValue(scope, value) {
    const key = await ensureDeviceKey(scope);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(JSON.stringify(value));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
    return { algorithm: 'AES-GCM', iv: bytesToBase64(iv), ciphertext: bytesToBase64(ciphertext) };
  }

  async function decryptScopedValue(scope, encrypted) {
    const key = await getDeviceKey(scope);
    if (!key) throw new Error('This offline record is encrypted. Unlock the trusted device with its offline passphrase.');
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(encrypted.iv) }, key, base64ToBytes(encrypted.ciphertext));
    return JSON.parse(new TextDecoder().decode(plaintext));
  }

  async function decodeSnapshot(record) {
    return record.encrypted_value ? decryptScopedValue(record.scope, record.encrypted_value) : (record.value ?? null);
  }

  async function saveSnapshot(scope, name, value) {
    const encrypted = await encryptScopedValue(scope, value);
    const db = await openDb();
    const tx = db.transaction('snapshots', 'readwrite');
    const done = transactionDone(tx);
    const snapshot = { key: `${scope}:${name}`, scope, name, saved_at: new Date().toISOString() };
    if (encrypted) snapshot.encrypted_value = encrypted;
    else snapshot.value = value;
    tx.objectStore('snapshots').put(snapshot);
    await done;
  }

  async function readSnapshot(scope, name) {
    const db = await openDb();
    const record = await new Promise((resolve, reject) => {
      const request = db.transaction('snapshots', 'readonly').objectStore('snapshots').get(`${scope}:${name}`);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('Could not read offline data.'));
    });
    if (!record) return null;
    const value = await decodeSnapshot(record);
    if (!record.encrypted_value) await protectLegacySnapshot(record, value);
    return value;
  }

  async function readSnapshotInfo(scope, name) {
    const db = await openDb();
    const record = await new Promise((resolve, reject) => {
      const request = db.transaction('snapshots', 'readonly').objectStore('snapshots').get(`${scope}:${name}`);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('Could not read offline data.'));
    });
    if (!record) return null;
    const value = await decodeSnapshot(record);
    if (!record.encrypted_value) await protectLegacySnapshot(record, value);
    return { ...record, value };
  }

  async function protectLegacySnapshot(record, value) {
    const encrypted = await encryptScopedValue(record.scope, value);
    const db = await openDb();
    const tx = db.transaction('snapshots', 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore('snapshots').put({ key: record.key, scope: record.scope, name: record.name, saved_at: record.saved_at, encrypted_value: encrypted });
    await done;
  }

  async function migrateLegacyPendingQueues() {
    const keys = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key && (key.startsWith('et_offline_scores_v3_') || key.startsWith('et_offline_att_v3_'))) keys.push(key);
    }
    let migrated = 0;
    for (const key of keys) {
      try {
        const record = JSON.parse(localStorage.getItem(key) || 'null');
        const user = { id: record?.user_id, school_id: record?.school_id };
        if (!user.id || !user.school_id) continue;
        const scope = makeScope(user);
        if (key.startsWith('et_offline_scores_v3_') && record.pending_sync && typeof record.pending_sync === 'object') {
          await saveSnapshot(scope, 'score-pending-sync', record.pending_sync);
        } else if (key.startsWith('et_offline_att_v3_') && record.pending && typeof record.pending === 'object') {
          await saveSnapshot(scope, 'biometric-attendance-pending', record.pending);
        } else {
          continue;
        }
        localStorage.removeItem(key);
        migrated++;
      } catch (error) {
        console.warn('[Offline] Could not migrate a legacy pending queue:', error?.message);
      }
    }
    return migrated;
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
    const batchKey = table === 'attendance'
      ? `${rows[0].term_id || 'no-term'}:${rows[0].date}`
      : conflictFields.map(field => rows[0]?.[field] ?? '').join('|');
    const id = `${scope}:${table}:${batchKey}`;
    const previous = (await listOutbox(scope)).find(item => item.id === id);
    let merged = Array.isArray(previous?.payload) ? previous.payload.slice() : [];
    for (const row of rows) {
      const index = merged.findIndex(item => sameConflict(item, row, conflictFields));
      if (index < 0) merged.push(row);
      else merged[index] = { ...merged[index], ...row };
    }
    await updateOutbox({
      id, scope, owner_id: user.id, school_id: user.school_id, table,
      operation: 'UPSERT', conflict_fields: conflictFields, payload: merged,
      status: 'pending', attempts: previous?.attempts || 0,
      created_at: previous?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(), last_error: null,
    });
    return { id, scope };
  }

  async function listOutbox(scope) {
    const db = await openDb();
    const records = await new Promise((resolve, reject) => {
      const request = db.transaction('outbox', 'readonly').objectStore('outbox').index('scope').getAll(scope);
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error('Could not read pending offline changes.'));
    });
    const decoded = [];
    for (const record of records) {
      const item = record.encrypted_change
        ? { ...record, ...(await decryptScopedValue(scope, record.encrypted_change)) }
        : record;
      decoded.push(item);
      // Migrate older plaintext outbox entries in place once this device key
      // is available; keep the original id, actor, status and timestamps.
      if (!record.encrypted_change) await updateOutbox(item);
    }
    return decoded;
  }

  async function removeOutbox(id) {
    const db = await openDb();
    const tx = db.transaction('outbox', 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore('outbox').delete(id);
    await done;
  }

  async function discardOutboxItem(user, id) {
    const scope = makeScope(user);
    const items = await listOutbox(scope);
    const item = items.find(candidate => candidate.id === id && candidate.owner_id === user.id && candidate.school_id === user.school_id);
    if (!item) throw new Error('The local change could not be found for this account.');
    await removeOutbox(id);
    return true;
  }

  async function enqueueTimetableMutation(user, operation, row, baseline = null) {
    if (user?.role !== 'admin') throw new Error('Only a school administrator can edit the timetable.');
    if (!['UPSERT', 'DELETE'].includes(operation) || !row?.id || row.school_id !== user.school_id || !row.class_id) {
      throw new Error('The timetable change is missing its school, class or record identity.');
    }
    if (operation === 'UPSERT' && (![1, 2, 3, 4, 5].includes(Number(row.day_of_week)) || !Number.isInteger(Number(row.period_index)) || Number(row.period_index) < 0 || Number(row.period_index) > 9 || !row.subject_id)) {
      throw new Error('Choose a valid weekday, period and subject before saving.');
    }
    if (baseline && (baseline.id !== row.id || baseline.school_id !== user.school_id || baseline.class_id !== row.class_id)) {
      throw new Error('The original timetable record does not match this school and class.');
    }

    const scope = makeScope(user);
    const id = `${scope}:timetables:${row.id}`;
    const previous = (await listOutbox(scope)).find(item => item.id === id);
    // Creating and then removing a slot while offline cancels the local draft.
    if (operation === 'DELETE' && !baseline && previous?.operation === 'UPSERT' && !previous.baseline) {
      await removeOutbox(id);
      return { id, scope, cancelled: true };
    }
    await updateOutbox({
      id, scope, owner_id: user.id, school_id: user.school_id,
      table: 'timetables', operation, payload: row,
      baseline: previous ? previous.baseline : baseline,
      status: 'pending', attempts: previous?.attempts || 0,
      created_at: previous?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(), last_error: null,
    });
    return { id, scope };
  }

  async function clearSnapshots(options = {}) {
    const db = await openDb();
    const tx = db.transaction('snapshots', 'readwrite');
    const done = transactionDone(tx);
    const store = tx.objectStore('snapshots');
    if (!options.preserveScope && !options.preservePending) {
      store.clear();
    } else {
      const request = store.getAll();
      request.onsuccess = () => {
        for (const snapshot of request.result || []) {
          const pendingChanges = snapshot.name === 'score-pending-sync' || snapshot.name === 'biometric-attendance-pending';
          const timetableData = snapshot.name === 'admin-timetable-meta' || snapshot.name.startsWith('admin-timetable-slots-') || snapshot.name === 'staff-timetable-term' || snapshot.name.startsWith('staff-timetable-');
          const keepPending = options.preservePending && pendingChanges;
          const keepTimetable = options.preserveScope && snapshot.scope === options.preserveScope && timetableData;
          if (!keepPending && !keepTimetable) {
            store.delete(snapshot.key);
          }
        }
      };
    }
    await done;
  }

  async function updateOutbox(item) {
    const stored = { ...item };
    if (stored.table === 'attendance' || stored.table === 'timetables') {
      stored.encrypted_change = await encryptScopedValue(stored.scope, { payload: stored.payload, baseline: stored.baseline ?? null });
      delete stored.payload;
      delete stored.baseline;
    }
    const db = await openDb();
    const tx = db.transaction('outbox', 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore('outbox').put(stored);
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
    let conflicts = 0;
    for (const item of items) {
      try {
        if (item.owner_id !== user.id || item.school_id !== user.school_id || !ALLOWED_SYNC_TABLES.has(item.table)) {
          item.status = 'blocked';
          item.last_error = 'User or school scope changed.';
          await updateOutbox(item);
          continue;
        }
        if (item.table === 'timetables') {
          if (!['UPSERT', 'DELETE'].includes(item.operation)) {
            item.status = 'blocked';
            item.last_error = 'Unsupported timetable change type.';
            await updateOutbox(item);
            continue;
          }
          const result = await syncTimetableItem(item, user, supabase);
          if (result === 'conflict') {
            conflicts++;
            continue;
          }
          synced++;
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
    const conflictCount = (await listOutbox(scope)).filter(item => item.status === 'conflict').length;
    return { synced, pending: remaining, conflicts: conflictCount || conflicts };
  }

  function sameTimetableValues(left, right) {
    const fields = ['id', 'school_id', 'class_id', 'day_of_week', 'period_index', 'subject_id', 'teacher_id'];
    return fields.every(field => String(left?.[field] ?? '') === String(right?.[field] ?? ''));
  }

  async function syncTimetableItem(item, user, supabase) {
    const row = item.payload;
    const select = 'id,school_id,class_id,day_of_week,period_index,subject_id,teacher_id';
    const { data: current, error: readError } = await supabase.from('timetables').select(select)
      .eq('school_id', user.school_id).eq('id', row.id).maybeSingle();
    if (readError) throw readError;

    if (item.operation === 'DELETE') {
      if (!current) {
        item.status = 'synced';
        item.synced_at = new Date().toISOString();
        item.last_error = null;
        await updateOutbox(item);
        return 'synced';
      }
      if (!item.baseline || !sameTimetableValues(current, item.baseline)) return markTimetableConflict(item, 'This timetable slot changed on the server after the offline copy was saved.');
      const { error } = await supabase.from('timetables').delete().eq('school_id', user.school_id).eq('id', row.id);
      if (error) throw error;
    } else {
      if (current && sameTimetableValues(current, row)) {
        item.status = 'synced';
        item.synced_at = new Date().toISOString();
        item.last_error = null;
        await updateOutbox(item);
        return 'synced';
      }
      if (item.baseline && !current) return markTimetableConflict(item, 'This timetable slot was removed on the server.');
      if (current && !sameTimetableValues(current, item.baseline || row)) return markTimetableConflict(item, 'This timetable slot changed on the server after the offline copy was saved.');

      const { data: duplicate, error: duplicateError } = await supabase.from('timetables').select('id')
        .eq('school_id', user.school_id).eq('class_id', row.class_id)
        .eq('day_of_week', row.day_of_week).eq('period_index', row.period_index)
        .neq('id', row.id).limit(1).maybeSingle();
      if (duplicateError) throw duplicateError;
      if (duplicate) return markTimetableConflict(item, 'Another timetable slot now occupies this class, day and period.');

      const { error } = current
        ? await supabase.from('timetables').update(row).eq('school_id', user.school_id).eq('id', row.id)
        : await supabase.from('timetables').insert(row);
      if (error) throw error;
    }

    item.status = 'synced';
    item.synced_at = new Date().toISOString();
    item.last_error = null;
    await updateOutbox(item);
    return 'synced';
  }

  async function markTimetableConflict(item, message) {
    item.status = 'conflict';
    item.last_error = message;
    item.updated_at = new Date().toISOString();
    await updateOutbox(item);
    return 'conflict';
  }

  global.EduOfflineStore = { makeScope, saveSnapshot, readSnapshot, readSnapshotInfo, migrateLegacyPendingQueues, enqueueUpsert, enqueueTimetableMutation, listOutbox, discardOutboxItem, clearSnapshots, flush };
})(window);
