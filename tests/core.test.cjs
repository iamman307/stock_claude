const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core.js');

const NOW = Date.parse('2026-10-14T12:00:00+08:00');
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
const trade = o => ({ id: o.id || C.uid(), bucket: 'swing', ticker: 'AAA', currency: 'USD', side: 'BUY', qty: 10, price: 100, fee: 0, tax: 0, fx: 32, settledAt: o.date, ...o });
function dbWith(parts = {}) {
  const db = C.emptyDb(NOW);
  Object.assign(db, parts);
  db.fx.USDTWD = { rate: 32, asOf: '2026-10-14T11:00:00+08:00', source: 'test' };
  return C.normalizeDb(db).db;
}

test('times without an offset are Taipei time, regardless of the device', () => {
  assert.equal(C.normalizeTime('2026-10-01T09:30'), '2026-10-01T09:30:00+08:00');
  assert.equal(C.normalizeTime('2026-10-01'), '2026-10-01T00:00:00+08:00');
  assert.equal(C.normalizeTime('2026-10-01T01:30:00Z'), '2026-10-01T09:30:00+08:00');
  assert.equal(C.normalizeTime('not a date'), '');
});

test('normalize keeps a bad record but excludes it from calculations', () => {
  const { db, warnings } = C.normalizeDb({ ...C.emptyDb(), trades: [{ id: 'x', date: '2026-10-01', ticker: 'AAA', side: 'BUY', qty: 'abc', price: 1, fx: 32 }] });
  assert.equal(db.trades.length, 1);
  assert.ok(db.trades[0]._invalid);
  assert.equal(warnings.length, 1);
  assert.equal(C.computePositions(db).open.length, 0);
});

test('partial sells realize proportional cost and a round trip closes at zero', () => {
  const db = dbWith({ trades: [
    trade({ id: 'b1', date: '2026-09-01T22:00', qty: 10, price: 100, fee: 1 }),
    trade({ id: 's1', date: '2026-09-05T22:00', side: 'SELL', qty: 4, price: 110, fee: 1 }),
    trade({ id: 's2', date: '2026-09-09T22:00', side: 'SELL', qty: 6, price: 90, fee: 1 })
  ] });
  const r = C.computePositions(db);
  assert.equal(r.open.length, 0);
  assert.equal(r.realized.length, 2);
  near(r.realized[0].pnlBase, 4 * 110 - 1 - 1001 * 0.4);
  near(r.realized[1].pnlBase, 6 * 90 - 1 - 1001 * 0.6);
  assert.equal(r.roundTrips.length, 1);
  near(r.roundTrips[0].realizedBase, 440 - 1 + 540 - 1 - 1001);
});

test('a whole-position broker P/L allocates only the remainder on the final sell', () => {
  const db = dbWith({ trades: [
    trade({ id: 'b', date: '2026-09-01T22:00', qty: 10 }),
    trade({ id: 's1', date: '2026-09-02T22:00', side: 'SELL', qty: 5, price: 110, brokerPnlTwd: 1500, brokerPnlScope: 'execution' }),
    trade({ id: 's2', date: '2026-09-03T22:00', side: 'SELL', qty: 5, price: 120, brokerPnlTwd: 4000, brokerPnlScope: 'position' })
  ] });
  const r = C.computePositions(db);
  near(r.realized[1].pnlTwd, 2500);
  near(r.roundTrips[0].realizedTwd, 4000);
});

test('selling more than held is reported, not silently booked', () => {
  const db = dbWith({ trades: [trade({ date: '2026-09-01T22:00', qty: 1 }), trade({ date: '2026-09-02T22:00', side: 'SELL', qty: 2 })] });
  const r = C.computePositions(db);
  assert.equal(r.issues.length, 1);
  assert.equal(r.realized.length, 0);
});

test('unrealized splits exactly into price effect plus FX effect', () => {
  const db = dbWith({ trades: [trade({ date: '2026-09-01T22:00', qty: 10, price: 100, fee: 2, fx: 31 })], quotes: { AAA: { price: 120, currency: 'USD', asOf: '2026-10-14T05:00:00+08:00' } } });
  const p = C.portfolio(db, NOW);
  const r = p.positions[0];
  near(r.costTwd, 1002 * 31);
  near(r.mktTwd, 1200 * 32);
  near(r.priceEffect + r.fxEffect, r.unrealized);
  near(r.fxEffect, 1200 * (32 - 31));
});

