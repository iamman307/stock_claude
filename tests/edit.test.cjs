const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core.js');
const E = require('../js/edit.js');

const NOW = Date.parse('2026-10-14T12:00:00+08:00');
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
const trade = o => ({ id: o.id || C.uid(), bucket: 'swing', ticker: 'AAA', currency: 'USD', side: 'BUY', qty: 10, price: 100, fee: 0, tax: 0, fx: 32, settledAt: o.date, ...o });
function dbWith(parts = {}) {
  const db = Object.assign(C.emptyDb(NOW), parts);
  db.fx.USDTWD = { rate: 32, asOf: '2026-10-14T11:00:00+08:00', source: 'test' };
  return C.normalizeDb(db).db;
}
const form = o => ({ date: '2026-10-05T22:00', bucket: 'long', ticker: 'aaa', name: '', note: '', currency: 'USD', side: 'BUY', qty: 5, price: 100, fee: 1, tax: 0, fx: 32, stop: null, settledAt: null, ...o });
const fieldOf = f => { try { f(); } catch (e) { return e.field; } return 'did not throw'; };

test('market data merges into the database as it is now, keeping later edits', () => {
  const before = dbWith({ plans: [{ refTicker: 'VOO', high: 600, tranches: [{ dropPct: 0, ticker: 'VOO', amountTwd: 1 }] }] });
  const edited = E.saveTrade(before, form()).db;                // recorded while the fetch was running
  const next = E.applyMarket(edited, { fx: { rate: 33, asOf: '2026-10-14T12:00:00+08:00', source: 'x' }, quotes: { VOO: { price: 650, currency: 'USD', asOf: '2026-10-14T05:00:00+08:00', source: 'x' } } });
  assert.equal(next.trades.length, 1);
  assert.equal(next.fx.USDTWD.rate, 33);
  assert.equal(next.quotes.VOO.price, 650);
  assert.equal(next.plans[0].high, 650, 'a new high still ratchets the plan');
  assert.equal(edited.fx.USDTWD.rate, 32, 'the input is not modified');
  assert.equal(E.applyMarket(edited, { fx: null, quotes: {} }).fx.USDTWD.rate, 32, 'nothing fetched, nothing changed');
});

test('a new trade is pending until the bank confirms it; Taiwanese and opening trades need no rate', () => {
  const usd = E.saveTrade(dbWith(), form()).trade;
  assert.equal(usd.ticker, 'AAA');
  assert.deepEqual([usd.settledAt, usd.fxStatus, usd.settlementTwd], [null, 'estimate', null]);
  const done = E.saveTrade(dbWith(), form({ settledAt: '2026-10-06T10:00' })).trade;
  assert.deepEqual([done.fxStatus, done.settlementTwd], ['final', 501 * 32]);
  const tw = E.saveTrade(dbWith(), form({ ticker: '00646', currency: 'TWD', fx: 1 })).trade;
  assert.deepEqual([tw.fxStatus, tw.fx, C.isPending(tw)], ['final', 1, true]);
  const init = E.saveTrade(dbWith(), form({ side: 'INIT', settledAt: '2026-10-06T10:00' })).trade;
  assert.deepEqual([init.settledAt, init.fxStatus, C.isPending(init)], [null, 'final', false]);
});

test('editing keeps what the form does not show and recomputes only what the change touches', () => {
  const db = dbWith({ trades: [trade({ id: 't', date: '2026-10-01T22:00:53', settlementTwd: 32005, fxStatus: 'final', exitReason: 'plan', custom: 'kept', brokerPnlTwd: 5 }), trade({ id: 'u', ticker: 'BBB', date: '2026-10-02T22:00' })] });
  // only a note: every number stays exactly as the bank and broker gave it
  let t = E.saveTrade(db, { note: 'hello' }, 't').trade;
  assert.deepEqual([t.note, t.settlementTwd, t.brokerPnlTwd, t.exitReason, t.custom, t.date], ['hello', 32005, 5, 'plan', 'kept', '2026-10-01T22:00:53+08:00']);
  // a different price: amounts derived from the old one are gone
  const r = E.saveTrade(db, { price: 90 }, 't');
  assert.deepEqual([r.trade.settlementTwd, r.trade.brokerPnlTwd], [900 * 32, null]);
  assert.deepEqual(r.db.trades.map(x => x.id), ['t', 'u'], 'edited in place, order kept');
  assert.equal(db.trades[0].price, 100, 'the input is not modified');
  assert.throws(() => E.saveTrade(db, { price: 1 }, 'gone'), /找不到/);
});

