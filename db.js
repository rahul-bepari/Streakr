/**
 * db.js — IndexedDB persistence layer for Streakr
 * ─────────────────────────────────────────────────────────────
 * WHY INDEXEDDB INSTEAD OF LOCALSTORAGE
 * localStorage is synchronous, string-only, and caps out around 5MB —
 * fine for a flag or two, but Streakr's data is relational: a habit
 * has many completion logs, logs roll up into streaks, streaks unlock
 * achievements. IndexedDB gives us real object stores, indexes for
 * fast lookups (e.g. "all logs for habit X, sorted by date"), and an
 * async, non-blocking API so the UI thread never stalls, even if a
 * user has years of daily logs.
 *
 * SCHEMA (object stores)
 *  - habits       { id, name, icon, color, createdAt, order, archived,
 *                   currentStreak, longestStreak, freezesAvailable,
 *                   freezesUsedTotal, lastCompletedDate }
 *  - logs         { id (auto), habitId, date ('YYYY-MM-DD'), completedAt,
 *                   xpEarned, usedFreeze }
 *      indexes: by habitId, by date, by [habitId+date] (compound, unique-ish)
 *  - achievements { id, unlockedAt }             (id = achievement key)
 *  - meta         { key, value }                 (xp, level, theme, lastVisit…)
 *
 * All dates are stored as local-timezone 'YYYY-MM-DD' strings (see
 * localDateKey() in script.js) rather than UTC timestamps. Streaks are
 * a human, calendar concept — "did I do this *today*" has to mean the
 * user's today, not UTC's today, or people west of Greenwich lose a
 * day every night around 8–11pm. Storing the pre-computed key also
 * makes IndexedDB range queries on the date index trivial.
 */

const DB_NAME = 'streakr-db';
const DB_VERSION = 1;

/** @type {Promise<IDBDatabase>} cached connection promise (singleton) */
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = req.result;

      if (!db.objectStoreNames.contains('habits')) {
        const habits = db.createObjectStore('habits', { keyPath: 'id' });
        habits.createIndex('order', 'order', { unique: false });
      }

      if (!db.objectStoreNames.contains('logs')) {
        const logs = db.createObjectStore('logs', { keyPath: 'id', autoIncrement: true });
        logs.createIndex('habitId', 'habitId', { unique: false });
        logs.createIndex('date', 'date', { unique: false });
        logs.createIndex('habitId_date', ['habitId', 'date'], { unique: true });
      }

      if (!db.objectStoreNames.contains('achievements')) {
        db.createObjectStore('achievements', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

/** Generic promise wrapper around an IDBRequest */
function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(storeName, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const store = transaction.objectStore(storeName);
    let result;
    Promise.resolve(fn(store))
      .then((r) => { result = r; })
      .catch(reject);
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export const DB = {
  // ── Habits ────────────────────────────────────────────────
  async getHabits() {
    return tx('habits', 'readonly', (store) => reqToPromise(store.getAll()));
  },
  async putHabit(habit) {
    return tx('habits', 'readwrite', (store) => reqToPromise(store.put(habit)));
  },
  async deleteHabit(id) {
    // Cascade-delete logs for this habit — IndexedDB has no FK cascade,
    // so we do it manually inside one readwrite transaction per store.
    await tx('habits', 'readwrite', (store) => reqToPromise(store.delete(id)));
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const t = db.transaction('logs', 'readwrite');
      const idx = t.objectStore('logs').index('habitId');
      const range = IDBKeyRange.only(id);
      idx.openCursor(range).onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) { cursor.delete(); cursor.continue(); }
      };
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
    });
  },

  // ── Logs ──────────────────────────────────────────────────
  async getLogsForHabit(habitId) {
    return tx('logs', 'readonly', (store) =>
      reqToPromise(store.index('habitId').getAll(IDBKeyRange.only(habitId)))
    );
  },
  async getAllLogs() {
    return tx('logs', 'readonly', (store) => reqToPromise(store.getAll()));
  },
  async getLog(habitId, date) {
    return tx('logs', 'readonly', (store) =>
      reqToPromise(store.index('habitId_date').get([habitId, date]))
    );
  },
  async putLog(log) {
    return tx('logs', 'readwrite', (store) => reqToPromise(store.put(log)));
  },
  async deleteLog(id) {
    return tx('logs', 'readwrite', (store) => reqToPromise(store.delete(id)));
  },

  // ── Achievements ──────────────────────────────────────────
  async getAchievements() {
    return tx('achievements', 'readonly', (store) => reqToPromise(store.getAll()));
  },
  async unlockAchievement(id) {
    return tx('achievements', 'readwrite', (store) =>
      reqToPromise(store.put({ id, unlockedAt: new Date().toISOString() }))
    );
  },

  // ── Meta (key/value: xp, level, theme, etc.) ────────────────
  async getMeta(key, fallback = null) {
    const row = await tx('meta', 'readonly', (store) => reqToPromise(store.get(key)));
    return row ? row.value : fallback;
  },
  async setMeta(key, value) {
    return tx('meta', 'readwrite', (store) => reqToPromise(store.put({ key, value })));
  },

  /** Wipe every store — used by the "reset demo data" affordance. */
  async clearAll() {
    const db = await openDB();
    const names = ['habits', 'logs', 'achievements', 'meta'];
    return new Promise((resolve, reject) => {
      const t = db.transaction(names, 'readwrite');
      names.forEach((n) => t.objectStore(n).clear());
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
    });
  },
};