test('win/loss uses TWD, so FX cannot make one trade both a win and a loss', () => {
  const db = dbWith({ trades: [
    trade({ id: 'b', date: '2026-01-01T22:00', qty: 1, price: 100, fx: 33 }),
    trade({ id: 's', date: '2026-02-01T22:00', side: 'SELL', qty: 1, price: 101, fx: 32 })
  ] });
  const trips = C.computePositions(db).roundTrips;
  assert.ok(trips[0].returnPctBase > 0, 'positive in USD');
  assert.ok(trips[0].realizedTwd < 0, 'negative in TWD');
  const s = C.tradeStats(trips);
  assert.equal(s.losses, 1);
  assert.ok(s.expectancyPct < 0);
});

test('max drawdown follows the cumulative realized curve', () => {
  const mk = (d, v) => ({ realizedTwd: v, returnPct: v / 10, close: d, open: d, holdDays: 1, rMultiple: NaN });
  const s = C.tradeStats([mk('2026-01-01', 100), mk('2026-01-02', -50), mk('2026-01-03', -80), mk('2026-01-04', 200)]);
  assert.equal(s.maxDrawdown, -130);
  assert.equal(s.maxLossStreak, 2);
});

test('batch settlement back-solves one FX from the bank net amount', () => {
  const db = dbWith({ trades: [
    trade({ id: 'b0', date: '2026-10-01T22:00', ticker: 'BBB', qty: 10, price: 20, settledAt: '2026-10-02T10:00' }),
    trade({ id: 'b', date: '2026-10-09T22:00', qty: 20, price: 28, fee: 2, fx: 31.8, fxStatus: 'estimate', settledAt: null }),
    trade({ id: 's', date: '2026-10-09T22:10', ticker: 'BBB', side: 'SELL', qty: 10, price: 25, fee: 2, fx: 31.8, fxStatus: 'estimate', settledAt: null })
  ] });
  const net = 562 - 248;
  const r = C.settleBatch(db, { ids: ['b', 's'], settledAt: '2026-10-11T10:00', actualTwd: 10000, referenceFx: 32 });
  near(r.rate, 10000 / net);
  const signedTwd = r.db.trades.filter(t => ['b', 's'].includes(t.id)).reduce((s, t) => s + (t.side === 'BUY' ? 1 : -1) * t.settlementTwd, 0);
  near(signedTwd, 10000);
  assert.ok(r.db.trades.every(t => t.settledAt));
});

test('batch settlement refuses a bank amount when the net is too small to pin FX', () => {
  const db = dbWith({ trades: [
    trade({ id: 'b0', date: '2026-10-01T22:00', ticker: 'BBB', qty: 10, price: 30 }),
    trade({ id: 'b', date: '2026-10-09T22:00', qty: 100, price: 30, settledAt: null }),
    trade({ id: 's', date: '2026-10-09T22:10', ticker: 'BBB', side: 'SELL', qty: 10, price: 299, settledAt: null })
  ] });
  assert.throws(() => C.settleBatch(db, { ids: ['b', 's'], settledAt: '2026-10-11', actualTwd: 318 }), /淨額只有/);
  const r = C.settleBatch(db, { ids: ['b', 's'], settledAt: '2026-10-11', actualFx: 31.8 });
  assert.equal(r.rate, 31.8);
});

test('batch settlement warns when the implied FX is far from the reference', () => {
  const db = dbWith({ trades: [trade({ id: 'b', date: '2026-10-09T22:00', settledAt: null })] });
  const r = C.settleBatch(db, { ids: ['b'], settledAt: '2026-10-11', actualTwd: 1000 * 35, referenceFx: 32 });
  assert.equal(r.warnings.length, 1);
});

