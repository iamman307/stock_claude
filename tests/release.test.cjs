const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Bump = require('../scripts/bump.cjs');
const { dateTicks } = require('../js/charts.js');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// scripts/bump.cjs skips tests named "release:", because the changelog is written after it runs.
test('release: every file carries the same version and the changelog describes it', () => {
  assert.match(Bump.check(), /^\d+\.\d+\.\d+$/);
});

test('bump: next versions, consistent replacement and a new changelog section', () => {
  assert.deepEqual(['patch', 'minor', 'major', '3.2.1'].map(a => Bump.nextVersion('1.4.2', a)), ['1.4.3', '1.5.0', '2.0.0', '3.2.1']);
  assert.throws(() => Bump.nextVersion('1.4.2', 'soon'), /x\.y\.z/);
  const files = Object.fromEntries(Bump.FILES.map(f => [f, read(f)]));
  const next = Bump.replaceVersion(files, '9.9.9');
  assert.equal(Bump.findVersion(next), '9.9.9');
  assert.throws(() => Bump.findVersion({ ...next, 'sw.js': files['sw.js'] }), /不一致/);
  assert.throws(() => Bump.findVersion({ ...files, 'index.html': files['index.html'].replace(/\?v=[\d.]+/, '') }), /找到 7 處/);
  const log = '# x\n\n## 1.0.0 — 2026-01-01\n- a\n';
  const added = Bump.addHeading(log, '1.1.0', '2026-02-02');
  assert.equal(Bump.topVersion(added), '1.1.0');
  assert.equal(Bump.topIsEmpty(added), true);
  assert.equal(Bump.topIsEmpty(log), false);
  assert.equal(Bump.addHeading(added, '1.1.0', '2026-02-02'), added, 'running it twice adds nothing');
});

/* ---------- service worker, run with stand-ins for the browser's cache ---------- */
function worker({ online = true, existing = {} } = {}) {
  const stores = new Map(Object.entries(existing).map(([k, v]) => [k, new Map(Object.entries(v))]));
  const base = 'https://example.test/app/', url = x => new URL(typeof x === 'string' ? x : x.url, base).href;
  const net = { online };
  const fetchLike = async req => { if (!net.online) throw new TypeError('offline'); return { ok: true, from: 'network', url: url(req) }; };
  class Request { constructor(u, o = {}) { this.url = url(u); this.method = 'GET'; this.mode = o.mode || 'no-cors'; this.cache = o.cache; } }
  const open = async name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const s = stores.get(name);
    return { addAll: async list => { for (const r of list) { assert.equal(r.cache, 'reload', 'never precache from the HTTP cache'); s.set(url(r), { ...(await fetchLike(r)), from: 'cache' }); } }, match: async r => s.get(url(r)) };
  };
  const handlers = {};
  const self = { addEventListener: (k, f) => { handlers[k] = f; }, skipWaiting: async () => {}, clients: { claim: async () => {} }, location: { origin: 'https://example.test' } };
  const ctx = vm.createContext({ self, caches: { open, keys: async () => [...stores.keys()], delete: async k => stores.delete(k) }, fetch: fetchLike, Request, URL, Response: { error: () => ({ ok: false, from: 'error' }) } });
  vm.runInContext(read('sw.js') + '\n;self.info = { ASSETS, CACHE };', ctx);
  const run = async (type, extra = {}) => { let p; handlers[type]({ waitUntil: x => { p = x; }, respondWith: x => { p = x; }, ...extra }); return p; };
  return { net, stores, info: self.info, run, get: (u, mode) => run('fetch', { request: new Request(u, { mode }) }) };
}

test('offline copy: every file index.html asks for, under exactly the same address', () => {
  const { info } = worker();
  const wanted = [...read('index.html').matchAll(/(?:src|href)="((?:js|css|assets)\/[^"]+|manifest\.webmanifest)"/g)].map(m => './' + m[1]);
  assert.ok(wanted.length >= 11);
  for (const w of wanted) assert.ok(info.ASSETS.includes(w), `${w} is missing from the offline copy`);
  for (const a of info.ASSETS) assert.ok(fs.existsSync(path.join(ROOT, a.split('?')[0])), `${a} does not exist`);
});

test('service worker: works offline right after install and leaves other apps alone', async () => {
  const w = worker({ existing: { 'finance-ledger-1.24.1': { 'https://example.test/other/': { from: 'cache' } }, 'stock-claude-v1.0.0': {} } });
  await w.run('install');
  await w.run('activate');
  assert.deepEqual([...w.stores.keys()].sort(), ['finance-ledger-1.24.1', w.info.CACHE].sort(), 'only this app\'s old version is removed');
  const js = w.info.ASSETS.find(a => a.includes('app.js'));
  assert.equal((await w.get(js)).from, 'network', 'online always asks the network first');
  w.net.online = false;
  assert.equal((await w.get('./', 'navigate')).from, 'cache');
  assert.equal((await w.get('./?from=home', 'navigate')).from, 'cache', 'any page address opens the app');
  assert.equal((await w.get(js)).from, 'cache');
  assert.equal((await w.get('./js/app.js?v=0.0.1')).from, 'error', 'a missing script is an error, never the HTML page');
});

test('chart dates are Taipei dates at even steps, and never repeat', () => {
  const t = s => Date.parse(s + 'T00:00:00+08:00');
  assert.deepEqual(dateTicks(t('2026-10-14'), t('2026-12-22')).map(x => x.text), ['10/14', '11/17', '12/22']);
  assert.deepEqual(dateTicks(t('2026-12-21'), t('2026-12-22')).map(x => x.text), ['12/21', '12/22']);
  assert.deepEqual(dateTicks(t('2026-01-01'), t('2027-12-22')).map(x => x.text), ['2026/01', '2026/12', '2027/12']);
  assert.equal(dateTicks(t('2026-12-22'), t('2026-12-22')).length, 1);
});
