/*
 * Local storage with four safety rules:
 * 1. A stored database that cannot be read is NEVER replaced. The app opens in
 *    recovery mode with saving switched off until the owner restores or imports.
 * 2. Every save keeps the previous version in a rolling history.
 * 3. A failed write is reported, never swallowed.
 * 4. A window that is behind (the app is also open in another tab) is never
 *    allowed to overwrite newer data; it has to reload first.
 */
(function (root) {
  'use strict';
  const Core = root.Core || (typeof require === 'function' ? require('./core.js') : null);
  const KEYS = { db: 'stock-claude:db', history: 'stock-claude:history', rescue: 'stock-claude:rescue', finnhub: 'stock-claude:finnhub-key', version: 'stock-claude:app-version' };
  const HISTORY_LIMIT = 15;
  const CONFLICT = 'CONFLICT';

  function createStore(storage) {
    let mode = 'normal';           // 'normal' | 'recovery'
    let recoveryReason = '';
    let known;                     // the exact text this window last read or wrote

    function load() {
      let raw;
      mode = 'normal'; recoveryReason = '';
      try { raw = storage.getItem(KEYS.db); known = raw; } catch (e) { mode = 'recovery'; recoveryReason = '無法讀取瀏覽器儲存空間：' + e.message; return { db: Core.emptyDb(), warnings: [], mode, recoveryReason }; }
      if (!raw) return { db: Core.emptyDb(), warnings: [], mode, fresh: true };
      try {
        const { db, warnings } = Core.normalizeDb(JSON.parse(raw));
        return { db, warnings, mode };
      } catch (e) {
        mode = 'recovery';
        recoveryReason = (e instanceof SyntaxError ? '資料格式損毀' : e.message);
        // Keep an untouched copy under a separate key so nothing can overwrite it.
        try { storage.setItem(KEYS.rescue, raw); } catch (_) { /* best effort */ }
        return { db: Core.emptyDb(), warnings: [], mode, recoveryReason };
      }
    }

    // True when another window saved after this one last read or wrote.
    function changedElsewhere() {
      if (known === undefined) return false;
      try { return storage.getItem(KEYS.db) !== known; } catch (_) { return false; }
    }

    // quiet: bookkeeping writes (e.g. the daily net-asset point) that should not
    // push a history version or count as an edit for the backup reminder.
    // force: the owner explicitly replaces everything (import, restore).
    function save(db, reason = '', { quiet = false, force = false } = {}) {
      if (mode === 'recovery') throw Error('目前是資料救援模式，為避免覆蓋原始資料，暫停儲存。請先還原或匯入備份。');
      if (!force && changedElsewhere()) {
        const e = Error('資料剛在另一個視窗改過，已經載入最新內容，請再操作一次');
        e.code = CONFLICT;
        throw e;
      }
      const next = quiet ? db : { ...db, meta: { ...db.meta, updatedAt: Core.nowIso() } };
      const text = JSON.stringify(next);
      const previous = storage.getItem(KEYS.db);
      try {
        if (!quiet && previous && previous !== text) pushHistory(previous, reason);
        writeDb(text);
        known = text;
      } catch (e) {
        throw Error('儲存失敗（' + (e.name === 'QuotaExceededError' ? '手機儲存空間不足' : e.message) + '），這次的變更沒有存下來，請先匯出備份');
      }
      return next;
    }

    // The current data matters more than old versions: when space runs out, give up
    // the oldest versions first and only then report a failure.
    function writeDb(text) {
      for (;;) {
        try { storage.setItem(KEYS.db, text); return; }
        catch (e) {
          const list = readHistory();
          if (e.name !== 'QuotaExceededError' || !list.length) throw e;
          list.pop();
          if (list.length) storage.setItem(KEYS.history, JSON.stringify(list)); else storage.removeItem(KEYS.history);
        }
      }
    }

    function pushHistory(previousText, reason) {
      let list = readHistory();
      list.unshift({ at: Core.nowIso(), reason: reason || '修改', data: previousText });
      list = list.slice(0, HISTORY_LIMIT);
      // If storage is tight, drop the oldest versions before giving up.
      while (list.length) {
        try { storage.setItem(KEYS.history, JSON.stringify(list)); return; }
        catch (e) { list.pop(); }
      }
    }

    function readHistory() {
      try { const list = JSON.parse(storage.getItem(KEYS.history) || '[]'); return Array.isArray(list) ? list : []; }
      catch (_) { return []; }
    }

    // Restoring is itself saved, so the current state stays in history and can be undone.
    function restore(index) {
      const item = readHistory()[index];
      if (!item) throw Error('找不到這個版本');
      const { db } = Core.normalizeDb(JSON.parse(item.data));
      mode = 'normal';
      return save(db, '還原 ' + item.at.slice(0, 16).replace('T', ' ') + ' 的版本', { force: true });
    }

    // First launch of a new app version: keep the data exactly as the previous
    // version left it, so there is always a way back.
    function markVersion(version) {
      if (mode !== 'normal') return false;
      try {
        if (storage.getItem(KEYS.version) === version) return false;
        const raw = storage.getItem(KEYS.db);
        if (raw) pushHistory(raw, `更新到 ${version} 之前`);
        storage.setItem(KEYS.version, version);
        return Boolean(raw);
      } catch (_) { return false; }
    }

    function replace(db, reason) { mode = 'normal'; return save(db, reason, { force: true }); }
    const rescueText = () => storage.getItem(KEYS.rescue) || storage.getItem(KEYS.db) || '';
    const getKey = () => storage.getItem(KEYS.finnhub) || '';
    const setKey = k => (k ? storage.setItem(KEYS.finnhub, k) : storage.removeItem(KEYS.finnhub));
    function wipe() { for (const k of Object.values(KEYS)) storage.removeItem(k); mode = 'normal'; known = null; }

    return { load, save, restore, replace, changedElsewhere, markVersion, readHistory, rescueText, getKey, setKey, wipe, get mode() { return mode; }, get recoveryReason() { return recoveryReason; } };
  }

  const api = { createStore, KEYS, HISTORY_LIMIT, CONFLICT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Storage = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