test('bank balance = last snapshot + flows after it; earlier trades are already inside the snapshot', () => {
  const db = dbWith({
    trades: [
      trade({ id: 'old', date: '2026-10-01T22:00', qty: 1, price: 100, settledAt: '2026-10-02T10:00' }),
      trade({ id: 'new', date: '2026-10-08T22:00', qty: 1, price: 100, settledAt: '2026-10-09T10:00' }),
      trade({ id: 'pend', date: '2026-10-13T22:00', qty: 1, price: 100, settledAt: null })
    ],
    bank: { snapshots: [{ id: 's', date: '2026-10-05T20:00', balance: 100000, reserved: 0 }] },
    cashEvents: [{ id: 'c', date: '2026-10-10T10:00', type: 'contribution', amountTwd: 5000, bucket: 'swing', viaBank: true }]
  });
  const b = C.bankSummary(db, NOW);
  assert.equal(b.flows.length, 2);
  near(b.expected, 100000 - 3200 + 5000);
  near(b.afterPending, 100000 - 3200 + 5000 - 3200);
  const rec = C.reconcileBank(db, 101000, '2026-10-14T12:00', NOW);
  near(rec.diff, 101000 - 101800);
});

test('Binance P/L only compares a snapshot with money that arrived before it', () => {
  const db = dbWith({
    binance: { snapshots: [{ id: 'x', date: '2026-09-19T23:00', totalTwd: 320000 }], strategies: [] },
    cashEvents: [
      { id: 'a', date: '2026-08-09', type: 'binance_in', amountTwd: 150000, bucket: 'swing', source: 'loan' },
      { id: 'b', date: '2026-09-19T20:00', type: 'binance_in', amountTwd: 100000, source: 'self' },
      { id: 'c', date: '2026-09-26', type: 'to_binance', amountTwd: 100000, bucket: 'swing', viaBank: true }
    ]
  });
  const s = C.binanceSummary(db, NOW);
  assert.equal(s.netFunding, 250000);
  assert.equal(s.pnl, 70000);
  assert.equal(s.value, 420000);
  assert.deepEqual(C.bucketCapital(db), { long: 0, swing: -250000 });
});

test('xirr matches a simple one-year case and refuses one-sided flows', () => {
  const t0 = Date.parse('2025-01-01T00:00:00Z');
  near(C.xirr([{ t: t0, amount: -1000 }, { t: t0 + 365 * 864e5, amount: 1100 }]), 0.1, 1e-6);
  assert.ok(Number.isNaN(C.xirr([{ t: t0, amount: -1000 }])));
});

test('alerts flag stale snapshots, overdrawn capital and a missing backup', () => {
  const db = dbWith({
    trades: [trade({ date: '2026-10-01T22:00', qty: 10, price: 100 })],
    quotes: { AAA: { price: 100, currency: 'USD', asOf: '2026-10-14T05:00:00+08:00' } },
    bank: { snapshots: [{ id: 's', date: '2026-09-01', balance: 1, reserved: 0 }] },
    binance: { snapshots: [{ id: 'b', date: '2026-10-13', totalTwd: 1 }], strategies: [] },
    cashEvents: [{ id: 'a', date: '2026-09-01', type: 'allocation', amountTwd: 1000, bucket: 'swing' }]
  });
  const texts = C.alerts(db, C.portfolio(db, NOW), NOW).map(a => a.text).join('\n');
  assert.match(texts, /交割戶餘額已 \d+ 天沒核對/);
  assert.match(texts, /波段資金已超用/);
  assert.match(texts, /還沒匯出過備份/);
});

test('one net-asset point per Taipei day', () => {
  let db = dbWith({ trades: [] });
  const p = { totalAssets: 100, stockMkt: 50, cash: 30, binance: { value: 20 }, netPnl: 1 };
  db = C.recordNav(db, p, NOW);
  db = C.recordNav(db, { ...p, totalAssets: 120 }, NOW + 3600e3);
  assert.equal(db.navHistory.length, 1);
  assert.equal(db.navHistory[0].totalTwd, 120);
});

test('income events add to P/L and the bank, but never to invested capital', () => {
  const db = dbWith({
    bank: { snapshots: [{ id: 's', date: '2026-10-01', balance: 1000, reserved: 0 }] },
    binance: { snapshots: [{ id: 'b', date: '2026-10-13', totalTwd: 0 }], strategies: [] },
    cashEvents: [
      { id: 'a', date: '2026-09-01', type: 'allocation', amountTwd: 1000, bucket: 'swing' },
      { id: 'i', date: '2026-10-08T03:50', type: 'income', amountTwd: 584, viaBank: true, note: '折讓' }
    ]
  });
  const p = C.portfolio(db, NOW);
  assert.equal(p.incomeTwd, 584);
  assert.equal(p.bank.expected, 1584);
  assert.equal(C.bucketCapital(db).swing, 1000);
  assert.equal(p.grossPnl, 584);
});

