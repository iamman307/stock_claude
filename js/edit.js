/*
 * Edits — pure functions that turn one database into the next one.
 * No DOM, no storage, no network. Every function validates first and throws, so
 * a rejected edit never leaves a half-changed database behind.
 */
(function (root) {
  'use strict';
  const Core = root.Core || (typeof require === 'function' ? require('./core.js') : null);
  const { isNum, num, sum, clone, uid, time, normalizeTime, normalizeTrade, normalizeEvent, tradeBaseAmount, tradeTwd, computePositions } = Core;

  // `field` names the form input the message is about, so the form can point at it.
  const problem = (message, field = '') => Object.assign(Error(message), { field });
  const put = (list, item) => (list.some(x => x.id === item.id) ? list.map(x => (x.id === item.id ? item : x)) : [...list, item]);
  function existing(list, id, what) {
    if (!id) return null;
    const hit = list.find(x => x.id === id);
    if (!hit) throw problem(`找不到這筆${what}，可能已經刪除`);
    return hit;
  }

  /* ---------- market data ---------- */
  // Merge freshly fetched prices into the database as it is NOW. A fetch takes
  // seconds; anything the owner recorded in the meantime must survive it.
  function applyMarket(db, fresh) {
    const next = clone(db);
    if (fresh.fx) next.fx.USDTWD = { ...fresh.fx };
    for (const [ticker, q] of Object.entries(fresh.quotes || {})) next.quotes[ticker] = { ...q };
    return Core.updatePlanHighs(next);
  }

  /* ---------- trades ---------- */
  const TRADE_FIELD = { 日期: 'date', 代號: 'ticker', 買賣別: 'side', 數量: 'qty', 價格: 'price', 匯率: 'fx', 費用: 'fee' };
  // A change to any of these changes the money, so amounts derived from them are stale.
  const MONEY_FIELDS = ['side', 'currency', 'qty', 'price', 'fee', 'tax', 'fx'];

  // Compared by trade, not by wording, so a problem that already existed never
  // blocks the edit that is trying to fix it.
  function assertNoNewIssues(before, after, prefix = '') {
    const known = new Set(computePositions(before).issueIds);
    const now = computePositions(after);
    const fresh = now.issues.filter((_, i) => !known.has(now.issueIds[i]));
    if (fresh.length) throw problem(prefix + fresh.join('；'), 'qty');
  }

  // What the bank charged is a fact; a typo in the ledger does not change it. When a
  // trade that was settled by amount is corrected and its rate was left alone, keep
  // the amount of the whole batch and work the shared rate out again.
  // Mutates `next`. Returns null when the rate has to be kept instead: the batch was
  // settled by rate, or the correction is so large that the amount cannot fit it.
  function keepBankAmount(db, next, old, t) {
    if (!old.settledAt || !t.settledAt || old.side === 'INIT' || t.side === 'INIT') return null;
    if (old.currency !== 'USD' || t.currency !== 'USD' || t.fx !== old.fx) return null;
    const out = x => (x.side === 'BUY' ? 1 : -1);
    const batch = settledWith(db, old.id);
    const netTwd = sum(batch, x => out(x) * tradeTwd(x));
    // Older records do not say how they were settled, but a bank amount is whole dollars.
    const byAmount = batch.every(x => (x.settledBy ? x.settledBy === 'amount' : Math.abs(netTwd - Math.round(netTwd)) < 0.01));
    if (!byAmount) return null;
    const after = next.trades.filter(x => batch.some(y => y.id === x.id));
    const netBase = sum(after, x => out(x) * tradeBaseAmount(x));
    if (batch.length > 1 && Math.abs(netBase) < Core.SMALL_NET_USD) return null;
    const rate = netTwd / netBase;
    if (!(Math.abs(rate / old.fx - 1) <= Core.FX_DEVIATION_WARN)) return null;
    for (const x of after) { x.fx = rate; x.settlementTwd = tradeBaseAmount(x) * rate; }
    return { rate, netTwd: Math.abs(netTwd), count: after.length };
  }

  // Adds a trade, or edits one when `id` is given. Fields the form does not show
  // (imported notes, broker data) are kept. `kept` tells whether the bank amount of a
  // settled trade was preserved by adjusting its rate.
  function saveTrade(db, input, id = '') {
    const old = existing(db.trades, id, '交易');
    const t = normalizeTrade({ ...(old || { id: uid() }), ...input, ...(old ? { id: old.id } : {}) }, 0, []);
    if (t._invalid) throw problem(`請確認${t._invalid}`, TRADE_FIELD[t._invalid.split('、')[0]]);
    if (t.currency === 'USD' && !(t.fx > 20 && t.fx < 50)) throw problem('美元匯率看起來不合理，請確認', 'fx');
    if (t.side === 'INIT') t.settledAt = null;
    const datesChanged = !old || old.date !== t.date || old.settledAt !== t.settledAt;
    if (t.settledAt && datesChanged && t.settledAt.slice(0, 10) < t.date.slice(0, 10)) throw problem('銀行扣款／入帳日不能早於成交日', 'settledAt');
    t.fxStatus = t.side === 'INIT' || t.currency === 'TWD' || t.settledAt ? 'final' : 'estimate';
    const recount = !old || MONEY_FIELDS.some(k => old[k] !== t[k]);
    if (recount) {
      t.settlementTwd = t.settledAt ? tradeBaseAmount(t) * t.fx : null;
      // A broker P/L total belongs to the old numbers; fall back to the calculation.
      t.brokerPnlBase = t.brokerPnlTwd = t.tradeReturnPct = null;
      t.brokerPnlScope = null;
    }
    if (t.side !== 'INIT' && !t.settledAt) t.settlementTwd = null;
    const next = clone(db);
    next.trades = put(next.trades, t);
    const kept = old && recount ? keepBankAmount(db, next, old, t) : null;
    assertNoNewIssues(db, next);
    return { db: next, trade: t, kept };
  }

  function removeTrade(db, id) {
    existing(db.trades, id, '交易');
    const next = clone(db);
    next.trades = next.trades.filter(t => t.id !== id);
    assertNoNewIssues(db, next, '刪除後會造成：');
    return { db: next, reopened: releaseTranches(next, id) };
  }

  /* ---------- undo a settlement ---------- */
  // Trades settled together share one bank amount and one rate. Undoing only one
  // of them would leave the others with a rate nobody can reproduce.
  function settledWith(db, id) {
    const t = db.trades.find(x => x.id === id);
    if (!t || t.side === 'INIT' || !t.settledAt) return [];
    return db.trades.filter(x => x.side !== 'INIT' && x.settledAt === t.settledAt && x.currency === t.currency && x.fx === t.fx);
  }

  function unsettle(db, id) {
    const ids = settledWith(db, id).map(t => t.id);
    if (!ids.length) throw problem('這筆交易還沒有核銷');
    const next = clone(db);
    for (const t of next.trades) {
      if (!ids.includes(t.id)) continue;
      t.unsettledFrom = t.settledAt;   // offered as the default bank date next time
      t.settledAt = null; t.settlementTwd = null; delete t.settledBy;
      t.fxStatus = t.currency === 'TWD' ? 'final' : 'estimate';
    }
    return { db: next, ids };
  }

  /* ---------- plan tranches filled by a trade ---------- */
  // The open tranches a purchase of `ticker` could belong to, plus the one it
  // already fills. `plans` is the output of Core.planStatus.
  function trancheChoices(plans, ticker, tradeId = '') {
    const out = [];
    for (const pl of plans) for (const t of pl.tranches) {
      const linked = Boolean(tradeId) && t.tradeId === tradeId;
      if (t.ticker !== ticker || (t.done && !linked)) continue;
      out.push({ planId: pl.id, trancheId: t.id, planName: pl.name, dropPct: t.dropPct, amountTwd: t.amountTwd, ready: t.reached && !t.done, linked });
    }
    return out;
  }

  // Mutates an already cloned database.
  function releaseTranches(db, tradeId, keep = '') {
    const names = [];
    for (const pl of db.plans || []) for (const t of pl.tranches) {
      if (!t.tradeId || t.tradeId !== tradeId || t.id === keep) continue;
      t.doneAt = ''; t.tradeId = '';
      names.push(pl.name);
    }
    return names;
  }

  // One purchase fills at most one tranche. An empty planId only removes the link.
  function linkTranche(db, trade, planId = '', trancheId = '') {
    const next = clone(db);
    releaseTranches(next, trade.id, trancheId);
    if (!planId) return next;
    const pl = (next.plans || []).find(x => x.id === planId);
    const t = pl && pl.tranches.find(x => x.id === trancheId);
    if (!t) throw problem('找不到這個加碼點，計畫可能已經改過', 'tranche');
    t.doneAt = trade.date; t.tradeId = trade.id;
    return next;
  }

  /* ---------- money movements ---------- */
  const VIA_BANK = { contribution: true, withdrawal: true, to_binance: true, from_binance: true, income: true, bank_adjust: true, allocation: false, binance_in: false };

  function saveEvent(db, input, id = '') {
    const old = existing(db.cashEvents, id, '資金紀錄');
    const raw = { ...(old || { id: uid() }), ...input, ...(old ? { id: old.id } : {}) };
    raw.viaBank = old && old.type === raw.type ? old.viaBank : Boolean(VIA_BANK[raw.type]);
    if (raw.type === 'income') raw.bucket = null;
    if (old && old.estimated && num(raw.amountTwd) !== old.amountTwd) raw.estimated = false;
    const e = normalizeEvent(raw, 0, []);
    if (e._invalid) throw !e.type ? problem('請選擇類型', 'type') : !e.date ? problem('請填日期時間', 'date') : problem('請填大於 0 的金額', 'amount');
    const next = clone(db);
    next.cashEvents = put(next.cashEvents, e);
    return { db: next, event: e };
  }

  function removeEvent(db, id) {
    existing(db.cashEvents, id, '資金紀錄');
    const next = clone(db);
    next.cashEvents = next.cashEvents.filter(e => e.id !== id);
    return next;
  }

  /* ---------- balance snapshots ---------- */
  // The newest snapshot anchors everything after it, so a future date would
  // silently hide every later movement.
  function snapshotTime(value, now) {
    const at = normalizeTime(value);
    if (!at) throw problem('請填查詢時間', 'date');
    if (time(at) > now + 10 * 6e4) throw problem('查詢時間不能是未來', 'date');
    return at;
  }

  function saveBankSnapshot(db, { date, balance, reserved, note = '' }, id = '', now = Date.now()) {
    const old = existing(db.bank.snapshots, id, '餘額紀錄');
    const at = snapshotTime(date, now);
    if (!(balance >= 0)) throw problem('請填銀行帳面餘額', 'balance');
    const hold = isNum(reserved) ? reserved : 0;
    if (hold < 0 || hold > balance) throw problem('圈存金額不能大於帳面餘額', 'reserved');
    const next = clone(db);
    next.bank.snapshots = put(next.bank.snapshots, { ...(old || { id: uid() }), date: at, balance, reserved: hold, note });
    return next;
  }

  function saveBinanceSnapshot(db, { date, totalTwd, note = '' }, id = '', now = Date.now()) {
    const old = existing(db.binance.snapshots, id, '總資產紀錄');
    const at = snapshotTime(date, now);
    if (!(totalTwd >= 0)) throw problem('請填台幣或 USDT 總資產', 'total');
    const next = clone(db);
    next.binance.snapshots = put(next.binance.snapshots, { ...(old || { id: uid() }), date: at, totalTwd: Math.round(totalTwd), note });
    return next;
  }

  function removeSnapshot(db, account, id) {
    existing(db[account].snapshots, id, '紀錄');
    const next = clone(db);
    next[account].snapshots = next[account].snapshots.filter(s => s.id !== id);
    return next;
  }

  /* ---------- Binance strategies ---------- */
  function saveStrategy(db, input, id = '') {
    const old = existing(db.binance.strategies, id, '策略');
    const s = { ...(old || { id: uid() }), ...input, ...(old ? { id: old.id } : {}) };
    s.open = normalizeTime(s.open); s.close = normalizeTime(s.close);
    if (!s.name) throw problem('請填策略名稱', 'name');
    if (!s.open) throw problem('請填開始時間', 'open');
    if (!s.close) throw problem('請填結束時間', 'close');
    if (time(s.close) < time(s.open)) throw problem('結束時間不能早於開始時間', 'close');
    if (!isNum(s.pnlUsdt)) throw problem('請填總收益', 'pnl');
    if (!isNum(s.returnPct) && s.marginUsdt > 0) s.returnPct = s.pnlUsdt / s.marginUsdt * 100;
    const next = clone(db);
    next.binance.strategies = put(next.binance.strategies, s);
    return next;
  }

  function removeStrategy(db, id) {
    existing(db.binance.strategies, id, '策略');
    const next = clone(db);
    next.binance.strategies = next.binance.strategies.filter(s => s.id !== id);
    return next;
  }

  /* ---------- money kept outside the portfolio, and where it came from ---------- */
  function saveReserve(db, { loanPayment, emergency, asOf, loan, self, family }) {
    const amount = (v, field) => {
      const x = isNum(v) ? v : 0;
      if (x < 0) throw problem('金額不能是負的', field);
      return x;
    };
    const next = clone(db);
    next.reserve = { ...next.reserve, loanPayment: amount(loanPayment, 'loanPayment'), emergency: amount(emergency, 'emergency') };
    next.sources = { ...next.sources, asOf: asOf || '', loan: amount(loan, 'loan'), self: amount(self, 'self'), family: amount(family, 'family') };
    return next;
  }

  const api = {
    problem, applyMarket, saveTrade, removeTrade, settledWith, unsettle, trancheChoices, linkTranche,
    saveEvent, removeEvent, saveBankSnapshot, saveBinanceSnapshot, removeSnapshot, saveStrategy, removeStrategy, saveReserve
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Edit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
