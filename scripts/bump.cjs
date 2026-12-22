#!/usr/bin/env node
// 改版本號：一次改 index.html（樣式與每個 script 的 ?v=）、sw.js、js/app.js、package.json，
// 在 CHANGELOG.md 最上面插入空的段落，然後跑全部測試。
//
//   node scripts/bump.cjs 1.5.0       指定版本
//   node scripts/bump.cjs patch       1.4.0 → 1.4.1（minor → 1.5.0，major → 2.0.0）
//   node scripts/bump.cjs --check     只檢查：每個檔案的版本號一致、CHANGELOG 最上面就是這個版本
//
// 其他選項：--dry-run（只顯示會改什麼）、--no-test（不跑測試）、--date YYYY-MM-DD（預設台灣時間今天）
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const VER = String.raw`\d+\.\d+\.\d+`;

// 版本號出現的地方：一定要找得到 count 個，而且全部同一個版本，才會動手改
const SPOTS = [
  { file: 'index.html', label: 'index.html 的 ?v=', re: new RegExp(String.raw`((?:src|href)="(?:js|css)/[\w.-]+\?v=)(${VER})(")`, 'g'), count: 8 },
  { file: 'sw.js', label: 'sw.js 的 VERSION', re: new RegExp(String.raw`(const VERSION = ')(${VER})(')`, 'g'), count: 1 },
  { file: 'js/app.js', label: 'js/app.js 的 APP_VERSION', re: new RegExp(String.raw`(const APP_VERSION = ')(${VER})(')`, 'g'), count: 1 },
  { file: 'package.json', label: 'package.json 的 version', re: new RegExp(String.raw`("version": ")(${VER})(")`, 'g'), count: 1 }
];
const FILES = [...new Set(SPOTS.map(s => s.file))];

const parse = v => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null);
const cmp = (a, b) => { const x = parse(a), y = parse(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

function nextVersion(cur, arg) {
  const [ma, mi, pa] = parse(cur);
  if (arg === 'patch') return `${ma}.${mi}.${pa + 1}`;
  if (arg === 'minor') return `${ma}.${mi + 1}.0`;
  if (arg === 'major') return `${ma + 1}.0.0`;
  if (!parse(arg)) throw Error(`版本號要寫成 x.y.z 或 patch／minor／major，收到「${arg}」`);
  return arg;
}

// files: { 'index.html': 內容, … } → 目前版本；數量不對或版本不一致就丟錯
function findVersion(files) {
  const found = [], problems = [];
  for (const s of SPOTS) {
    const hits = [...(files[s.file] || '').matchAll(s.re)].map(m => m[2]);
    if (hits.length !== s.count) problems.push(`${s.label}：應該有 ${s.count} 處，找到 ${hits.length} 處`);
    for (const v of hits) found.push({ label: s.label, v });
  }
  const all = [...new Set(found.map(f => f.v))];
  if (all.length > 1) problems.push('版本號不一致：' + all.map(v => `${v}（${[...new Set(found.filter(f => f.v === v).map(f => f.label))].join('、')}）`).join('；'));
  if (problems.length) throw Error(problems.join('\n'));
  return all[0];
}

function replaceVersion(files, to) {
  const out = { ...files };
  for (const s of SPOTS) out[s.file] = out[s.file].replace(s.re, (_, a, _v, b) => a + to + b);
  return out;
}

const topVersion = log => (log.match(new RegExp(String.raw`^## (${VER}) — \d{4}-\d{2}-\d{2}`, 'm')) || [])[1];
// 最上面那段還留著 bump 插入的空項目「- 」
const topIsEmpty = log => {
  const [, first = ''] = log.split(/^## /m);
  return /^-\s*$/m.test(first);
};
function addHeading(log, version, date) {
  if (new RegExp(String.raw`^## ${version.replace(/\./g, '\\.')} — `, 'm').test(log)) return log;
  const heading = `## ${version} — ${date}\n- \n\n`;
  const at = log.search(/^## /m);
  return at < 0 ? log.trimEnd() + '\n\n' + heading.trimEnd() + '\n' : log.slice(0, at) + heading + log.slice(at);
}

const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const readAll = () => Object.fromEntries(FILES.map(f => [f, read(f)]));
const taipeiToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());

function check() {
  const cur = findVersion(readAll()), log = read('CHANGELOG.md');
  if (topVersion(log) !== cur) throw Error(`CHANGELOG 最上面是 ${topVersion(log) || '（沒有段落）'}，程式是 ${cur}`);
  if (topIsEmpty(log)) throw Error(`CHANGELOG ${cur} 那段還是空的，請寫上使用者會看到的改變`);
  return cur;
}

function main(argv) {
  const opts = { version: '', date: taipeiToday(), check: false, dryRun: false, test: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') opts.check = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--no-test') opts.test = false;
    else if (a === '--date') opts.date = argv[++i];
    else if (!a.startsWith('-') && !opts.version) opts.version = a;
    else throw Error(`看不懂的參數：${a}`);
  }
  if (opts.check) { console.log(`版本號一致：${check()}（CHANGELOG 也是）`); return 0; }
  if (!opts.version) throw Error('要給版本號，例如：node scripts/bump.cjs 1.5.0（或 patch／minor／major）');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.date || '')) throw Error(`日期要寫成 YYYY-MM-DD，收到「${opts.date}」`);

  const files = readAll(), log = read('CHANGELOG.md');
  const cur = findVersion(files), to = nextVersion(cur, opts.version);
  if (cmp(to, cur) <= 0) throw Error(`新版本 ${to} 要比現在的 ${cur} 大`);
  const next = replaceVersion(files, to), nextLog = addHeading(log, to, opts.date);
  console.log(`${cur} → ${to}（${opts.date}）`);
  for (const s of SPOTS) console.log(`  ${s.label}：${s.count} 處`);
  if (opts.dryRun) { console.log('（--dry-run：沒有寫檔）'); return 0; }
  for (const f of FILES) if (next[f] !== files[f]) fs.writeFileSync(path.join(ROOT, f), next[f]);
  if (nextLog !== log) fs.writeFileSync(path.join(ROOT, 'CHANGELOG.md'), nextLog);
  if (!opts.test) return 0;
  // CHANGELOG 還沒寫內容，版本一致性的測試這時一定不會過，所以留給推送前的 npm test
  const r = spawnSync(process.execPath, ['--test', '--test-name-pattern=^(?!release:)', ...fs.readdirSync(path.join(ROOT, 'tests')).filter(f => f.endsWith('.test.cjs')).map(f => path.join('tests', f))], { cwd: ROOT, stdio: 'inherit' });
  console.log(r.status ? '\n版本號改好了，但有測試沒過，請修好再推送。' : '\n測試通過。把 CHANGELOG.md 最上面那段的「- 」寫完，再跑一次 npm test 就可以推送。');
  return r.status || 0;
}

module.exports = { SPOTS, FILES, nextVersion, findVersion, replaceVersion, addHeading, topVersion, topIsEmpty, check, cmp };

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e) { console.error('✗ ' + e.message); process.exitCode = 1; }
}