test('loan schedule reproduces the bank repayment table to the dollar', () => {
  const s = C.loanSchedule({ principal: 2000000, apr: 2.8, termMonths: 120, startDate: '2026-07-30' }, Date.parse('2026-10-14T22:00:00+08:00'));
  assert.equal(s.payment, 19129);
  const pick = d => s.rows.find(r => r.date === d);
  // first two periods (already paid)
  assert.deepEqual([pick('2026-08-30').principal, pick('2026-08-30').interest], [14373, 4756]);
  assert.equal(s.paidCount, 2);
  // the bank's table from 10/30 onward
  const bank = { '2026-10-30': [14592, 4537], '2026-11-30': [14476, 4653], '2026-12-30': [14659, 4470], '2027-01-30': [14545, 4584],
    '2027-02-28': [14873, 4256], '2027-03-30': [14761, 4368], '2027-04-30': [14650, 4479], '2027-05-30': [14829, 4300], '2027-06-30': [14720, 4409], '2027-07-30': [14897, 4232] };
  for (const [d, [pr, it]] of Object.entries(bank)) assert.deepEqual([pick(d).principal, pick(d).interest], [pr, it], d);
  assert.equal(s.rows.at(-1).balance, 0);
  assert.equal(s.next.date, '2026-10-30');
});

test('financing uses the schedule when the loan terms are complete', () => {
  const db = dbWith({ loan: { principal: 2000000, fee: 688, apr: 2.8, termMonths: 120, startDate: '2026-07-30', interestPaid: 1 } });
  const p = C.portfolio(db, NOW);
  assert.equal(p.financing, 688 + p.loan.interestPaid);
  assert.ok(p.loan.interestPaid > 9000);
});

test('dip-buying plan: drawdown, triggers, ratcheting high and concentration limits', () => {
  let db = dbWith({
    trades: [trade({ ticker: 'AVGO', date: '2026-10-01T22:00', qty: 10, price: 100, fx: 32 })],
    quotes: { AVGO: { price: 100, currency: 'USD', asOf: '2026-10-14T05:00:00+08:00' }, QQQM: { price: 270, currency: 'USD', asOf: '2026-10-14T05:00:00+08:00' } },
    bank: { snapshots: [{ id: 's', date: '2026-10-10', balance: 50000, reserved: 0 }] },
    binance: { snapshots: [{ id: 'b', date: '2026-10-13', totalTwd: 0 }], strategies: [] },
    plans: [{ refTicker: 'qqqm', high: 300, tranches: [{ dropPct: 0, ticker: 'QQQM', amountTwd: 10000 }, { dropPct: 10, ticker: 'QQQM', amountTwd: 10000 }, { dropPct: 20, ticker: 'QLD', amountTwd: 5000 }],
      limits: [{ name: 'semis', tickers: 'AVGO, MU', maxPct: 30 }, { name: 'QLD', tickers: ['QLD'], maxPct: 5 }] }]
  });
  const p = C.portfolio(db, NOW);
  const [pl] = C.planStatus(db, p);
  near(pl.drawdown, -10);
  assert.deepEqual(pl.ready.map(t => t.dropPct), [0, 10]);
  assert.equal(pl.next.dropPct, 20);
  near(pl.next.triggerPrice, 240);
  near(pl.next.gapPct, (1 - 240 / 270) * 100);   // 270 has to fall 11.1% to reach 240
  // 32,000 of AVGO in an 82,000 pool = 39% > 30%
  assert.ok(pl.limits[0].over);
  assert.match(C.alerts(db, p, NOW).map(a => a.text).join('\n'), /已到加碼點/);
  // a new high ratchets up, a lower quote never lowers it
  db.quotes.QQQM.price = 320; db = C.updatePlanHighs(db); assert.equal(db.plans[0].high, 320);
  db.quotes.QQQM.price = 250; db = C.updatePlanHighs(db); assert.equal(db.plans[0].high, 320);
});

