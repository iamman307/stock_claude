/*
 * The interface, driven in a real browser with made-up data. Each test covers
 * something that once went wrong or that would cost the owner data if it did.
 * Skipped when Chrome or Node 22 is not available.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core.js');
const { unavailable, serve, launch, sleep } = require('./browser.cjs');
const skip = unavailable || false;

const HOUR = 36e5, DAY = 24 * HOUR;
const at = ago => C.toTaipeiIso(Date.now() - ago);
function sampleDb() {
  const db = C.emptyDb();
  const t = o => ({ id: o.id, bucket: 'long', ticker: 'AAA', currency: 'USD', side: 'BUY', qty: 10, price: 100, fee: 1, tax: 0, fx: 32, fxStatus: 'final', settledAt: o.date, name: '', note: '', ...o });
  const batch = at(39 * DAY);
  db.trades = [
    t({ id: 'aaa', date: at(60 * DAY).slice(0, 17) + '42+08:00', note: 'imported note' }),
    t({ id: 'b1', ticker: 'BBB', date: at(40 * DAY), settledAt: batch, fx: 32.2, settlementTwd: 1001 * 32.2 }),
    t({ id: 'b2', ticker: 'CCC', date: at(40 * DAY), settledAt: batch, fx: 32.2, settlementTwd: 1001 * 32.2, bucket: 'swing' }),
    t({ id: 'pend', ticker: 'DDD', date: at(2 * DAY), settledAt: null, fxStatus: 'estimate' }),
    t({ id: 'tw', ticker: '2330', name: '台積電', currency: 'TWD', fx: 1, date: at(50 * DAY) }),
    t({ id: 'e1', ticker: 'EEE', bucket: 'swing', date: at(30 * DAY) }), t({ id: 'e2', ticker: 'EEE', bucket: 'swing', side: 'SELL', price: 120, date: at(20 * DAY) }),
    ...Array.from({ length: 55 }, (_, i) => t({ id: 'f' + i, ticker: 'FILL', qty: 1, price: 10, fee: 0, date: at((100 + i) * DAY) }))
  ];
  for (const [k, price] of [['AAA', 110], ['BBB', 90], ['CCC', 101], ['DDD', 100], ['FILL', 10], ['VOO', 630], ['OLD', 5]]) db.quotes[k] = { price, currency: 'USD', asOf: at(30 * HOUR), source: 'test' };
  db.quotes['2330'] = { price: 101, currency: 'TWD', asOf: at(30 * HOUR), source: 'test' };
  db.fx.USDTWD = { rate: 32, asOf: at(30 * HOUR), source: 'test' };
  db.bank.snapshots = [{ id: 's1', date: at(20 * DAY), balance: 500000, reserved: 0, note: '' }, { id: 's2', date: at(10 * DAY), balance: 5, reserved: 0, note: 'typo' }];
  db.binance.snapshots = [{ id: 'n1', date: at(15 * DAY), totalTwd: 90000, note: '' }];
  db.cashEvents = [{ id: 'cap', date: at(200 * DAY), type: 'allocation', amountTwd: 900000, bucket: 'long' }, { id: 'cap2', date: at(200 * DAY), type: 'allocation', amountTwd: 300000, bucket: 'swing' }, { id: 'in', date: at(100 * DAY), type: 'binance_in', amountTwd: 100000, bucket: 'swing', source: 'loan' }];
  db.navHistory = Array.from({ length: 12 }, (_, i) => ({ date: at((60 - i) * DAY).slice(0, 10), totalTwd: 1000000 + i * 1000 }));
  db.plans = [
    { id: 'p1', name: '範例計畫', refTicker: 'VOO', high: 700, tranches: [{ id: 'now', dropPct: 0, ticker: 'VOO', amountTwd: 50000 }, { id: 'deep', dropPct: 20, ticker: 'VOO', amountTwd: 60000 }], limits: [] },
    { id: 'p2', name: '買完了', refTicker: 'OLD', high: 6, tranches: [{ id: 'x', dropPct: 0, ticker: 'OLD', amountTwd: 1, doneAt: at(9 * DAY) }], limits: [] }
  ];
  return C.normalizeDb(db).db;
}

// Stand-in for the market services. pause() holds every answer until resume().
const NET = `
  window.net = { mode: 'MODE', calls: [], gate: null,
    pause() { let open; const p = new Promise(r => { open = r; }); this.gate = { p, open }; },
    resume() { if (this.gate) { this.gate.open(); this.gate = null; } } };
  window.fetch = async url => {
    url = String(url); net.calls.push(url);
    if (net.gate) await net.gate.p;
    if (net.mode === 'down') throw new TypeError('Failed to fetch');
    if (url.includes('er-api')) return { ok: true, json: async () => ({ result: 'success', rates: { TWD: 33.33 }, time_last_update_unix: Date.now() / 1000 }) };
    return { ok: true, json: async () => ({ c: 640, t: Math.floor(Date.now() / 1000) - 60 }) };
  };`;
const seed = (db, { mode = 'ok', paused = false } = {}) => `${NET.replace('MODE', mode)}
  ${paused ? 'net.pause();' : ''}
  if (!localStorage.getItem('stock-claude:db')) { localStorage.setItem('stock-claude:db', ${JSON.stringify(JSON.stringify(db))}); localStorage.setItem('stock-claude:finnhub-key', 'test'); }`;

let server, chrome;
before(async () => { if (skip) return; server = await serve(); chrome = await launch(); }, { timeout: 60000 });
after(async () => { if (skip) return; try { if (chrome) await chrome.close(); } finally { await server.close(); } });

const opened = [];
async function app(options = {}, page = {}) {
  const p = await chrome.open(server.url, { init: seed(options.db || sampleDb(), options), ...page });
  opened.push(p);
  return p;
}
const stored = p => p.run(() => JSON.parse(localStorage.getItem('stock-claude:db')));
const history = p => p.run(() => JSON.parse(localStorage.getItem('stock-claude:history') || '[]').map(h => h.reason));
const settled = p => p.until(() => !document.getElementById('refreshButton').disabled && net.calls.length > 0);
const tab = (p, view) => p.click(`#tabbar [data-view=${view}]`);
const sheetOpen = p => p.run(() => document.getElementById('sheet').open);
const ui = (name, fn) => test(name, { skip, timeout: 60000 }, async t => {
  try {
    await fn(t);
    for (const p of opened) assert.deepEqual(p.errors, [], 'no errors in the page');
  } finally { for (const p of opened.splice(0)) await p.close().catch(() => {}); }
});

ui('every page renders on a narrow phone, without errors or sideways scrolling', async () => {
  const p = await app({}, { width: 360, height: 740 });
  await settled(p);
  for (const view of ['overview', 'holdings', 'trades', 'performance', 'funds']) {
    await tab(p, view);
    assert.ok(await p.run(() => document.querySelector('.view.active').innerText.length) > 80, view);
    assert.ok(await p.run(() => document.documentElement.scrollWidth <= innerWidth), view + ' fits');
  }
  for (const k of ['long', 'binance', 'swing']) { await tab(p, 'performance'); await p.click(`[data-perf=${k}]`); assert.ok(await p.run(() => document.documentElement.scrollWidth <= innerWidth), k); }
  await p.click('#settingsButton');
  assert.match(await p.run(() => document.querySelector('#view-settings').innerText), /更新到 .+ 之前/, 'the data as the previous version left it can be restored');
});

ui('a trade recorded while prices are loading is not lost', async () => {
  const p = await app({ paused: true });
  await p.until(() => net.calls.length > 0);
  await p.click('#addButton');
  await p.fill({ ticker: 'NEW', qty: 3, price: 50 });
  await p.submit();
  assert.equal(await sheetOpen(p), false);
  assert.equal((await stored(p)).trades.at(-1).ticker, 'NEW');
  await p.run(() => net.resume());
  await p.until(() => JSON.parse(localStorage.getItem('stock-claude:db')).quotes.NEW);
  const db = await stored(p);
  assert.equal(db.trades.filter(t => t.ticker === 'NEW').length, 1, 'still there after the prices arrived');
  assert.equal(db.fx.USDTWD.rate, 33.33, 'and the prices arrived too');
  assert.equal(db.quotes.NEW.price, 640, 'the new ticker got its own price without asking again');
});

ui('starting without a connection never blocks the screen; asking explicitly explains why', async () => {
  const p = await app({ mode: 'down' });
  await settled(p);
  await p.until(() => /先用上次/.test(document.getElementById('toast').textContent));
  assert.equal(await sheetOpen(p), false);
  await p.click('#refreshButton');
  await p.until(() => document.getElementById('sheet').open);
  assert.match(await p.run(() => document.getElementById('sheet').innerText), /沒更新[\s\S]*舊資料仍保留/);
});

ui('typing Chinese in the trade search is never interrupted', async () => {
  const p = await app();
  await settled(p);
  await tab(p, 'trades');
  await p.focus('#tradeSearch');
  await p.run(() => { window.box = document.getElementById('tradeSearch'); });
  const same = () => p.run(() => window.box === document.getElementById('tradeSearch') && document.activeElement === window.box);
  for (const text of ['ㄊ', 'ㄊㄞ', 'ㄊㄞˊ']) {
    await p.cdp('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    assert.ok(await same(), `still composing at ${text}`);
    assert.equal(await p.run(() => window.box.value), text);
    assert.match(await p.run(() => document.querySelector('#tradeList h2').innerText), /（62）/, 'half-typed symbols do not filter anything');
  }
  await p.type('台');
  assert.equal(await p.run(() => window.box.value), '台');
  assert.match(await p.run(() => document.querySelector('#tradeList h2').innerText), /（1）/);
  await p.run(() => { net.calls.length = 0; });
  await p.click('#refreshButton');               // prices arriving redraw every page
  await settled(p);
  assert.ok(await p.run(() => window.box === document.getElementById('tradeSearch') && window.box.value === '台'), 'the box survives a redraw');
});

ui('a trade can be corrected in place', async () => {
  const p = await app();
  await settled(p);
  const before = (await stored(p)).trades.find(t => t.id === 'aaa');
  await tab(p, 'trades');
  await p.focus('#tradeSearch'); await p.type('AAA');
  await p.click('[data-act=trade][data-id=aaa]');
  await p.click('#sheet .btn-primary');
  assert.equal(await p.run(() => document.getElementById('sheet').querySelector('form').elements.note.value), 'imported note');
  const preview = () => p.run(() => document.getElementById('tradePreview').innerText);
  await p.fill({ price: 100.2 });
  assert.match(await preview(), /銀行金額維持 NT\$32,032，匯率改成 31\.9362/, 'a small correction does not change what the bank charged');
  await p.fill({ price: 105.5 });
  assert.match(await preview(), /從 NT\$32,032 變成 NT\$33,792.*取消核銷/, 'a large one says that the amount will change');
  await p.submit();
  assert.equal(await sheetOpen(p), false);
  const db = await stored(p), t = db.trades.find(x => x.id === 'aaa');
  assert.deepEqual([t.price, t.date, t.note, t.settledAt, Math.round(t.settlementTwd)], [105.5, before.date, 'imported note', before.settledAt, 1056 * 32]);
  assert.equal(db.trades.length, 62);
  assert.equal((await history(p))[0], '修改 AAA 買進');
});

ui('a wrong settlement can be undone and entered again', async () => {
  const p = await app();
  await settled(p);
  const was = (await stored(p)).trades.find(t => t.id === 'b1').settledAt;
  await tab(p, 'trades');
  await p.focus('#tradeSearch'); await p.type('BBB');
  await p.click('[data-act=trade][data-id=b1]');
  await p.click('#sheet [data-sheet-btn="1"]');
  assert.match(p.dialogs.at(-1), /這 2 筆是同一批核銷[\s\S]*BBB 買進 10 股、CCC 買進 10 股[\s\S]*上次核對的餘額已經包含/);
  assert.equal((await stored(p)).trades.filter(t => !t.settledAt).length, 3);
  // both are already ticked, and the bank date they had is offered again
  await p.click('#settleButton');
  assert.equal(await p.run(() => document.querySelector('#sheet form').elements.settledAt.value), was.slice(0, 16));
  await p.fill({ actualTwd: 64000 });
  await p.submit();
  const db = await stored(p);
  for (const id of ['b1', 'b2']) assert.ok(Math.abs(db.trades.find(t => t.id === id).fx - 64000 / 2002) < 1e-9);
  assert.equal(db.trades.filter(t => !t.settledAt).length, 1, 'only the originally pending trade is left');
});

ui('a mistyped bank balance can be fixed or removed', async () => {
  const p = await app();
  await settled(p);
  await tab(p, 'funds');
  await p.run(() => { document.querySelector('[data-disc=bank-snapshots]').open = true; });
  await p.click('[data-act=bankEdit][data-id=s2]');
  await p.fill({ balance: 499000 });
  assert.match(await p.run(() => document.getElementById('bankPreview').innerText), /從 5 變成 499,000/);
  await p.submit();
  assert.equal((await stored(p)).bank.snapshots.find(s => s.id === 's2').balance, 499000);
  assert.equal(await p.run(() => document.querySelector('[data-disc=bank-snapshots]').open), true, 'the list stays open after saving');
  p.answer = false;
  await p.click('[data-act=bankEdit][data-id=s2]'); await p.click('#sheet .btn-danger');
  assert.match(p.dialogs.at(-1), /從 499,000 變成 500,000/);
  assert.equal((await stored(p)).bank.snapshots.length, 2, 'answering no changes nothing');
  p.answer = true;
  await p.click('#sheet .btn-danger');
  assert.deepEqual((await stored(p)).bank.snapshots.map(s => s.id), ['s1']);
});

ui('a Binance total can be corrected in either currency', async () => {
  const p = await app();
  await settled(p);
  await tab(p, 'funds');
  const total = async () => (await stored(p)).binance.snapshots[0].totalTwd;
  await p.click('[data-act=binanceEdit]'); await p.fill({ usdt: 1000 }); await p.submit();
  assert.equal(await total(), 33330, 'USDT replaces the old amount that was already filled in');
  await p.click('[data-act=binanceEdit]'); await p.fill({ total: 40000, usdt: 1000 }); await p.submit();
  assert.match(await p.run(() => document.getElementById('sheetError').innerText), /擇一/);
  await p.fill({ usdt: '' }); await p.submit();
  assert.equal(await total(), 40000);
});

ui('money movements can be recorded with a note and corrected', async () => {
  const p = await app();
  await settled(p);
  await tab(p, 'funds');
  await p.click('[data-act=cashEvent]');
  await p.fill({ type: 'withdrawal', amount: 12000, note: '備註範例' });
  await p.submit();
  let e = (await stored(p)).cashEvents.at(-1);
  assert.deepEqual([e.type, e.amountTwd, e.viaBank, e.note], ['withdrawal', 12000, true, '備註範例']);
  await p.click(`[data-act=event][data-id="${e.id}"]`); await p.click('#sheet .btn-primary');
  await p.fill({ amount: 9000 }); await p.submit();
  const list = (await stored(p)).cashEvents;
  assert.equal(list.length, 4);
  assert.deepEqual([list.at(-1).amountTwd, list.at(-1).date], [9000, e.date]);
});

ui('buying a plan tranche records the trade and ticks the plan in one go', async () => {
  const p = await app();
  await settled(p);
  await tab(p, 'funds');
  assert.equal(await p.run(() => document.querySelectorAll('#view-overview [data-act=gotoFunds].row').length), 3, 'a finished plan leaves the overview');
  await p.click('[data-act=planDone]');
  const form = await p.run(() => { const f = document.querySelector('#sheet form').elements; return [f.ticker.value, f.bucket.value, f.currency.value, f.tranche.value]; });
  assert.deepEqual(form, ['VOO', 'long', 'USD', 'p1|now']);
  await p.fill({ qty: 3, price: 612.5 });
  await p.submit();
  const db = await stored(p), t = db.trades.at(-1), done = db.plans[0].tranches.find(x => x.id === 'now');
  assert.deepEqual([t.ticker, t.qty, t.bucket, t.settledAt], ['VOO', 3, 'long', null]);
  assert.deepEqual([done.tradeId, done.doneAt], [t.id, t.date]);
  // editing the plan afterwards keeps the link
  await p.click('[data-act=plan][data-plan=p1]'); await p.submit();
  assert.equal((await stored(p)).plans[0].tranches.find(x => x.id === 'now').tradeId, t.id);
});

ui('typing a ticker fills in what is already known about it', async () => {
  const p = await app();
  await settled(p);
  await p.click('#addButton');
  const typed = async text => { await p.focus('#f-ticker'); await p.type(text); return p.run(() => { const f = document.querySelector('#sheet form').elements; return [f.bucket.value, f.currency.value, f.name.value, f.fx.disabled]; }); };
  assert.deepEqual(await typed('2330'), ['long', 'TWD', '台積電', true]);
  assert.deepEqual(await typed('CCC'), ['swing', 'USD', '', false], 'the previous name does not stick');
  assert.deepEqual((await typed('00646')).slice(1), ['TWD', '', true], 'codes that start with a digit are Taiwanese');
  assert.deepEqual((await typed('VOO')).slice(0, 2), ['long', 'USD'], 'planned purchases are long-term');
  assert.equal(await p.run(() => document.getElementById('trancheField').hidden), false);
  assert.equal((await typed('ZZZZ'))[0], 'swing', 'an unknown ticker goes back to the default');
  await p.fill({ bucket: 'long', name: 'mine' });
  assert.deepEqual((await typed('CCC')).slice(0, 3), ['long', 'USD', 'mine'], 'a choice made by hand is never overridden');
});

ui('an error in a long form is visible and points at the field', async () => {
  const p = await app();
  await settled(p);
  await tab(p, 'funds');
  await p.click('[data-act=planNew]');
  await p.fill({ ref: 'VOO', t0: 'VOO', a0: 1000 });
  await p.run(() => { document.getElementById('sheet').scrollTop = 99999; });
  await p.submit();
  const seen = await p.run(() => {
    const inView = el => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; };
    const high = document.querySelector('#sheet form').elements.high;
    return { message: document.getElementById('sheetError').innerText, messageInView: inView(document.getElementById('sheetError')), fieldInView: inView(high), focused: document.activeElement === high };
  });
  assert.deepEqual(seen, { message: '請填近期最高價，才能計算跌幅', messageInView: true, fieldInView: true, focused: true });
  assert.equal((await stored(p)).plans.length, 2);
  // the next sheet starts at the top, not where this one was scrolled to
  await p.click('[data-sheet-close]'); await p.click('#addButton');
  assert.equal(await p.run(() => document.getElementById('sheet').scrollTop), 0);
});

ui('two open windows stay in step instead of overwriting each other', async () => {
  const a = await app();
  await settled(a);
  const b = await app({}, { context: a.context });
  await sleep(900);                              // its own check finds the prices already fresh
  const add = async (p, ticker) => { await p.click('#addButton'); await p.fill({ ticker, qty: 1, price: 1 }); await p.submit(); };
  await add(a, 'ONE');
  await b.until(() => /ONE/.test(document.getElementById('tradeList').innerText));
  await add(b, 'TWO');
  const tickers = (await stored(a)).trades.map(t => t.ticker);
  assert.ok(tickers.includes('ONE') && tickers.includes('TWO'));
  // even a window that missed the news is stopped, told why, and can simply try again
  await a.run(() => { window.addEventListener('storage', e => e.stopImmediatePropagation(), true); });
  await a.click('#addButton');
  await a.fill({ ticker: 'THREE', qty: 1, price: 1 });
  await a.run(() => { const d = JSON.parse(localStorage.getItem('stock-claude:db')); d.reserve.emergency = 777; localStorage.setItem('stock-claude:db', JSON.stringify(d)); });
  await a.submit();
  assert.match(await a.run(() => document.getElementById('sheetError').innerText), /另一個視窗改過/);
  await a.submit();
  const db = await stored(a);
  assert.equal(db.reserve.emergency, 777);
  assert.equal(db.trades.filter(t => t.ticker === 'THREE').length, 1);
});

ui('coming back to the app checks prices again only after a while', async () => {
  const p = await app();
  await settled(p);
  const back = () => p.run(() => { net.calls.length = 0; document.dispatchEvent(new Event('visibilitychange')); });
  await back(); await sleep(150);
  assert.equal(await p.run(() => net.calls.length), 0, 'just checked');
  await p.run(() => { const real = Date.now; Date.now = () => real() + 9 * 36e5; });
  await back();
  await p.until(() => net.calls.length > 1);
  // saving a record only looks up tickers that have no price yet
  await settled(p);
  await p.run(() => { net.calls.length = 0; });
  await p.click('#addButton'); await p.fill({ ticker: 'NEW', qty: 1, price: 1 }); await p.submit();
  await p.until(() => JSON.parse(localStorage.getItem('stock-claude:db')).quotes.NEW);
  assert.equal(await p.run(() => net.calls.length), 1);
});

ui('long lists fold: alerts, trades', async () => {
  const p = await app({ mode: 'down' });
  await settled(p);
  assert.equal(await p.run(() => document.querySelectorAll('.alert').length), 3);
  await p.click('[data-act=alerts]');
  const all = await p.run(() => document.querySelectorAll('.alert').length);
  assert.ok(all > 4);
  await p.click('[data-act=alerts]');
  assert.equal(await p.run(() => document.querySelectorAll('.alert').length), 3);
  await tab(p, 'trades');
  assert.equal(await p.run(() => document.querySelectorAll('#tradeList .row').length), 50);
  await p.click('[data-act=moreTrades]');
  assert.equal(await p.run(() => document.querySelectorAll('#tradeList .row').length), 62);
});

ui('dates follow Taipei time even when the phone is set to another time zone', async () => {
  const p = await app({}, { timezone: 'America/Los_Angeles' });
  await settled(p);
  await tab(p, 'overview');
  const today = C.taipeiDate(Date.now());
  assert.equal(await p.run(() => [...document.querySelectorAll('#navChart .axis text')].at(-1).textContent), today.slice(5).replace('-', '/'));
  await p.click('#addButton');
  assert.equal((await p.run(() => document.querySelector('#sheet form').elements.date.value)).slice(0, 10), today);
});

ui('after one visit the app opens without a connection, styles and all', async () => {
  const local = await serve();
  const p = await chrome.open(local.url, { init: seed(sampleDb(), { mode: 'down' }) });
  opened.push(p);
  await p.run(() => navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready));
  await p.until(() => Boolean(navigator.serviceWorker.controller));
  await local.close();
  await p.goto(local.url + '?from=home');
  assert.equal(await p.run(() => getComputedStyle(document.querySelector('.band')).borderTopLeftRadius), '20px');
  assert.match(await p.run(() => document.querySelector('.band').innerText), /總資產/);
  assert.ok(await p.run(() => typeof Edit === 'object' && typeof Charts === 'object'));
  await sleep(50);
});