test('a rejected trade says which field is wrong', () => {
  const db = dbWith();
  assert.equal(fieldOf(() => E.saveTrade(db, form({ ticker: '' }))), 'ticker');
  assert.equal(fieldOf(() => E.saveTrade(db, form({ qty: NaN }))), 'qty');
  assert.equal(fieldOf(() => E.saveTrade(db, form({ date: '' }))), 'date');
  assert.equal(fieldOf(() => E.saveTrade(db, form({ fx: 1 }))), 'fx', 'a USD trade cannot have a rate of 1');
  assert.equal(fieldOf(() => E.saveTrade(db, form({ settledAt: '2026-10-04T10:00' }))), 'settledAt', 'settled before it was traded');
});

test('an edit may not create an oversell, but an existing one never blocks its own fix', () => {
  const db = dbWith({ trades: [trade({ id: 'b', date: '2026-10-01T22:00', qty: 10 }), trade({ id: 's', date: '2026-10-02T22:00', side: 'SELL', qty: 10 })] });
  assert.throws(() => E.saveTrade(db, { qty: 8 }, 'b'), /賣出 10 股，但當時只持有 8 股/);
  assert.throws(() => E.removeTrade(db, 'b'), /刪除後會造成/);
  const broken = dbWith({ trades: [trade({ id: 'b', date: '2026-10-01T22:00', qty: 2 }), trade({ id: 's', date: '2026-10-02T22:00', side: 'SELL', qty: 10 })] });
  const step = E.saveTrade(broken, { qty: 5 }, 'b').db;          // still short, but getting closer
  assert.equal(C.computePositions(step).issues.length, 1);
  assert.equal(C.computePositions(E.saveTrade(step, { qty: 10 }, 'b').db).issues.length, 0);
});

test('undoing a settlement reopens the whole batch, and settling again gives the same result', () => {
  const db = dbWith({
    trades: [trade({ id: 'a', date: '2026-10-01T22:00', settledAt: null, fxStatus: 'estimate' }), trade({ id: 'b', ticker: 'BBB', date: '2026-10-01T22:30', settledAt: null, fxStatus: 'estimate', qty: 5 }), trade({ id: 'c', ticker: 'CCC', date: '2026-10-01T23:00' })],
    bank: { snapshots: [{ id: 's', date: '2026-09-30', balance: 100000, reserved: 0 }] }
  });
  const settled = C.settleBatch(db, { ids: ['a', 'b'], settledAt: '2026-10-02T10:42', actualTwd: 48300, referenceFx: 32 }).db;
  const expected = C.bankSummary(settled, NOW).expected;
  assert.deepEqual(E.settledWith(settled, 'a').map(t => t.id), ['a', 'b']);
  const { db: undone, ids } = E.unsettle(settled, 'b');
  assert.deepEqual(ids, ['a', 'b']);
  assert.equal(C.bankSummary(undone, NOW).pending.length, 2);
  assert.ok(undone.trades.slice(0, 2).every(t => t.fxStatus === 'estimate' && t.settlementTwd === null && t.unsettledFrom === '2026-10-02T10:42:00+08:00'));
  assert.equal(undone.trades[2].settledAt, settled.trades[2].settledAt, 'other settlements are untouched');
  const again = C.settleBatch(undone, { ids: ['a', 'b'], settledAt: undone.trades[0].unsettledFrom, actualTwd: 48300, referenceFx: 32 }).db;
  near(C.bankSummary(again, NOW).expected, expected);
  assert.ok(again.trades.every(t => !('unsettledFrom' in t)));
  assert.throws(() => E.unsettle(undone, 'a'), /還沒有核銷/);
});