test('dip-buying plan deadline: untriggered tranches unlock one per period after the deadline', () => {
  const db = dbWith({
    quotes: { XLV: { price: 180, currency: 'USD', asOf: '2026-12-30T05:00:00+08:00' } },
    bank: { snapshots: [{ id: 's', date: '2026-10-10', balance: 200000, reserved: 0 }] },
    binance: { snapshots: [{ id: 'b', date: '2026-10-13', totalTwd: 0 }], strategies: [] },
    plans: [{ refTicker: 'XLV', high: 182, deadline: '2026-12-31', everyMonths: 1,
      tranches: [{ dropPct: 0, ticker: 'XLV', amountTwd: 80000, doneAt: '2026-10-14T22:00' }, { dropPct: 5, ticker: 'XLV', amountTwd: 60000 }, { dropPct: 10, ticker: 'XLV', amountTwd: 60000 }] }]
  });
  const at = d => Date.parse(d + 'T12:00:00+08:00');
  const st = d => C.planStatus(db, C.portfolio(db, at(d)), at(d))[0];
  // before the deadline nothing unlocks; due dates are spaced a month apart
  let pl = st('2026-12-30');
  assert.equal(pl.ready.length, 0); assert.equal(pl.daysLeft, 1); assert.equal(pl.expired, false);
  assert.deepEqual(pl.tranches.map(t => t.dueDate), ['', '2026-12-31', '2027-01-31']);
  assert.match(C.alerts(db, C.portfolio(db, at('2026-12-30')), at('2026-12-30')).map(a => a.text).join('\n'), /再 1 天到截止日/);
  // on the deadline the shallower tranche unlocks by time
  pl = st('2026-12-31');
  assert.deepEqual(pl.ready.map(t => [t.dropPct, t.reachedBy]), [[5, 'time']]); assert.equal(pl.expired, true);
  assert.match(C.alerts(db, C.portfolio(db, at('2026-12-31')), at('2026-12-31')).map(a => a.text).join('\n'), /到截止日都沒跌到 −5%/);
  // a month later the next one too; month-end clamping (Jan 31 -> Feb 28)
  assert.equal(st('2027-01-31').ready.length, 2);
  db.plans[0].deadline = '2027-01-31';
  assert.deepEqual(st('2027-01-01').tranches.map(t => t.dueDate), ['', '2027-01-31', '2027-02-28']);
  // a price trigger still wins before the deadline, and no deadline keeps old behaviour
  db.quotes.XLV.price = 172; pl = st('2026-11-05');
  assert.deepEqual(pl.ready.map(t => [t.dropPct, t.reachedBy]), [[5, 'price']]);
  assert.equal(pl.tranches[2].dueDate, '2027-01-31', 'only tranches still waiting on price take a time slot');
  assert.equal(C.normalizePlan({ refTicker: 'X', tranches: [] }).deadline, '');
  assert.equal(C.normalizePlan({ refTicker: 'X', everyMonths: 0 }).everyMonths, 1);
});

test('alerts: decisions come before data that is merely old', () => {
  const db = dbWith({
    trades: [trade({ date: '2026-09-01T22:00' })],
    quotes: { AAA: { price: 80, currency: 'USD', asOf: '2026-10-01T05:00:00+08:00' } },
    bank: { snapshots: [{ id: 's', date: '2026-09-02', balance: 1, reserved: 0 }] },
    binance: { snapshots: [{ id: 'b', date: '2026-09-02', totalTwd: 1 }], strategies: [] },
    cashEvents: [{ id: 'a', date: '2026-09-01', type: 'allocation', amountTwd: 100000, bucket: 'swing' }],
    plans: [{ refTicker: 'AAA', high: 100, tranches: [{ dropPct: 10, ticker: 'AAA', amountTwd: 1000 }] }]
  });
  assert.deepEqual(C.alerts(db, C.portfolio(db, NOW), NOW).map(a => a.action), ['plan', 'backup', 'quotes', 'bank', 'binance']);
});

test('money taken out of Binance is its own line, not a negative source', () => {
  const db = dbWith({
    binance: { snapshots: [{ id: 'x', date: '2026-10-01', totalTwd: 60000 }], strategies: [] },
    cashEvents: [{ id: 'a', date: '2026-08-09', type: 'binance_in', amountTwd: 100000, source: 'loan' }, { id: 'b', date: '2026-09-09', type: 'from_binance', amountTwd: 30000, viaBank: true }]
  });
  const s = C.binanceSummary(db, NOW);
  assert.deepEqual([s.bySource, s.withdrawn, s.netFunding, s.pnl], [{ loan: 100000 }, 30000, 70000, -10000]);
});
