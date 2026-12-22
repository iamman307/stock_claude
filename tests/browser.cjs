/*
 * A minimal driver for the installed Chrome over the DevTools protocol, so the
 * interface can be tested without installing anything. Used by ui.test.cjs.
 */
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = process.env.APP_ROOT || path.resolve(__dirname, '..');
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(p => p && fs.existsSync(p));
const unavailable = !CHROME ? 'Chrome is not installed' : typeof WebSocket === 'undefined' ? 'needs Node 22 or later' : '';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
function serve() {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, name.endsWith('/') ? name + 'index.html' : name);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  server.unref();
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => new Promise(done => { server.closeAllConnections(); server.close(done); })
  })));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-claude-ui-'));
  const proc = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--disable-background-networking', '--no-proxy-server', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(Error('Chrome did not start\n' + log)), 30000);
    proc.stderr.on('data', d => { log += d; const m = log.match(/DevTools listening on (ws:\S+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
    proc.on('exit', code => { clearTimeout(timer); reject(Error(`Chrome exited with ${code}\n${log}`)); });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(Error('cannot reach Chrome')); });
  let seq = 0;
  const waiting = new Map(), listeners = new Set();
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w.reject(Error(`${w.method}: ${m.error.message}`)); else w.resolve(m.result); return; }
    for (const f of listeners) f(m);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject, method }); ws.send(JSON.stringify({ id, method, params, sessionId })); });

  // init: JavaScript that runs before the app does, on every load.
  // context: pages sharing one see the same storage, like two windows of one browser.
  async function open(url, { init = '', width = 390, height = 844, timezone = 'Asia/Taipei', context } = {}) {
    const browserContextId = context || (await send('Target.createBrowserContext')).browserContextId;
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cdp = (method, params) => send(method, params, sessionId);
    const errors = [], dialogs = [];
    const page = { errors, dialogs, context: browserContextId, answer: true, cdp };
    listeners.add(m => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params.message); cdp('Page.handleJavaScriptDialog', { accept: page.answer }).catch(() => {}); }
    });
    await Promise.all([cdp('Page.enable'), cdp('Runtime.enable'), cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true }), cdp('Emulation.setTimezoneOverride', { timezoneId: timezone })]);
    if (init) await cdp('Page.addScriptToEvaluateOnNewDocument', { source: init });

    // Runs a function in the page and returns its (JSON) result.
    page.run = async (fn, ...args) => {
      const r = await cdp('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    page.until = async (fn, ...args) => {
      const end = Date.now() + 10000;
      for (;;) {
        let last;
        try { last = await page.run(fn, ...args); if (last) return last; } catch (e) { last = e; }
        if (Date.now() > end) throw Error(`timed out waiting for ${fn}\nlast: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
        await sleep(30);
      }
    };
    page.goto = async u => {
      await cdp('Page.navigate', { url: u });
      await page.until(() => document.readyState === 'complete' && Boolean(document.querySelector('#tabbar button')));
    };
    page.click = async selector => {
      await page.until(s => Boolean(document.querySelector(s)), selector);
      await page.run(s => { document.querySelector(s).click(); }, selector);
    };
    // Puts the real caret in a field, so typing goes through the browser's input path.
    page.focus = selector => page.run(s => { const el = document.querySelector(s); el.focus(); if (el.select) el.select(); }, selector);
    page.type = text => cdp('Input.insertText', { text });
    page.fill = (values) => page.run(v => {
      const form = document.querySelector('#sheet form');
      for (const [name, value] of Object.entries(v)) {
        const el = form.elements[name];
        if (el.type === 'checkbox') el.checked = value; else el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }, values);
    page.submit = () => page.click('#sheet button[type=submit]');
    page.close = () => send('Target.closeTarget', { targetId });
    await page.goto(url);
    return page;
  }

  // Cleaning up must never fail or hang a run whose tests all passed.
  async function close() {
    const gone = proc.exitCode === null && proc.signalCode === null ? new Promise(r => proc.once('exit', r)) : Promise.resolve();
    await Promise.race([send('Browser.close').catch(() => {}), sleep(2000)]);
    await Promise.race([gone, sleep(3000)]);
    if (proc.exitCode === null && proc.signalCode === null) { proc.kill('SIGKILL'); await Promise.race([gone, sleep(2000)]); }
    ws.close();
    proc.stderr.destroy();
    proc.unref();
    // Chrome's helpers may still be writing for a moment; a leftover temp folder is harmless.
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (_) { /* the system cleans its temp folder */ }
  }
  return { open, close };
}

module.exports = { ROOT, unavailable, serve, launch, sleep };