test('correcting a settled trade keeps what the bank charged and works the rate out again', () => {
  const pending = dbWith({ trades: [trade({ id: 'a', date: '2026-10-01T22:00', settledAt: null, fxStatus: 'estimate' }), trade({ id: 'b', ticker: 'BBB', date: '2026-10-01T22:30', settledAt: null, fxStatus: 'estimate', qty: 5 }), trade({ id: 's', ticker: 'AAA', side: 'SELL', qty: 2, date: '2026-10-01T23:00', settledAt: null, fxStatus: 'estimate' })] });
  const settle = (ids, by) => C.settleBatch(pending, { ids, settledAt: '2026-10-02T10:42', referenceFx: 32, ...by }).db;
  const net = d => d.trades.filter(t => t.settledAt).reduce((n, t) => n - C.tradeBankTwd(t), 0);
  // alone: 100 was really 99.5
  let r = E.saveTrade(settle(['a'], { actualTwd: 32100 }), { price: 99.5 }, 'a');
  near(r.trade.settlementTwd, 32100); near(r.trade.fx, 32100 / 995); near(r.kept.rate, 32100 / 995);
  // in a batch with a sale: the net stays, and everything settled together still shares one rate
  r = E.saveTrade(settle(['a', 'b', 's'], { actualTwd: 41700 }), { price: 99 }, 'b');
  near(net(r.db), 41700); assert.equal(r.kept.count, 3);
  assert.equal(new Set(r.db.trades.map(t => t.fx)).size, 1);
  // older records do not say how they were settled: whole dollars mean an amount
  const old = settle(['a'], { actualTwd: 32100 }); delete old.trades[0].settledBy;
  near(E.saveTrade(old, { fee: 1 }, 'a').trade.settlementTwd, 32100);
  // settled by a quoted rate, or a new rate typed in: the rate is the fact
  r = E.saveTrade(settle(['a'], { actualFx: 32.123 }), { price: 99.5 }, 'a');
  assert.deepEqual([r.kept, r.trade.fx], [null, 32.123]);
  r = E.saveTrade(settle(['a'], { actualTwd: 32100 }), { price: 99.5, fx: 32 }, 'a');
  assert.deepEqual([r.kept, r.trade.settlementTwd], [null, 995 * 32]);
  // a correction too large for the amount to be right falls back to the rate
  r = E.saveTrade(settle(['a'], { actualTwd: 32100 }), { qty: 20 }, 'a');
  assert.equal(r.kept, null); near(r.trade.settlementTwd, 2000 * 32.1);
  // nothing about the money changed: nothing is touched
  r = E.saveTrade(settle(['b'], { actualTwd: 16050 }), { bucket: 'long' }, 'b');
  assert.deepEqual([r.kept, r.trade.settlementTwd, r.trade.bucket], [null, 16050, 'long']);
});

test('a purchase fills one plan tranche, and deleting it opens the tranche again', () => {
  const db = dbWith({
    quotes: { VOO: { price: 630, currency: 'USD', asOf: '2026-10-14T05:00:00+08:00' } },
    plans: [{ id: 'p', name: 'VOO', refTicker: 'VOO', high: 700, tranches: [{ id: 'now', dropPct: 0, ticker: 'VOO', amountTwd: 50000 }, { id: 'deep', dropPct: 20, ticker: 'VOO', amountTwd: 60000 }, { id: 'other', dropPct: 0, ticker: 'QQQM', amountTwd: 1 }] }]
  });
  const choices = (d, id) => E.trancheChoices(C.planStatus(d, C.portfolio(d, NOW), NOW), 'VOO', id);
  assert.deepEqual(choices(db).map(c => [c.trancheId, c.ready]), [['now', true], ['deep', false]]);
  const saved = E.saveTrade(db, form({ ticker: 'VOO', price: 612.5, qty: 3 }));
  const linked = E.linkTranche(saved.db, saved.trade, 'p', 'now');
  const filled = C.normalizeDb(linked).db.plans[0].tranches.find(t => t.id === 'now');
  assert.deepEqual([filled.doneAt, filled.tradeId], [saved.trade.date, saved.trade.id], 'the link survives a reload');
  assert.deepEqual(choices(linked).map(c => c.trancheId), ['deep'], 'a filled tranche is not offered to the next purchase');
  assert.deepEqual(choices(linked, saved.trade.id).filter(c => c.linked).map(c => c.trancheId), ['now'], 'but the trade itself still shows it');
  // move the same purchase to another tranche
  const moved = E.linkTranche(linked, saved.trade, 'p', 'deep').plans[0].tranches;
  assert.deepEqual(moved.map(t => [t.id, Boolean(t.doneAt)]), [['now', false], ['other', false], ['deep', true]]);
  const { db: gone, reopened } = E.removeTrade(linked, saved.trade.id);
  assert.deepEqual(reopened, ['VOO']);
  assert.ok(gone.plans[0].tranches.every(t => !t.doneAt && !t.tradeId));
  // a tranche ticked by hand has no trade behind it, so deleting trades never reopens it
  const byHand = C.clone(saved.db); byHand.plans[0].tranches[0].doneAt = '2026-10-05T22:00:00+08:00';
  assert.ok(E.removeTrade(byHand, saved.trade.id).db.plans[0].tranches[0].doneAt);
});

test('money movements: bank routing follows the type, imported details survive an edit', () => {
  const db = dbWith({
    bank: { snapshots: [{ id: 's', date: '2026-10-01', balance: 100000, reserved: 0 }] },
    cashEvents: [{ id: 'e', date: '2026-08-01T00:00', type: 'binance_in', amountTwd: 320, source: 'self', viaBank: false, estimated: true, note: 'imported' }]
  });
  const borrowed = E.saveEvent(db, { type: 'withdrawal', date: '2026-10-11T08:00', amountTwd: 12000, bucket: 'swing', source: null, note: '備註' });
  assert.deepEqual([borrowed.event.viaBank, borrowed.event.note], [true, '備註']);
  assert.equal(C.bankSummary(borrowed.db, NOW).expected, 88000);
  const back = E.saveEvent(borrowed.db, { type: 'contribution', date: '2026-10-12T08:00', amountTwd: 12000, bucket: 'swing' }).db;
  assert.equal(C.bankSummary(back, NOW).expected, 100000);
  assert.equal(C.bucketCapital(back).swing, 0, 'out and back leaves the capital unchanged');
  assert.equal(E.saveEvent(db, { note: 'new' }, 'e').event.estimated, true);
  assert.equal(E.saveEvent(db, { amountTwd: 330 }, 'e').event.estimated, false, 'a typed amount is no longer an estimate');
  assert.equal(E.saveEvent(db, { type: 'income', date: '2026-10-11', amountTwd: 5, bucket: 'long' }).event.bucket, null);
  assert.equal(fieldOf(() => E.saveEvent(db, { type: 'withdrawal', date: '2026-10-11', amountTwd: 0 })), 'amount');
  assert.equal(fieldOf(() => E.saveEvent(db, { type: 'withdrawal', date: '', amountTwd: 5 })), 'date');
  assert.equal(E.removeEvent(db, 'e').cashEvents.length, 0);
});

test('balance readings: correcting or removing the newest one moves the anchor', () => {
  const db = dbWith({ bank: { snapshots: [{ id: 'old', date: '2026-10-01', balance: 100000, reserved: 0, note: 'x' }, { id: 'new', date: '2026-10-10', balance: 999, reserved: 0 }] }, cashEvents: [{ id: 'e', date: '2026-10-05T09:00', type: 'income', amountTwd: 50, viaBank: true }] });
  assert.equal(C.bankSummary(db, NOW).expected, 999);
  assert.equal(C.bankSummary(E.saveBankSnapshot(db, { date: '2026-10-10T09:00', balance: 99900, reserved: NaN }, 'new', NOW), NOW).expected, 99900);
  assert.equal(C.bankSummary(E.removeSnapshot(db, 'bank', 'new'), NOW).expected, 100050, 'back to the previous reading plus what happened since');
  assert.equal(fieldOf(() => E.saveBankSnapshot(db, { date: '2027-10-10', balance: 1 }, '', NOW)), 'date', 'a future reading would hide every later movement');
  assert.equal(fieldOf(() => E.saveBankSnapshot(db, { date: '2026-10-11', balance: NaN }, '', NOW)), 'balance');
  assert.equal(fieldOf(() => E.saveBankSnapshot(db, { date: '2026-10-11', balance: 10, reserved: 11 }, '', NOW)), 'reserved');
  const bn = E.saveBinanceSnapshot(db, { date: '2026-10-11', totalTwd: 1234.6 }, '', NOW);
  assert.equal(bn.binance.snapshots[0].totalTwd, 1235);
  assert.equal(E.removeSnapshot(bn, 'binance', bn.binance.snapshots[0].id).binance.snapshots.length, 0);
});

test('Binance strategies and reserved money can be corrected', () => {
  const db = dbWith({ binance: { snapshots: [], strategies: [{ id: 'g', name: 'GRID', open: '2026-09-01', close: '2026-09-02', pnlUsdt: 1, extra: 'kept' }] } });
  const s = E.saveStrategy(db, { name: 'GRID', open: '2026-09-01', close: '2026-09-03', pnlUsdt: -5, marginUsdt: 100, returnPct: NaN }, 'g').binance.strategies;
  assert.deepEqual([s.length, s[0].pnlUsdt, s[0].returnPct, s[0].extra], [1, -5, -5, 'kept']);
  assert.equal(fieldOf(() => E.saveStrategy(db, { name: 'X', open: '2026-09-03', close: '2026-09-01', pnlUsdt: 1 })), 'close');
  assert.equal(E.removeStrategy(db, 'g').binance.strategies.length, 0);
  const r = E.saveReserve(db, { loanPayment: 1000, emergency: 3000, asOf: '2026-08-01', loan: 5, self: NaN, family: 7 });
  assert.deepEqual(r.reserve, { loanPayment: 1000, emergency: 3000 });
  assert.deepEqual(r.sources, { asOf: '2026-08-01', loan: 5, self: 0, family: 7 });
  assert.equal(fieldOf(() => E.saveReserve(db, { emergency: -1 })), 'emergency');
});
