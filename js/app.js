/* Stock Claude — user interface. All numbers come from Core and every change to
   the data goes through Edit; this file only renders and reads forms. */
(function () {
  'use strict';
  const APP_VERSION = '1.4.1';
  const C = window.Core;
  const E = window.Edit;
  const PAGE = 50;                 // rows a long list shows at a time
  const store = window.Storage.createStore(window.localStorage);
  const $ = id => document.getElementById(id);

  let loaded = store.load();
  let db = loaded.db;
  let loadWarnings = loaded.warnings || [];
  const ui = {
    view: 'overview', perf: 'swing', holdFilter: 'all', tradeFilter: 'all', tradeQuery: '',
    tradeLimit: PAGE, eventLimit: 10, allAlerts: false,
    open: new Set(),               // disclosure sections the owner has opened
    picks: new Set(),              // pending trades ticked for settlement
    busy: false, refreshAgain: false,
    checkedAt: 0                   // when prices were last looked up
  };
  let current = null;              // the portfolio computed at the last render, in step with `db`

  /* ---------- formatting ---------- */
  const esc = v => String(v ?? '').replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
  const ok = v => typeof v === 'number' && Number.isFinite(v);
  const nf = (d = 0) => new Intl.NumberFormat('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d });
  const money = (v, d = 0) => (ok(v) ? nf(d).format(v).replace('-', '−') : '—');
  // A value that shows as zero carries neither a sign nor a colour.
  const signOf = (v, d) => (Number(Math.abs(v).toFixed(d)) === 0 ? '' : v > 0 ? '+' : '−');
  const signed = (v, d = 0) => (ok(v) ? signOf(v, d) + nf(d).format(Math.abs(v)) : '—');
  const pct = (v, d = 2) => (ok(v) ? signOf(v, d) + Math.abs(v).toFixed(d) + '%' : '—');
  const FINE = 0.005;              // smallest visible step for percentages and USDT
  const tone = (v, step = 0.5) => (!ok(v) || Math.abs(v) < step ? '' : v > 0 ? 'up' : 'down');
  const qty = v => (ok(v) ? nf(Number.isInteger(v) ? 0 : 4).format(v).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : '—');
  const day = s => (s ? s.slice(0, 10).replace(/-/g, '/') : '—');
  const dayTime = s => (s ? s.slice(0, 16).replace('T', ' ').replace(/-/g, '/') : '—');
  // In long lists the current year is left out, so a trade fits on one line.
  const listTime = s => (s && s.slice(0, 4) === C.taipeiDate(Date.now()).slice(0, 4) ? dayTime(s).slice(5) : dayTime(s));
  const short = v => (Math.abs(v) >= 1e4 ? (v / 1e4).toFixed(Math.abs(v) >= 1e5 ? 0 : 1) + '萬' : String(Math.round(v)));
  const ago = iso => {
    const t = C.time(iso); if (!ok(t)) return '未記錄';
    const m = (Date.now() - t) / 6e4;
    if (m < 60) return Math.max(1, Math.round(m)) + ' 分鐘前';
    if (m < 1440) return Math.round(m / 60) + ' 小時前';
    return Math.floor(m / 1440) + ' 天前';
  };
  const localInput = (ms = Date.now()) => C.toTaipeiIso(ms).slice(0, 16);
  const bucketName = b => C.BUCKET_LABEL[b] || b;
  const sideName = s => ({ BUY: '買進', SELL: '賣出', INIT: '期初持倉' }[s] || s);
  const MODE_LABEL = { NEUTRAL: '中性網格', LONG: '做多網格', SHORT: '做空網格', LONG_UPWARD_TRAILING: '做多網格（追高）' };
  const COLORS = { long: 'var(--c-long)', swing: 'var(--c-swing)', binance: 'var(--c-binance)', cash: 'var(--c-cash)' };

  /* ---------- icons ---------- */
  const svg = p => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const ICON = {
    overview: svg('<path d="M3 11.5 12 4l9 7.5"/><path d="M5 10v10h14V10"/><path d="M10 20v-5h4v5"/>'),
    holdings: svg('<rect x="3" y="7" width="18" height="13" rx="3"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18"/>'),
    trades: svg('<path d="m17 3 4 4-4 4"/><path d="M3 11V9a2 2 0 0 1 2-2h16"/><path d="m7 21-4-4 4-4"/><path d="M21 13v2a2 2 0 0 1-2 2H3"/>'),
    performance: svg('<path d="M4 20V11M10 20V5M16 20v-6M22 20H2"/>'),
    funds: svg('<path d="M3 9h18M5 9v9M10 9v9M14 9v9M19 9v9M2 21h20M12 3l9 5H3z"/>'),
    settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21h-4v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1-2.8-2.8.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3v-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1 2.8-2.8.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3h4v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1 2.8 2.8-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21v4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    refresh: svg('<path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4"/>'),
    close: svg('<path d="m6 6 12 12M18 6 6 18"/>'),
    critical: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/>'),
    warning: svg('<path d="M12 3 2 20h20Z"/><path d="M12 10v4M12 17v.5"/>'),
    info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5V8"/>')
  };
  const TABS = [['overview', '總覽'], ['holdings', '持倉'], ['trades', '交易'], ['performance', '績效'], ['funds', '資金']];
  const TITLES = { overview: '總覽', holdings: '持倉', trades: '交易', performance: '績效', funds: '資金', settings: '設定與備份' };

  /* ---------- persistence ---------- */
  function commit(next, reason, message) {
    try { db = store.save(next, reason); }
    catch (e) {
      if (e.code === window.Storage.CONFLICT) { syncFromStorage(); render(); }
      showError(e.message);
      return false;
    }
    // From here on the change is stored. A drawing problem must not look like a
    // failed save, or the owner would enter the same record twice.
    try { render(); } catch (e) { console.error(e); toast('已經存好，但畫面更新失敗，請重新打開 App'); return true; }
    if (message) toast(message);
    return true;
  }

  // The installed app and a browser tab share one storage. Pick up whatever the
  // other window saved before showing or changing anything.
  function syncFromStorage() {
    if (!store.changedElsewhere()) return false;
    loaded = store.load();
    db = loaded.db; loadWarnings = loaded.warnings || [];
    return true;
  }

  function recordNavQuietly(p) {
    if (store.mode !== 'normal' || !ok(p.totalAssets)) return;
    const today = C.taipeiDate(Date.now());
    const last = db.navHistory[db.navHistory.length - 1];
    if (last && last.date === today && last.totalTwd === Math.round(p.totalAssets)) return;
    try { db = store.save(C.recordNav(db, p), 'nav', { quiet: true }); } catch (_) { /* reported on the next edit */ }
  }

  /* ---------- rendering ---------- */
  function render() {
    applySettings();
    current = null;
    if (store.mode === 'recovery') { renderRecovery(); return; }
    const empty = !db.trades.length && !db.cashEvents.length && !db.bank.snapshots.length;
    if (empty) { renderWelcome(); return; }
    const p = current = C.portfolio(db);
    recordNavQuietly(p);
    renderOverview(p); renderHoldings(p); renderTrades(p); renderPerformance(p); renderFunds(p); renderSettings();
  }

  function applySettings() {
    document.documentElement.dataset.updown = db.settings.upColor === 'green' ? 'green' : 'red';
  }

  function showView(view) {
    ui.view = view;
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
    document.querySelectorAll('#tabbar button').forEach(b => b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'));
    $('viewTitle').textContent = TITLES[view];
    // Charts size themselves to their container, which is only measurable once visible.
    if (store.mode === 'normal' && (view === 'overview' || view === 'performance')) render();
    window.scrollTo({ top: 0 });
  }

  const row = ({ title, sub = '', end = '', end2 = '', cls = '', attrs = '', lead = '' }) =>
    `<li class="row ${cls}" ${attrs}>${lead}<div class="row-main"><div class="row-title">${title}</div>${sub ? `<div class="row-sub">${sub}</div>` : ''}</div>${end || end2 ? `<div class="row-end">${end}${end2}</div>` : ''}</li>`;
  const n = (v, cls = '') => `<span class="num ${cls}">${v}</span>`;
  const stat = (label, value, sub = '', cls = '') => `<div class="stat"><span>${label}</span><strong class="num ${cls}">${value}</strong>${sub ? `<small>${sub}</small>` : ''}</div>`;
  // A folded list that stays open across re-renders.
  const disclosure = (id, summary, body) => `<details class="more" data-disc="${id}"${ui.open.has(id) ? ' open' : ''}><summary>${summary}</summary>${body}</details>`;
  const moreButton = (act, shown, total) => (total > shown ? `<button class="btn btn-more" data-act="${act}">${total - shown > PAGE ? `再顯示 ${PAGE} 筆（還有 ${total - shown} 筆）` : `顯示其餘 ${total - shown} 筆`}</button>` : '');
  const section = (title, body, { action = '', note = '' } = {}) =>
    `<section class="section"><div class="section-head"><h2>${title}</h2>${action}</div>${note ? `<p class="section-note">${note}</p>` : ''}${body}</section>`;

  /* ----- overview ----- */
  function renderOverview(p) {
    const parts = p.composition;
    const known = parts.filter(x => ok(x.value) && x.value > 0);
    const total = known.reduce((s, x) => s + x.value, 0);
    const band = `
      <div class="band">
        <div class="band-label"><span>總資產</span><span>USD/TWD ${ok(p.usdTwd) ? p.usdTwd.toFixed(3) : '未設定'}</span></div>
        <div class="band-total num"><small>NT$</small>${ok(p.totalAssets) ? money(p.totalAssets) : '資料不完整'}</div>
        <div class="band-pnl">淨損益 <span class="num ${tone(p.netPnl)}">${signed(p.netPnl)}</span><span class="chip num ${tone(p.netPnl)}">${pct(p.netPct)}</span></div>
        <div class="stack" role="img" aria-label="資產組成">${known.map(x => `<span style="flex:${x.value};background:${COLORS[x.key]}"></span>`).join('')}</div>
        <div class="legend">${parts.map(x => `<div class="legend-item"><i class="swatch" style="background:${COLORS[x.key]}"></i><span>${x.label}</span><strong class="num">${ok(x.value) ? short(x.value) + (total ? ` · ${Math.round(x.value / total * 100)}%` : '') : '—'}</strong></div>`).join('')}</div>
      </div>`;
    const list = C.alerts(db, p);
    // Three is enough to act on; anything critical always shows, and folding a
    // single line away would save nothing.
    const few = Math.max(3, list.filter(a => a.level === 'critical').length);
    const canFold = list.length > few + 1;
    const shown = canFold && !ui.allAlerts ? list.slice(0, few) : list;
    const actions = { fx: ['更新', 'refresh'], quotes: ['更新', 'refresh'], bank: ['核對', 'bank'], binance: ['更新', 'binance'], backup: ['匯出', 'export'], settle: ['核銷', 'gotoTrades'], trades: ['查看', 'gotoTrades'], capital: ['查看', 'gotoFunds'], plan: ['查看', 'gotoFunds'] };
    const alertsHtml = list.length ? `<div class="alerts">${shown.map(a => {
      const act = actions[a.action];
      return `<div class="alert ${a.level}">${ICON[a.level]}<p>${esc(a.text)}</p>${act ? `<button class="btn btn-small" data-act="${act[1]}">${act[0]}</button>` : ''}</div>`;
    }).join('')}${canFold ? `<button class="btn btn-more" data-act="alerts">${ui.allAlerts ? '收合提醒' : `還有 ${list.length - few} 則提醒`}</button>` : ''}</div>` : '';

    const pnl = `<ul class="rows">
      ${row({ title: '股票已實現', end: n(signed(p.stockRealized), tone(p.stockRealized)) })}
      ${row({ title: '股票未實現', end: n(signed(p.stockUnrealized), tone(p.stockUnrealized)) })}
      ${row({ title: '股價變動', cls: 'indent', end: n(signed(p.priceEffect), tone(p.priceEffect)) })}
      ${row({ title: '匯率變動', cls: 'indent', end: n(signed(p.fxEffect), tone(p.fxEffect)) })}
      ${row({ title: '幣安', sub: p.binance.configured ? `快照 ${day(p.binance.latest.date)}` : '尚未設定', end: n(signed(p.binancePnl), tone(p.binancePnl)) })}
      ${p.incomeTwd ? row({ title: '股利／折讓／利息', end: n(signed(p.incomeTwd), tone(p.incomeTwd)) }) : ''}
      ${row({ title: '融資成本', sub: '信貸開辦費＋已付利息', end: n(p.financing ? '−' + money(p.financing) : '0', p.financing ? 'down' : '') })}
      ${row({ title: '淨損益', cls: 'total', end: n(signed(p.netPnl), tone(p.netPnl)) })}
    </ul>`;

    const accounts = `<ul class="rows">
      ${['long', 'swing'].map(b => { const x = p.byBucket[b]; return row({ lead: `<i class="dot" style="background:${COLORS[b]}"></i>`, title: bucketName(b), sub: `成本 ${money(x.costTwd)} · 可動用 ${money(x.available)}`, end: n(money(x.mktTwd)), end2: n(signed(x.unrealized), tone(x.unrealized)), cls: 'clickable', attrs: `data-act="gotoHoldings"` }); }).join('')}
      ${row({ lead: `<i class="dot" style="background:${COLORS.binance}"></i>`, title: '幣安', sub: p.binance.configured ? `淨投入 ${money(p.binance.netFunding + p.binance.laterFunding)}` : '尚未設定', end: n(money(p.binance.value)), end2: n(signed(p.binancePnl), tone(p.binancePnl)), cls: 'clickable', attrs: 'data-act="gotoFunds"' })}
      ${row({ lead: `<i class="dot" style="background:${COLORS.cash}"></i>`, title: '交割戶', sub: p.bank.configured ? `預估，含 ${p.bank.pending.length} 筆待交割` : '尚未設定', end: n(money(p.cash)), cls: 'clickable', attrs: 'data-act="gotoFunds"' })}
    </ul>`;

    // A plan with nothing left to buy has nothing to say here; it stays on the funds page.
    const planCompact = C.planStatus(db, p).filter(pl => pl.remaining > 0).map(pl => section(esc(pl.name || pl.refTicker + ' 加碼計畫'), `<ul class="rows">${row({
      title: `${esc(pl.refTicker)} 距高點 <span class="${tone(pl.drawdown, FINE)}">${pct(pl.drawdown, 1)}</span>`,
      sub: pl.ready.length ? `${pl.ready.some(t => t.reachedBy === 'time') ? '已到截止日，照計畫買' : '已到加碼點'}：${pl.ready.map(t => `${esc(t.ticker)} ${money(t.amountTwd)}`).join('、')}` : pl.next ? `下一個加碼點 −${pl.next.dropPct}%（價格 ≤ ${money(pl.next.triggerPrice, 2)}，還要再跌 ${ok(pl.next.gapPct) ? pl.next.gapPct.toFixed(1) : '—'}%）` : '',
      end: n(money(pl.price, 2)), cls: 'clickable', attrs: 'data-act="gotoFunds"'
    })}</ul>`)).join('');
    $('view-overview').innerHTML = band + alertsHtml + planCompact +
      `<div class="two-col">${section('帳戶', accounts)}${section('損益構成', pnl)}</div>` +
      section('資產走勢', '<div class="chart" id="navChart"></div>', { note: '每天自動記一筆總資產，以當天最後一次更新的數字為準' });
    Charts.lineChart($('navChart'), db.navHistory.map(x => ({ x: C.time(x.date), y: x.totalTwd, label: x.date.replace(/-/g, '/') })), {
      format: v => short(v), ariaLabel: '總資產走勢', emptyText: '從今天開始記錄，明天起就能看到走勢'
    });
  }

  /* ----- holdings ----- */
  function renderHoldings(p) {
    const filters = [['all', '全部'], ['long', '長期'], ['swing', '波段']];
    const rows = p.positions.filter(r => ui.holdFilter === 'all' || r.bucket === ui.holdFilter)
      .sort((a, b) => (b.mktTwd || 0) - (a.mktTwd || 0));
    const mkt = rows.reduce((s, r) => s + (r.priced ? r.mktTwd : 0), 0);
    const unreal = rows.reduce((s, r) => s + (r.priced ? r.unrealized : 0), 0);
    const list = rows.length ? `<ul class="rows">${rows.map(r => row({
      lead: `<i class="dot" style="background:${COLORS[r.bucket]}"></i>`,
      title: `${esc(r.ticker)}${r.name ? `<span class="muted small">${esc(r.name)}</span>` : ''}`,
      sub: `${qty(r.qty)} 股 · 均價 ${money(r.avgPrice, 2)} · 現價 ${money(r.price, 2)}${r.quoteAsOf ? ' · ' + ago(r.quoteAsOf) : ''}`,
      end: n(money(r.mktTwd)), end2: n(`${signed(r.unrealized)} (${pct(r.unrealizedPct, 1)})`, tone(r.unrealized)),
      cls: 'clickable', attrs: `data-act="position" data-key="${esc(r.bucket + '|' + r.ticker + '|' + r.currency)}"`
    })).join('')}</ul>` : '<div class="empty">目前沒有持倉</div>';
    $('view-holdings').innerHTML = `
      <div class="segmented" role="group" aria-label="篩選帳戶">${filters.map(([k, l]) => `<button data-hold="${k}" aria-pressed="${ui.holdFilter === k}">${l}</button>`).join('')}</div>
      ${section('持倉', `<div class="stats">${stat('市值', money(mkt))}${stat('未實現', signed(unreal), '', tone(unreal))}</div>` + list, {
        action: `<button class="btn btn-small" data-act="quote">手動報價</button>`,
        note: '點一檔看股價與匯率各貢獻多少'
      })}`;
  }

  function openPosition(key) {
    const p = current || C.portfolio(db);
    const r = p.positions.find(x => [x.bucket, x.ticker, x.currency].join('|') === key);
    if (!r) return;
    const trades = db.trades.filter(t => t.ticker === r.ticker && t.bucket === r.bucket).sort((a, b) => C.time(b.date) - C.time(a.date));
    const body = `<ul class="rows">
      ${row({ title: '持有', end: n(qty(r.qty) + ' 股') })}
      ${row({ title: '成本', sub: r.currency === 'USD' ? `平均匯率 ${money(r.avgFx, 3)}` : '', end: n(money(r.costTwd)), end2: r.currency === 'USD' ? n(money(r.costBase, 2) + ' USD') : '' })}
      ${row({ title: '市值', sub: r.quoteAsOf ? `報價 ${dayTime(r.quoteAsOf)}（${esc(r.quoteSource)}）` : '沒有報價', end: n(money(r.mktTwd)) })}
      ${row({ title: '未實現', cls: 'total', end: n(signed(r.unrealized), tone(r.unrealized)), end2: n(pct(r.unrealizedPct), tone(r.unrealized)) })}
      ${r.currency === 'USD' ? row({ title: '股價變動', cls: 'indent', end: n(signed(r.priceEffect), tone(r.priceEffect)) }) + row({ title: '匯率變動', cls: 'indent', end: n(signed(r.fxEffect), tone(r.fxEffect)) }) : ''}
    </ul>
    <h3 class="small muted" style="margin:14px 0 0">交易紀錄（點一筆可以修改）</h3>
    <ul class="rows flush">${trades.map(t => row({ title: `${sideName(t.side)} ${qty(t.qty)} 股 @ ${money(t.price, 2)}`, sub: dayTime(t.date), end: n(money(C.tradeTwd(t))), cls: 'clickable', attrs: `data-act="trade" data-id="${esc(t.id)}"` })).join('')}</ul>`;
    openSheet({ title: `${r.ticker} ${r.name || ''}`, body, submitLabel: '' });
  }

  /* ----- trades ----- */
  // The search box is created once and never rebuilt: replacing it while someone is
  // typing would break Chinese input methods in the middle of a character.
  function renderTrades(p) {
    if (!$('tradeList')) {
      $('view-trades').innerHTML = `<div id="tradePending"></div>
        <div class="toolbar"><input class="search" id="tradeSearch" type="search" placeholder="搜尋代號或名稱" aria-label="搜尋交易" autocomplete="off"><button class="btn btn-primary" data-act="addTrade">${ICON.plus.replace('<svg', '<svg width="18" height="18"')}記一筆</button></div>
        <div id="tradeFilter"></div>
        <div id="tradeList"></div>`;
      const search = $('tradeSearch');
      search.value = ui.tradeQuery;
      search.oninput = () => { ui.tradeQuery = search.value; ui.tradeLimit = PAGE; renderTradeList(current || C.portfolio(db)); };
    }
    renderPending(p);
    renderTradeList(p);
  }

  function renderPending(p) {
    const pending = p.bank.pending;
    const ids = new Set(pending.map(x => x.id));
    for (const id of ui.picks) if (!ids.has(id)) ui.picks.delete(id);
    $('tradePending').innerHTML = pending.length ? section('待交割', `<ul class="rows">${pending.map(x => row({
      lead: `<input type="checkbox" class="settle-pick" value="${esc(x.id)}" aria-label="選取 ${esc(x.ticker)}"${ui.picks.has(x.id) ? ' checked' : ''}>`,
      title: `${esc(x.ticker)} ${sideName(x.side)} ${qty(x.trade.qty)} 股`,
      sub: `${listTime(x.date)} · ${x.trade.currency === 'USD' ? '暫估匯率 ' + money(x.trade.fx, 3) : '台股'}`,
      end: n(signed(x.amount), tone(x.amount))
    })).join('')}</ul><div class="btn-row pad"><button class="btn btn-primary" data-act="settle" id="settleButton"></button></div>`, {
      note: '銀行扣款或入帳後，勾選同一天交割的交易，輸入一次實際金額即可'
    }) : '';
    if (!pending.length) return;
    const label = () => {
      $('settleButton').disabled = !ui.picks.size;
      $('settleButton').textContent = ui.picks.size ? `核銷選取的 ${ui.picks.size} 筆` : '核銷選取項目';
    };
    label();
    document.querySelectorAll('.settle-pick').forEach(cb => { cb.onchange = () => { ui.picks[cb.checked ? 'add' : 'delete'](cb.value); label(); }; });
  }

  function renderTradeList(p) {
    const filters = [['all', '全部'], ['long', '長期'], ['swing', '波段']];
    $('tradeFilter').innerHTML = `<div class="segmented" role="group" aria-label="篩選帳戶">${filters.map(([k, l]) => `<button data-tfilter="${k}" aria-pressed="${ui.tradeFilter === k}">${l}</button>`).join('')}</div>`;
    // Half-typed Zhuyin symbols are not part of any name yet.
    const q = ui.tradeQuery.replace(/[\u3105-\u312f\u02ca\u02c7\u02cb\u02d9]/g, '').trim().toUpperCase();
    const realizedById = new Map(p.realized.map(r => [r.id, r.pnlTwd]));
    const list = db.trades
      .filter(t => (ui.tradeFilter === 'all' || t.bucket === ui.tradeFilter) && (!q || t.ticker.includes(q) || t.name.toUpperCase().includes(q)))
      .sort((a, b) => C.time(b.date) - C.time(a.date));
    const listHtml = list.length ? `<ul class="rows">${list.slice(0, ui.tradeLimit).map(t => {
      const pnl = realizedById.get(t.id);
      return row({
        lead: `<i class="dot" style="background:${COLORS[t.bucket]}"></i>`,
        title: `${esc(t.ticker)} <span class="tag">${sideName(t.side)}</span>${t._invalid ? `<span class="tag bad">資料有誤</span>` : ''}${!t.settledAt && t.side !== 'INIT' ? '<span class="tag">待交割</span>' : ''}`,
        sub: `${listTime(t.date)} · ${qty(t.qty)} 股 @ ${money(t.price, 2)} ${t.currency}`,
        end: n(money(C.tradeTwd(t))), end2: ok(pnl) ? n(signed(pnl), tone(pnl)) : '',
        cls: 'clickable', attrs: `data-act="trade" data-id="${esc(t.id)}"`
      });
    }).join('')}</ul>${moreButton('moreTrades', ui.tradeLimit, list.length)}` : '<div class="empty">沒有符合的交易</div>';
    $('tradeList').innerHTML = section(`交易紀錄（${list.length}）`, listHtml, { note: '點一筆可以查看、修改、取消核銷或刪除' });
  }

  function openTrade(id) {
    const t = db.trades.find(x => x.id === id);
    if (!t) return;
    const plan = (db.plans || []).find(pl => pl.tranches.some(x => x.tradeId === id));
    const tranche = plan && plan.tranches.find(x => x.tradeId === id);
    const body = `<ul class="rows flush">
      ${row({ title: '帳戶', end: n(bucketName(t.bucket)) })}
      ${row({ title: '成交時間', end: n(dayTime(t.date)) })}
      ${row({ title: '數量 × 價格', end: n(`${qty(t.qty)} × ${money(t.price, 4)} ${t.currency}`) })}
      ${row({ title: '手續費＋稅', end: n(money(t.fee + t.tax, 2) + ' ' + t.currency) })}
      ${t.currency === 'USD' ? row({ title: '匯率', sub: t.fxStatus === 'estimate' ? '暫估，交割後回填' : '實際交割匯率', end: n(money(t.fx, 4)) }) : ''}
      ${row({ title: '台幣金額', end: n(money(C.tradeTwd(t))) })}
      ${row({ title: '交割', end: n(t.settledAt ? dayTime(t.settledAt) : t.side === 'INIT' ? '不需交割' : '待交割') })}
      ${ok(t.stop) ? row({ title: '停損價', end: n(money(t.stop, 2)) }) : ''}
      ${plan ? row({ title: '加碼計畫', sub: esc(plan.name), end: n(tranche.dropPct ? `−${tranche.dropPct}%` : '現在') }) : ''}
      ${t._invalid ? row({ title: '資料問題', end: n(esc(t._invalid), 'over') }) : ''}
      ${t.note ? row({ title: '備註', sub: esc(t.note) }) : ''}
    </ul>`;
    openSheet({
      title: `${t.ticker} ${sideName(t.side)}`, body, submitLabel: '',
      buttons: [
        { label: '刪除', cls: 'btn-danger', run: () => deleteTrade(t) },
        ...(t.settledAt && t.side !== 'INIT' ? [{ label: '取消核銷', run: () => undoSettlement(t) }] : []),
        { label: '編輯', cls: 'btn-primary', run: () => { openTradeForm(id); return false; } }
      ]
    });
  }

  function deleteTrade(t) {
    const { db: next, reopened } = E.removeTrade(db, t.id);
    if (!confirm(`確定刪除 ${t.ticker} ${sideName(t.side)} ${qty(t.qty)} 股？${reopened.length ? `「${reopened.join('、')}」裡對應的加碼點會變回還沒買。` : ''}刪除前的版本會保留在設定裡的「還原紀錄」。`)) return false;
    return commit(next, `刪除 ${t.ticker} 交易`, '交易已刪除');
  }

  function undoSettlement(t) {
    const { db: next, ids } = E.unsettle(db, t.id);
    const batch = ids.map(id => db.trades.find(x => x.id === id));
    const anchor = C.bankSummary(db).anchor;
    const inside = anchor && C.time(t.settledAt) <= C.time(anchor.date);
    const ask = (batch.length > 1 ? `這 ${batch.length} 筆是同一批核銷${t.currency === 'USD' ? '、共用一個匯率' : ''}，會一起變回待交割：\n${batch.map(x => `${x.ticker} ${sideName(x.side)} ${qty(x.qty)} 股`).join('、')}` : '這筆會變回待交割，之後到交易頁重新核銷。')
      + (inside ? `\n\n注意：上次核對的餘額已經包含這筆錢，重新核銷時銀行日期請維持 ${day(t.settledAt)}，才不會重複計算。` : '');
    if (!confirm(ask + '\n\n確定取消核銷？')) return false;
    ui.picks = new Set(ids);
    return commit(next, `取消核銷 ${ids.length} 筆`, `已取消核銷 ${ids.length} 筆，請到交易頁重新核銷`);
  }

  /* ----- performance ----- */
  function renderPerformance(p) {
    const tabs = [['swing', '波段'], ['long', '長期'], ['binance', '幣安']];
    let body = '';
    if (ui.perf === 'swing') {
      const s = p.swingStats;
      body = section('交易品質', `<div class="stats">
          ${stat('完整交易', s.count + ' 筆', `${s.wins} 勝 ${s.losses} 敗`)}
          ${stat('勝率', ok(s.winRate) ? s.winRate.toFixed(1) + '%' : '—')}
          ${stat('平均獲利', pct(s.avgWinPct), '獲利交易', 'up')}
          ${stat('平均虧損', ok(s.avgLossPct) ? '−' + s.avgLossPct.toFixed(2) + '%' : '—', '虧損交易', 'down')}
          ${stat('盈虧比 Payoff', ok(s.payoff) ? s.payoff.toFixed(2) : '—', '平均獲利 ÷ 平均虧損')}
          ${stat('期望值', pct(s.expectancyPct), `每筆約 ${signed(s.expectancyTwd)} 元`, tone(s.expectancyPct, FINE))}
          ${stat('獲利因子', ok(s.profitFactor) ? s.profitFactor.toFixed(2) : '—', '總獲利 ÷ 總虧損', s.profitFactor >= 1 ? 'up' : 'down')}
          ${stat('最大回撤', signed(s.maxDrawdown), `最多 ${s.maxWinStreak} 連勝 · ${s.maxLossStreak} 連敗`, s.maxDrawdown < 0 ? 'down' : '')}
          ${stat('平均持有', ok(s.avgHoldDays) ? s.avgHoldDays.toFixed(1) + ' 天' : '—')}
          ${stat('平均 R', ok(s.avgR) ? s.avgR.toFixed(2) + 'R' : '—', s.rCount ? `${s.rCount} 筆有停損` : '進場時填停損就能計算')}
        </div>`, { note: '只計算完整平倉的波段交易；勝負與比率都以台幣損益為準，匯率不會讓同一筆交易在不同指標裡一勝一敗' }) +
        section('已實現損益累積', '<div class="chart" id="swingChart"></div>', { note: '回撤就是這條線從高點往下掉的幅度' }) +
        section('完整交易', p.roundTrips.filter(t => t.bucket === 'swing').length ? `<ul class="rows">${p.roundTrips.filter(t => t.bucket === 'swing').sort((a, b) => C.time(b.close) - C.time(a.close)).map(t => row({
          title: esc(t.ticker), sub: `${day(t.open)} → ${day(t.close)} · ${t.holdDays.toFixed(1)} 天${ok(t.rMultiple) ? ` · ${t.rMultiple.toFixed(2)}R` : ''}`,
          end: n(signed(t.realizedTwd), tone(t.realizedTwd)), end2: n(pct(t.returnPct), tone(t.realizedTwd))
        })).join('')}</ul>` : '<div class="empty">還沒有完整平倉的交易</div>');
    } else if (ui.perf === 'long') {
      const b = p.byBucket.long, r = b.returns;
      const trips = p.roundTrips.filter(t => t.bucket === 'long');
      body = section('長期報酬', `<div class="stats">
          ${stat('市值', money(b.mktTwd))}
          ${stat('成本', money(b.costTwd))}
          ${stat('未實現', signed(b.unrealized), `股價 ${signed(b.priceEffect)} · 匯率 ${signed(b.fxEffect)}`, tone(b.unrealized))}
          ${stat('已實現', signed(b.realizedTwd), '', tone(b.realizedTwd))}
          ${stat('資金加權報酬', ok(r.period) ? pct(r.period * 100) : '—', ok(r.days) ? `過去 ${Math.round(r.days)} 天` : '', tone(r.period * 100, FINE))}
          ${stat('年化（XIRR）', r.showAnnual ? pct(r.annual * 100) : '累積中', r.showAnnual ? '' : '滿 90 天才顯示，期間太短年化會失真', r.showAnnual ? tone(r.annual * 100, FINE) : '')}
        </div>`, { note: '資金加權報酬會考慮每次加碼的時間與金額，比「損益 ÷ 成本」更能反映分批買進的真實表現' }) +
        section('各檔貢獻', `<ul class="rows">${b.rows.sort((x, y) => (y.unrealized || 0) - (x.unrealized || 0)).map(x => row({
          lead: `<i class="dot" style="background:${COLORS.long}"></i>`, title: esc(x.ticker), sub: `成本 ${money(x.costTwd)} · 市值 ${money(x.mktTwd)}`,
          end: n(signed(x.unrealized), tone(x.unrealized)), end2: n(pct(x.unrealizedPct, 1), tone(x.unrealized))
        })).join('') || '<li class="empty">沒有長期持倉</li>'}${trips.map(t => row({ title: `${esc(t.ticker)}（已出清）`, sub: `${day(t.open)} → ${day(t.close)}`, end: n(signed(t.realizedTwd), tone(t.realizedTwd)) })).join('')}</ul>`) +
        loanSection(p);
    } else {
      const bn = p.binance, s = p.strategy;
      body = section('幣安損益', `<div class="stats">
          ${stat('最新總資產', money(bn.latest ? bn.latest.totalTwd : NaN), bn.latest ? `快照 ${day(bn.latest.date)}（${ago(bn.latest.date)}）` : '尚未設定')}
          ${stat('快照前淨投入', money(bn.netFunding), bn.hasEstimate ? '含以匯率估算的項目' : '')}
          ${stat('損益', signed(bn.pnl), '最新總資產 − 快照前淨投入', tone(bn.pnl))}
          ${stat('報酬率', ok(bn.pnl) && bn.netFunding > 0 ? pct(bn.pnl / bn.netFunding * 100) : '—', '', tone(bn.pnl))}
        </div>`, { note: bn.later.length ? `快照之後又轉入 ${money(bn.laterFunding)} 元，要等下一次快照才能算進損益` : '' }) +
        section('策略紀錄（USDT）', `<div class="stats">
          ${stat('策略數', s.count + ' 個')}
          ${stat('合計', signed(s.totalUsdt, 2) + ' U', '', tone(s.totalUsdt, FINE))}
          ${stat('勝率', ok(s.winRate) ? s.winRate.toFixed(1) + '%' : '—')}
          ${stat('獲利因子', ok(s.profitFactor) ? s.profitFactor.toFixed(2) : '—')}
        </div><ul class="rows">${db.binance.strategies.slice().sort((a, b) => C.time(b.close) - C.time(a.close)).map(x => row({
          title: esc(x.name), sub: `${day(x.open)} → ${day(x.close)}${x.mode ? ' · ' + esc(MODE_LABEL[x.mode] || x.mode) : ''}`,
          end: n(signed(x.pnlUsdt, 2) + ' U', tone(x.pnlUsdt, FINE)), end2: ok(x.returnPct) ? n(pct(x.returnPct), tone(x.pnlUsdt, FINE)) : '',
          cls: 'clickable', attrs: `data-act="strategyEdit" data-id="${esc(x.id)}"`
        })).join('')}</ul>`, { action: '<button class="btn btn-small" data-act="strategy">新增策略</button>', note: '策略損益已經包含在幣安總資產裡，這裡只用來檢討策略，不會重複計入。點一筆可以修改或刪除' });
    }
    $('view-performance').innerHTML = `<div class="segmented" role="group" aria-label="績效類別">${tabs.map(([k, l]) => `<button data-perf="${k}" aria-pressed="${ui.perf === k}">${l}</button>`).join('')}</div>` + body;
    if (ui.perf === 'swing') {
      const curve = [{ x: C.time(p.swingStats.curve[0]?.date) - 864e5, y: 0, label: '起點' }, ...p.swingStats.curve.map(c => ({ x: C.time(c.date), y: c.value, label: `${day(c.date)} ${c.ticker} ${signed(c.pnl)}` }))];
      Charts.lineChart($('swingChart'), p.swingStats.curve.length ? curve : [], { format: v => short(v), zeroLine: true, stepped: true, ariaLabel: '波段已實現損益累積', emptyText: '還沒有完整平倉的交易' });
    }
  }

  function loanSection(p) {
    const L = db.loan;
    if (!L.principal) return '';
    const sch = p.loan;
    const covered = ok(p.grossPnl) ? p.grossPnl - p.financing : NaN;
    const action = '<button class="btn btn-small" data-act="loan">編輯</button>';
    if (!sch) {
      const outstanding = L.principal - L.principalRepaid;
      return section('信貸成本', `<ul class="rows">
        ${row({ title: '信貸本金', sub: `已還 ${money(L.principalRepaid)}`, end: n(money(outstanding)) })}
        ${row({ title: '已付成本', sub: `開辦費 ${money(L.fee)} ＋ 利息 ${money(L.interestPaid)}（手動）`, end: n('−' + money(p.financing), 'down') })}
        ${row({ title: '投資損益扣掉成本', cls: 'total', end: n(signed(covered), tone(covered)) })}
      </ul>`, { note: '填入年利率、期數和撥款日，就會每月自動計算利息與本金', action });
    }
    const pool = p.invested;
    const hurdle = pool > 0 ? sch.interestNext12 / pool * 100 : NaN;
    return section('信貸成本', `<ul class="rows">
      ${row({ title: '剩餘本金', sub: `原始 ${money(L.principal)} · 已還 ${sch.paidCount} 期共 ${money(sch.principalPaid)}`, end: n(money(sch.outstanding)) })}
      ${row({ title: '已付成本', sub: `開辦費 ${money(L.fee)} ＋ 利息 ${money(sch.interestPaid)}`, end: n('−' + money(p.financing), 'down') })}
      ${sch.next ? row({ title: '下一期', sub: `${day(sch.next.date)} · 本金 ${money(sch.next.principal)} ＋ 利息 ${money(sch.next.interest)}`, end: n(money(sch.next.payment)) }) : ''}
      ${row({ title: '未來 12 個月利息', sub: ok(hurdle) ? `投資池年報酬要超過 ${hurdle.toFixed(2)}% 才打平` : '', end: n(money(sch.interestNext12)) })}
      ${row({ title: '投資損益扣掉成本', cls: 'total', end: n(signed(covered), tone(covered)) })}
    </ul>`, { note: `年利率 ${L.apr}%、${L.termMonths} 期、每月 ${money(sch.payment)}；利息每月自動計入，和銀行攤還表同算法`, action });
  }

  /* ----- funds ----- */
  function renderFunds(p) {
    const b = p.bank;
    const bankHtml = b.configured ? `<ul class="rows">
        ${row({ title: '上次核對餘額', sub: `${dayTime(b.anchor.date)}（${ago(b.anchor.date)}）`, end: n(money(b.anchor.balance)) })}
        ${b.flows.map(f => row({ title: esc(f.label), cls: 'indent', sub: dayTime(f.date), end: n(signed(f.amount), tone(f.amount)) })).join('')}
        ${row({ title: '目前應有餘額', cls: 'total', end: n(money(b.expected)) })}
        ${b.pending.length ? row({ title: `待交割 ${b.pending.length} 筆`, sub: '暫估金額', end: n(signed(b.pendingTotal), tone(b.pendingTotal)) }) : ''}
        ${row({ title: '交割後預估', end: n(money(b.afterPending)) })}
        ${row({ title: '圈存', sub: '上次核對時', end: n(money(b.anchor.reserved)) })}
      </ul>${snapshotList('bank', '核對紀錄', db.bank.snapshots, s => s.balance)}` : '<div class="empty">還沒有輸入交割戶餘額</div>';
    const bn = p.binance;
    const binanceHtml = `<ul class="rows">
        ${row({ title: '最新總資產', sub: bn.latest ? `${dayTime(bn.latest.date)}（${ago(bn.latest.date)}）` : '尚未設定', end: n(money(bn.latest ? bn.latest.totalTwd : NaN)) })}
        ${bn.later.length ? row({ title: '快照後轉入', cls: 'indent', end: n(signed(bn.laterFunding), tone(bn.laterFunding)) }) : ''}
        ${row({ title: '目前估值', cls: 'total', end: n(money(bn.value)) })}
        ${Object.entries(bn.bySource).map(([k, v]) => row({ title: `投入：${C.SOURCE_LABEL[k] || k}`, cls: 'indent', end: n(money(v)) })).join('')}
        ${bn.withdrawn ? row({ title: '已經提領回來', cls: 'indent', end: n(money(-bn.withdrawn)) }) : ''}
        ${row({ title: '損益', end: n(signed(bn.pnl), tone(bn.pnl)) })}
      </ul>${snapshotList('binance', '總資產紀錄', db.binance.snapshots, s => s.totalTwd)}`;
    const capHtml = `<ul class="rows">${['long', 'swing'].map(k => {
      const x = p.byBucket[k];
      return row({ lead: `<i class="dot" style="background:${COLORS[k]}"></i>`, title: bucketName(k) + '本金', sub: `持倉成本 ${money(x.costTwd)} · 已實現 ${signed(x.realizedTwd)}`, end: n(money(x.capital)), end2: n('可動用 ' + money(x.available), x.available < 0 ? 'down' : '') });
    }).join('')}
      ${row({ title: '保留資金（不投入）', sub: `信貸扣款 ${money(db.reserve.loanPayment)} · 緊急預備金 ${money(db.reserve.emergency)}`, end: n(money(db.reserve.loanPayment + db.reserve.emergency)), cls: 'clickable', attrs: 'data-act="reserve"' })}
      ${row({ title: '資金來源', sub: `${db.sources.asOf ? day(db.sources.asOf) + ' · ' : ''}信貸 ${money(db.sources.loan)} · 自有 ${money(db.sources.self)} · 家人 ${money(db.sources.family)}`, cls: 'clickable', attrs: 'data-act="reserve"' })}
    </ul>`;
    const events = db.cashEvents.slice().sort((a, b2) => C.time(b2.date) - C.time(a.date));
    const evHtml = events.length ? `<ul class="rows">${events.slice(0, ui.eventLimit).map(e => row({
      title: `${C.EVENT_LABEL[e.type] || '未知'}${e._invalid ? '<span class="tag bad">資料有誤</span>' : ''}${e.bucket ? `<span class="tag">${bucketName(e.bucket)}</span>` : ''}${e.source ? `<span class="tag">${C.SOURCE_LABEL[e.source]}</span>` : ''}${e.estimated ? '<span class="tag">估算</span>' : ''}`,
      sub: `${day(e.date)}${e.note ? ' · ' + esc(e.note) : ''}`, end: n(money(e.amountTwd)), cls: 'clickable', attrs: `data-act="event" data-id="${esc(e.id)}"`
    })).join('')}</ul>${moreButton('moreEvents', ui.eventLimit, events.length)}` : '<div class="empty">還沒有資金紀錄</div>';

    $('view-funds').innerHTML = planCards(p) +
      `<div class="two-col">` +
      section('交割戶', bankHtml, { action: '<button class="btn btn-small btn-primary" data-act="bank">核對餘額</button>', note: '餘額 = 上次核對 ＋ 之後的交割與轉帳；核對時有差額會直接告訴你差多少' }) +
      section('幣安', binanceHtml, { action: '<button class="btn btn-small btn-primary" data-act="binance">更新總資產</button>', note: '損益 = 最新總資產 − 快照當時以前的淨投入' }) +
      `</div>` +
      section('配置本金', capHtml, { action: '<button class="btn btn-small" data-act="cashEvent">記錄資金</button>', note: '可動用 = 本金 − 持倉成本 ＋ 已實現；轉入幣安的錢從波段本金扣除。點保留資金或資金來源可以修改' }) +
      loanSection(p) +
      section(`資金紀錄（${events.length}）`, evHtml, { note: '點一筆可以查看、修改或刪除' });
  }

  function snapshotList(account, title, snapshots, amount) {
    if (!snapshots.length) return '';
    const rows = [...snapshots].sort((a, b) => C.time(b.date) - C.time(a.date)).map((s, i) => row({
      title: `${dayTime(s.date)}${i ? '' : '<span class="tag">目前使用</span>'}`, sub: esc(s.note), end: n(money(amount(s))),
      cls: 'clickable', attrs: `data-act="${account}Edit" data-id="${esc(s.id)}"`
    })).join('');
    return disclosure(account + '-snapshots', `${title}（${snapshots.length}）`, `<ul class="rows">${rows}</ul>`);
  }

  function planCards(p) {
    const list = C.planStatus(db, p);
    if (!list.length) return section('加碼計畫', '<div class="empty">事先寫好「跌多少、買什麼、買多少」，到了加碼點會提醒你</div>', { action: '<button class="btn btn-small btn-primary" data-act="plan">建立計畫</button>' });
    const card = (pl, note) => {
      const head = row({
        title: `${esc(pl.refTicker)} ${money(pl.price, 2)}`,
        sub: (pl.high ? `近期高點 ${money(pl.high, 2)}${pl.highAt ? '（' + day(pl.highAt) + '）' : ''} · 高點會隨報價自動更新` : '還沒有高點，請到編輯填入')
          + (pl.deadline ? `<br>截止日 ${esc(pl.deadline.replace(/-/g, '/'))}${pl.remaining > 0 ? (pl.expired ? ` · 已過，沒跌到的每 ${pl.everyMonths} 個月買一批` : ` · 還有 ${pl.daysLeft} 天`) : ''}` : '<br>沒有截止日：一直沒跌到就一直不買'),
        end: n(pct(pl.drawdown, 1), tone(pl.drawdown, FINE)), end2: n('距高點')
      });
      const tr = pl.tranches.map(t => row({
        lead: `<span class="tag" style="min-width:46px;text-align:center">${t.dropPct ? '−' + t.dropPct + '%' : '現在'}</span>`,
        title: `${esc(t.ticker)} ${money(t.amountTwd)}`,
        sub: t.done ? `已執行 ${day(t.doneAt)}` : t.reachedBy === 'time' ? `沒跌到觸發價 ${money(t.triggerPrice, 2)}，${esc(t.dueDate.slice(5).replace('-', '/'))} 起照計畫買` : `觸發價 ≤ ${money(t.triggerPrice, 2)}${!t.reached && ok(t.gapPct) ? ` · 還要再跌 ${t.gapPct.toFixed(1)}%` : ''}${!t.reached && t.dueDate ? ` · 沒跌到的話 ${esc(t.dueDate.slice(5).replace('-', '/'))} 起照買` : ''}${t.breaches && t.breaches.length ? ` · 會超過「${esc(t.breaches.join('、'))}」上限` : ''}`,
        end: t.done ? `<button class="btn btn-small" data-act="planUndo" data-plan="${esc(pl.id)}" data-tranche="${esc(t.id)}">取消</button>`
          : t.reached ? `<button class="btn btn-small btn-primary" data-act="planDone" data-plan="${esc(pl.id)}" data-tranche="${esc(t.id)}">已買進</button>` : n('未到', 'muted')
      })).join('');
      const lim = pl.limits.map(l => row({ title: `上限：${esc(l.name || l.tickers.join('、'))}`, sub: `${esc(l.tickers.join('、'))} · 不超過投資池 ${l.maxPct}%`, end: n(ok(l.pct) ? l.pct.toFixed(1) + '%' : '—', l.over ? 'over' : ''), end2: l.over ? n('超過上限', 'over small') : '' })).join('');
      const foot = row({ title: '尚未執行的計畫金額', sub: ok(pl.cash) ? `交割戶交割後預估 ${money(pl.cash)}` : '', end: n(money(pl.remaining), ok(pl.cash) && pl.remaining > pl.cash ? 'over' : ''), cls: 'total' });
      return section(esc(pl.name), `<ul class="rows">${head}${tr}${lim}${foot}</ul>`, { action: `<button class="btn btn-small" data-act="plan" data-plan="${esc(pl.id)}">編輯</button>`, note });
    };
    const active = list.filter(pl => pl.remaining > 0), finished = list.filter(pl => !(pl.remaining > 0));
    return active.map((pl, i) => card(pl, i ? '' : '到了加碼點會在總覽提醒；按「已買進」可以順便記一筆交易')).join('') +
      (finished.length ? disclosure('plans-done', `已經買完的計畫（${finished.length}）`, finished.map(pl => card(pl, '')).join('')) : '') +
      `<div class="btn-row" style="margin:-4px 0 14px"><button class="btn" data-act="planNew">${ICON.plus.replace('<svg', '<svg width="18" height="18"')}新增另一個計畫</button></div>`;
  }

  function openPlan(id, blank = false) {
    const existing = (db.plans || []).find(x => x.id === id);
    const q = db.quotes.QQQM;
    const pl = existing || (blank ? { name: '', refTicker: '', high: '', tranches: [], limits: [] } : {
      name: 'QQQM 回調加碼', refTicker: 'QQQM', high: q ? q.price : '',
      tranches: [[0, 'QQQM', 100000], [10, 'QQQM', 100000], [15, 'QQQM', 100000], [20, 'QQQM', 100000], [25, 'QLD', 100000]].map(([d, t, a]) => ({ dropPct: d, ticker: t, amountTwd: a })),
      limits: [{ name: 'QLD 槓桿 ETF', tickers: ['QLD'], maxPct: 10 }, { name: '半導體個股', tickers: ['AVGO', 'SNDK', 'MU'], maxPct: 40 }]
    });
    const T = [...pl.tranches]; while (T.length < 6) T.push({ dropPct: '', ticker: '', amountTwd: '' });
    const Lm = [...pl.limits]; while (Lm.length < 3) Lm.push({ name: '', tickers: [], maxPct: '' });
    const trRows = T.map((t, i) => `<div class="field"><label for="f-d${i}">跌幅 %</label><input id="f-d${i}" name="d${i}" type="number" step="any" inputmode="decimal" value="${esc(t.dropPct)}" placeholder="0＝現在"></div>
      <div class="field"><label for="f-t${i}">標的</label><input id="f-t${i}" name="t${i}" type="text" autocapitalize="characters" value="${esc(t.ticker)}" placeholder="QQQM"></div>
      <div class="field full"><label for="f-a${i}">金額（台幣）</label><input id="f-a${i}" name="a${i}" type="number" step="1" inputmode="numeric" value="${esc(t.amountTwd)}"${t.doneAt ? ' data-done="' + esc(t.doneAt) + '"' : ''}></div>`).join('<hr class="full" style="border:0;border-top:1px solid var(--rule);margin:2px 0">');
    const limRows = Lm.map((l, i) => `<div class="field"><label for="f-ln${i}">上限名稱</label><input id="f-ln${i}" name="ln${i}" type="text" value="${esc(l.name)}"></div>
      <div class="field"><label for="f-lp${i}">最多佔 %</label><input id="f-lp${i}" name="lp${i}" type="number" step="any" value="${esc(l.maxPct)}"></div>
      <div class="field full"><label for="f-lt${i}">包含的代號（用逗號分開）</label><input id="f-lt${i}" name="lt${i}" type="text" autocapitalize="characters" value="${esc(l.tickers.join(', '))}"></div>`).join('');
    openSheet({
      title: existing ? '編輯加碼計畫' : '建立加碼計畫', submitLabel: '儲存計畫',
      body: `<div class="form-grid">
        ${field('pname', '計畫名稱', { type: 'text', value: pl.name, full: true })}
        ${field('ref', '用哪一檔判斷跌幅', { type: 'text', value: pl.refTicker, attrs: 'autocapitalize="characters"', hint: 'QQQM 等同那斯達克 100' })}
        ${field('high', '近期最高價', { value: pl.high ?? '', hint: '填 52 週或近期高點；之後報價創高會自動更新' })}
        ${field('deadline', '截止日（可不填）', { type: 'date', value: pl.deadline || '', hint: '到這天還沒跌到的加碼點，改成分批照買' })}
        ${field('every', '到期後每幾個月買一批', { value: pl.everyMonths || 1, attrs: 'inputmode="numeric" min="1" step="1"', hint: '1＝每個月解鎖一個加碼點' })}
        <p class="section-note full" style="padding:0;margin-top:6px">加碼點（跌幅相對高點；0 代表現在就買）</p>
        ${trRows}
        <p class="section-note full" style="padding:0;margin-top:6px">集中度上限（佔整個投資池的比例，超過會提醒）</p>
        ${limRows}
      </div>`,
      buttons: existing ? [{ label: '刪除計畫', cls: 'btn-danger', run: () => {
        if (!confirm('確定刪除這個加碼計畫？')) return false;
        const next = C.clone(db); next.plans = next.plans.filter(x => x.id !== id);
        return commit(next, '刪除加碼計畫', '計畫已刪除');
      } }] : [],
      onSubmit: form => {
        const tranches = T.map((t, i) => ({ id: t.id, dropPct: numVal(form, 'd' + i), ticker: val(form, 't' + i), amountTwd: numVal(form, 'a' + i), doneAt: t.doneAt || '', tradeId: t.tradeId || '' }))
          .filter(t => t.ticker && t.amountTwd > 0).map(t => ({ ...t, dropPct: ok(t.dropPct) ? t.dropPct : 0 }));
        const badDrop = T.findIndex((_, i) => { const d = numVal(form, 'd' + i); return ok(d) && (d < 0 || d >= 100); });
        if (badDrop >= 0) throw E.problem('跌幅請填 0 到 99', 'd' + badDrop);
        const half = T.findIndex((_, i) => Boolean(val(form, 't' + i)) !== numVal(form, 'a' + i) > 0);
        if (half >= 0) throw E.problem(`第 ${half + 1} 個加碼點只填了一半，標的和金額都要填，不要的話兩個都清空`, (val(form, 't' + half) ? 'a' : 't') + half);
        if (!tranches.length) throw E.problem('至少要有一個加碼點（標的和金額）', 't0');
        const limits = Lm.map((l, i) => ({ id: l.id, name: val(form, 'ln' + i), tickers: val(form, 'lt' + i), maxPct: numVal(form, 'lp' + i) }));
        const high = numVal(form, 'high');
        if (!(high > 0)) throw E.problem('請填近期最高價，才能計算跌幅', 'high');
        const plan = C.normalizePlan({ id: existing ? existing.id : undefined, name: val(form, 'pname'), refTicker: val(form, 'ref'), high, highAt: existing && existing.high === high ? existing.highAt : C.nowIso(), tranches, limits, deadline: val(form, 'deadline'), everyMonths: numVal(form, 'every'), createdAt: existing ? existing.createdAt : undefined });
        if (!plan) throw E.problem('請填判斷跌幅的代號', 'ref');
        let next = C.clone(db);
        next.plans = existing ? next.plans.map(x => (x.id === existing.id ? plan : x)) : [...(next.plans || []), plan];
        next = C.updatePlanHighs(next);
        if (!commit(next, existing ? '編輯加碼計畫' : '建立加碼計畫', '加碼計畫已儲存')) return false;
        refreshQuotes('new');
        return true;
      }
    });
  }

  function markTranche(planId, trancheId, done) {
    const next = C.clone(db);
    const pl = next.plans.find(x => x.id === planId); if (!pl) return true;
    const t = pl.tranches.find(x => x.id === trancheId); if (!t) return true;
    t.doneAt = done ? C.nowIso() : ''; t.tradeId = '';
    return commit(next, done ? `加碼執行 ${t.ticker}` : `取消加碼 ${t.ticker}`, done ? '已標成買進' : '已取消標記');
  }

  // "已買進" opens the trade form with this tranche filled in, so the purchase and
  // the plan are recorded in one go. Marking alone is still possible.
  function buyTranche(planId, trancheId) {
    const pl = (db.plans || []).find(x => x.id === planId);
    const t = pl && pl.tranches.find(x => x.id === trancheId);
    if (!t) return;
    openTradeForm('', { ticker: t.ticker, tranche: planId + '|' + trancheId, onlyMark: () => markTranche(planId, trancheId, true) });
  }

  function openEvent(id) {
    const e = db.cashEvents.find(x => x.id === id);
    if (!e) return;
    openSheet({
      title: C.EVENT_LABEL[e.type] || '資金紀錄',
      body: `<ul class="rows flush">
        ${row({ title: '日期', end: n(dayTime(e.date)) })}
        ${row({ title: '金額', end: n(money(e.amountTwd)) })}
        ${e.bucket ? row({ title: '影響本金', end: n(bucketName(e.bucket)) }) : ''}
        ${e.source ? row({ title: '資金來源', end: n(C.SOURCE_LABEL[e.source]) }) : ''}
        ${row({ title: '經過交割戶', end: n(e.viaBank ? '是' : '否') })}
        ${e._invalid ? row({ title: '資料問題', end: n(esc(e._invalid), 'over') }) : ''}
        ${e.note ? row({ title: '備註', sub: esc(e.note) }) : ''}
      </ul>`,
      submitLabel: '',
      buttons: [
        { label: '刪除', cls: 'btn-danger', run: () => (confirm('確定刪除這筆資金紀錄？') ? commit(E.removeEvent(db, id), '刪除資金紀錄', '資金紀錄已刪除') : false) },
        { label: '編輯', cls: 'btn-primary', run: () => { openCashEvent(id); return false; } }
      ]
    });
  }

  /* ----- settings ----- */
  function renderSettings() {
    const fx = db.fx.USDTWD;
    const history = store.readHistory();
    $('view-settings').innerHTML =
      section('匯率', `<ul class="rows">${row({ title: 'USD/TWD 參考匯率', sub: fx.rate ? `${esc(fx.source)} · ${ago(fx.asOf)}` : '尚未設定', end: n(fx.rate ? fx.rate.toFixed(4) : '—') })}</ul>
        <div class="btn-row" style="padding:0 16px 14px"><button class="btn" data-act="refresh">自動更新</button><button class="btn" data-act="fxManual">手動輸入</button></div>`,
        { note: '用來估算美股市值的中間價。實際交割匯率會在核銷時依銀行金額回填，不受這裡影響' }) +
      section('美股報價', `<div class="btn-row" style="padding:0 16px 14px"><button class="btn" data-act="finnhub">${store.getKey() ? '更換 Finnhub 金鑰' : '設定 Finnhub 金鑰'}</button>${store.getKey() ? '<button class="btn btn-danger" data-act="finnhubRemove">移除金鑰</button>' : ''}</div>`,
        { note: store.getKey() ? '已設定。金鑰只存在這台裝置，不會進備份檔' : '到 finnhub.io 免費註冊取得金鑰，就能自動更新美股報價。台股請用手動報價' }) +
      section('顯示', `<div style="padding:0 16px 14px"><div class="segmented" style="margin:0" role="group" aria-label="漲跌顏色"><button data-setupdown="red" aria-pressed="${db.settings.upColor !== 'green'}">紅漲綠跌</button><button data-setupdown="green" aria-pressed="${db.settings.upColor === 'green'}">綠漲紅跌</button></div></div>`) +
      section('備份', `<ul class="rows">${row({ title: '上次匯出', end: n(db.meta.lastExportAt ? ago(db.meta.lastExportAt) : '從未匯出') })}</ul>
        <div class="btn-row" style="padding:0 16px 14px"><button class="btn btn-primary" data-act="export">匯出備份</button><button class="btn" data-act="import">匯入備份</button></div>`,
        { note: '資料只存在這支手機的瀏覽器裡。換手機或清除瀏覽器資料前一定要先匯出；可以匯入舊版 Wealth Ledger 的備份' }) +
      section('還原紀錄', history.length ? `<ul class="rows">${history.map((h, i) => row({ title: esc(h.reason), sub: dayTime(h.at), end: `<button class="btn btn-small" data-act="restore" data-index="${i}">還原</button>` })).join('')}</ul>` : '<div class="empty">還沒有修改紀錄</div>',
        { note: `每次修改前都會自動保留前一個版本（最多 ${window.Storage.HISTORY_LIMIT} 個），改錯可以從這裡救回來` }) +
      section('清除資料', `<div style="padding:0 16px 14px"><button class="btn btn-danger" data-act="wipe">清除這台裝置的所有資料</button></div>`) +
      `<p class="muted small" style="text-align:center">Stock Claude ${APP_VERSION}</p>`;
  }

  /* ----- welcome & recovery ----- */
  function renderWelcome() {
    $('view-overview').innerHTML = `<div class="notice-page"><h2>開始記帳</h2>
      <p>匯入舊版 Wealth Ledger 的備份，會自動轉換所有交易、資金與幣安紀錄。也可以從零開始。</p>
      <div class="btn-row"><button class="btn btn-primary" data-act="import">匯入備份檔</button><button class="btn" data-act="bank">從零開始：先輸入交割戶餘額</button></div></div>`;
    ['holdings', 'trades', 'performance', 'funds'].forEach(v => { $('view-' + v).innerHTML = '<div class="empty">先到總覽匯入備份或輸入交割戶餘額</div>'; });
    renderSettings();
  }

  function renderRecovery() {
    const history = store.readHistory();
    $('view-overview').innerHTML = `<div class="notice-page"><h2>資料讀取失敗，已暫停儲存</h2>
      <p>原因：${esc(store.recoveryReason)}。原始資料沒有被覆蓋，你可以先下載它保存，再從還原紀錄或備份檔救回。</p>
      <div class="btn-row"><button class="btn btn-primary" data-act="rescue">下載原始資料</button><button class="btn" data-act="import">匯入備份檔</button></div></div>` +
      section('還原紀錄', history.length ? `<ul class="rows">${history.map((h, i) => row({ title: esc(h.reason), sub: dayTime(h.at), end: `<button class="btn btn-small" data-act="restore" data-index="${i}">還原</button>` })).join('')}</ul>` : '<div class="empty">沒有可還原的版本</div>');
    ['holdings', 'trades', 'performance', 'funds', 'settings'].forEach(v => { $('view-' + v).innerHTML = '<div class="empty">資料救回之前，這一頁暫時無法使用</div>'; });
    showView('overview');
  }

  /* ---------- sheet (dialog) ---------- */
  // buttons: [{ label, cls, run }] sit left of the submit button; `run` returning
  // false keeps the sheet open. An error thrown with a `field` points at that input.
  function openSheet({ title, body, submitLabel = '儲存', onSubmit, buttons = [], onInput }) {
    const sheet = $('sheet');
    sheet.innerHTML = `<form method="dialog" novalidate>
      <div class="sheet-head"><h2 id="sheetTitle" tabindex="-1" autofocus>${esc(title)}</h2><button type="button" class="icon-btn" data-sheet-close aria-label="關閉">${ICON.close}</button></div>
      <div class="sheet-body">${body}</div>
      <div class="sheet-foot"${submitLabel || buttons.length ? '' : ' hidden'}>
        <p class="form-error" id="sheetError" role="alert" hidden></p>
        <div class="sheet-actions">${buttons.map((b, i) => `<button type="button" class="btn ${b.cls || ''}" data-sheet-btn="${i}">${esc(b.label)}</button>`).join('')}${submitLabel ? `<button type="submit" class="btn btn-primary">${esc(submitLabel)}</button>` : ''}</div>
      </div>
    </form>`;
    const form = sheet.querySelector('form');
    const guard = action => {
      showSheetError('');
      form.querySelectorAll('[aria-invalid]').forEach(x => x.removeAttribute('aria-invalid'));
      try { if (action() !== false) sheet.close(); }
      catch (e) {
        showSheetError(e.message);
        const input = e.field && form.elements[e.field];
        if (input) { input.setAttribute('aria-invalid', 'true'); input.focus({ preventScroll: true }); input.scrollIntoView({ block: 'center' }); }
      }
    };
    sheet.querySelector('[data-sheet-close]').onclick = () => sheet.close();
    form.onsubmit = ev => { ev.preventDefault(); guard(() => (onSubmit ? onSubmit(form) : true)); };
    form.querySelectorAll('[data-sheet-btn]').forEach(b => { b.onclick = () => guard(buttons[Number(b.dataset.sheetBtn)].run); });
    form.oninput = ev => { ev.target.removeAttribute('aria-invalid'); if (onInput) onInput(form, ev.target.name); };
    if (onInput) onInput(form);
    // A detail sheet can turn into its edit form in place.
    if (sheet.open) $('sheetTitle').focus({ preventScroll: true }); else sheet.showModal();
    sheet.scrollTop = 0;   // otherwise it stays where the previous sheet was scrolled to
    return form;
  }
  // The message sits in the sticky footer, so it is visible however long the form is.
  function showSheetError(message) {
    const err = $('sheetError');
    if (!err) return false;
    err.textContent = message; err.hidden = !message;
    if (message) err.closest('.sheet-foot').hidden = false;
    return true;
  }

  const field = (name, label, { type = 'number', value = '', attrs = '', hint = '', full = false } = {}) =>
    `<div class="field${full ? ' full' : ''}"><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" type="${type}" value="${esc(value)}" ${type === 'number' ? 'step="any" inputmode="decimal"' : ''} ${attrs}>${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;
  const select = (name, label, options, value, full = false) =>
    `<div class="field${full ? ' full' : ''}"><label for="f-${name}">${label}</label><select id="f-${name}" name="${name}">${options.map(([v, l]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
  const val = (form, name) => (form.elements[name] ? form.elements[name].value.trim() : '');
  const numVal = (form, name) => C.num(val(form, name));
  const checked = (form, name) => Boolean(form.elements[name] && form.elements[name].checked);
  const blank = v => (ok(v) ? v : '');
  // Date inputs only carry minutes. An untouched field returns the stored time with
  // its seconds, so editing a note never changes the order of trades.
  const minute = iso => (iso ? iso.slice(0, 16) : '');
  const timeVal = (form, name, stored = '') => { const v = val(form, name); return stored && v === minute(stored) ? stored : v; };

  /* ---------- forms ---------- */
  // What a ticker most likely is: its latest trade, a plan that mentions it, or its
  // shape (Taiwanese codes start with a digit, US tickers never do).
  function guess(ticker) {
    const known = db.trades.filter(t => t.ticker === ticker).sort((a, b) => C.time(b.date) - C.time(a.date))[0];
    if (known) return { bucket: known.bucket, currency: known.currency, name: known.name };
    const planned = (db.plans || []).some(pl => pl.tranches.some(t => t.ticker === ticker));
    return { bucket: planned ? 'long' : '', currency: /^\d/.test(ticker) ? 'TWD' : 'USD', name: '' };
  }

  // One form for adding and editing. preset: { ticker, tranche, onlyMark } when it is
  // opened from a plan.
  function openTradeForm(id = '', preset = {}) {
    if (store.mode !== 'normal') return;
    const old = id ? db.trades.find(t => t.id === id) : null;
    if (id && !old) return;
    const fx = C.fxRate(db);
    const from = preset.ticker ? guess(preset.ticker) : {};
    const v = old || { ticker: preset.ticker || '', side: 'BUY', bucket: from.bucket || 'swing', currency: from.currency || 'USD', name: from.name || '', fee: 0, tax: 0, fx, note: '' };
    const wasSettled = Boolean(old && old.settledAt);
    const plans = C.planStatus(db, current || C.portfolio(db));
    const optionOf = c => c.planId + '|' + c.trancheId;
    // A settled rate has many decimals: show four, keep all of them unless it is changed.
    const shownFx = ok(v.fx) ? String(C.round(v.fx, 4)) : '';
    const fxVal = form => (val(form, 'fx') === shownFx ? C.num(v.fx) : numVal(form, 'fx'));
    const chosen = new Set();      // fields the owner filled in by hand
    const read = form => {
      const side = val(form, 'side'), currency = val(form, 'currency');
      const settled = side !== 'INIT' && (old ? wasSettled : checked(form, 'settled'));
      return {
        date: timeVal(form, 'date', old ? old.date : ''), bucket: val(form, 'bucket'), ticker: val(form, 'ticker'), name: val(form, 'name'), note: val(form, 'note'),
        currency, side, qty: numVal(form, 'qty'), price: numVal(form, 'price'), fee: numVal(form, 'fee') || 0, tax: numVal(form, 'tax') || 0,
        fx: currency === 'TWD' ? 1 : fxVal(form), stop: val(form, 'stop') ? numVal(form, 'stop') : null,
        settledAt: settled ? timeVal(form, 'settledAt', old ? old.settledAt : '') : null
      };
    };
    // What saving would do to the amount of a trade that is already in the ledger.
    const effect = form => {
      let r;
      try { r = E.saveTrade(db, read(form), id); } catch (e) { return ''; }
      const was = C.tradeTwd(old), is = C.tradeTwd(r.trade);
      if (r.kept) return `銀行金額維持 NT$${money(r.kept.netTwd)}，匯率改成 ${r.kept.rate.toFixed(4)}${r.kept.count > 1 ? `（同一批的 ${r.kept.count} 筆一起更新）` : ''}`;
      if (Math.round(was) === Math.round(is)) return '';
      return `台幣金額從 NT$${money(was)} 變成 NT$${money(is)}${wasSettled ? '（照交割匯率重算）。銀行金額不是這樣的話，請回上一頁用「取消核銷」重新輸入' : ''}`;
    };
    openSheet({
      title: old ? `編輯 ${old.ticker} ${sideName(old.side)}` : '記一筆交易', submitLabel: old ? '儲存修改' : '新增交易',
      body: `<div class="form-grid">
        ${field('ticker', '代號', { type: 'text', value: v.ticker, attrs: 'required autocapitalize="characters" autocomplete="off" style="text-transform:uppercase" placeholder="AVGO 或 2330"' })}
        ${select('side', '買賣', [['BUY', '買進'], ['SELL', '賣出'], ['INIT', '期初持倉']], v.side)}
        ${select('bucket', '帳戶', [['swing', '波段'], ['long', '長期']], v.bucket)}
        ${select('currency', '幣別', [['USD', '美元（美股）'], ['TWD', '台幣（台股）']], v.currency)}
        ${field('qty', '股數', { value: blank(v.qty), attrs: 'required min="0"' })}
        ${field('price', '成交價', { value: blank(v.price), attrs: 'required min="0"' })}
        ${field('fee', '手續費', { value: blank(v.fee), attrs: 'min="0"' })}
        ${field('tax', '交易稅', { value: blank(v.tax), attrs: 'min="0"' })}
        ${field('date', '成交時間', { type: 'datetime-local', full: true, value: old ? minute(old.date) : localInput(), attrs: 'required' })}
        <div class="field full" id="trancheField" hidden><label for="f-tranche">屬於哪個加碼計畫</label><select id="f-tranche" name="tranche"></select><span class="hint">選了之後，那一批會自動標成已買進</span></div>
        ${field('fx', wasSettled ? '交割匯率' : '參考匯率', { value: shownFx, hint: wasSettled ? '這筆已經核銷過的匯率' : '先用參考值，核銷時會換成實際匯率' })}
        ${field('stop', '停損價（選填）', { value: blank(v.stop), hint: '填了才能計算 R 倍數' })}
        ${field('name', '名稱（選填）', { type: 'text', value: v.name, full: true })}
        ${field('note', '備註（選填）', { type: 'text', value: v.note, full: true })}
        ${old ? '' : '<label class="check"><input type="checkbox" name="settled"> 銀行已經扣款／入帳，而且上面填的是實際交割匯率</label>'}
        ${field('settledAt', '銀行扣款／入帳時間', { type: 'datetime-local', full: true, value: wasSettled ? minute(old.settledAt) : localInput() })}
        <div class="preview" id="tradePreview"></div>
      </div>`,
      buttons: preset.onlyMark ? [{ label: '只標記，不記交易', run: preset.onlyMark }] : [],
      onInput: (form, changed) => {
        const el = form.elements;
        const ticker = val(form, 'ticker').toUpperCase();
        if (changed) chosen.add(changed);
        if (!old && ticker && changed === 'ticker') {
          const g = guess(ticker);
          if (!chosen.has('bucket')) el.bucket.value = g.bucket || 'swing';
          if (!chosen.has('currency')) el.currency.value = g.currency;
          if (!chosen.has('name')) el.name.value = g.name;
        }
        const side = val(form, 'side');
        const twdCur = val(form, 'currency') === 'TWD';
        el.fx.disabled = twdCur;
        if (!twdCur && ok(fx) && numVal(form, 'fx') === 1) el.fx.value = String(C.round(fx, 4));   // just switched from TWD

        const choices = side === 'BUY' ? E.trancheChoices(plans, ticker, id) : [];
        const key = choices.map(optionOf).join();
        if (el.tranche.dataset.key !== key) {
          el.tranche.dataset.key = key;
          el.tranche.innerHTML = `<option value="">不屬於計畫</option>` + choices.map(c => `<option value="${esc(optionOf(c))}">${c.dropPct ? '−' + c.dropPct + '%' : '現在'} · ${money(c.amountTwd)} 元${c.ready ? ' · 已到' : ''} · ${esc(c.planName)}</option>`).join('');
          const pick = choices.find(c => c.linked) || (!old && (choices.find(c => optionOf(c) === preset.tranche) || choices.find(c => c.ready)));
          el.tranche.value = pick ? optionOf(pick) : '';
        }
        $('trancheField').hidden = !choices.length;

        if (el.settled) el.settled.disabled = side === 'INIT';
        const settled = side !== 'INIT' && (old ? wasSettled : checked(form, 'settled'));
        el.settledAt.closest('.field').hidden = !settled;

        const amount = numVal(form, 'qty') * numVal(form, 'price');
        const fees = (numVal(form, 'fee') || 0) + (numVal(form, 'tax') || 0);
        const base = side === 'SELL' ? amount - fees : amount + fees;
        const total = base * (twdCur ? 1 : fxVal(form));
        const verb = side === 'SELL' ? '入帳' : side === 'INIT' ? '成本' : '扣款';
        const amounts = ok(base) && base > 0 ? `${verb}約 NT$${money(total)}${twdCur ? '' : `（${money(base, 2)} USD）`}` : '填入股數與價格後會顯示台幣金額';
        $('tradePreview').textContent = (old && effect(form)) || amounts;
      },
      onSubmit: form => {
        const input = read(form), side = input.side;
        if (input.settledAt === '') throw E.problem('請填銀行扣款／入帳時間', 'settledAt');
        const saved = E.saveTrade(db, input, id);
        const [planId, trancheId] = (side === 'BUY' ? val(form, 'tranche') : '').split('|');
        const next = E.linkTranche(saved.db, saved.trade, planId, trancheId);
        const what = `${saved.trade.ticker} ${sideName(side)}`;
        if (!commit(next, `${old ? '修改' : '新增'} ${what}`, `${what}${old ? '已修改' : '已記錄'}${planId && !old ? '，計畫這一批也標成已買進' : ''}`)) return false;
        refreshQuotes('new');
        return true;
      }
    });
  }

  function openSettle() {
    const ids = [...ui.picks];
    const trades = ids.map(id => db.trades.find(t => t.id === id)).filter(Boolean);
    if (!trades.length) return;
    const currency = trades[0].currency;
    const netBase = trades.reduce((s, t) => s + (t.side === 'BUY' ? 1 : -1) * C.tradeBaseAmount(t), 0);
    const dir = netBase >= 0 ? '扣款' : '入帳';
    const small = currency === 'USD' && Math.abs(netBase) < C.SMALL_NET_USD;
    // After "取消核銷", start from the bank date these trades had before.
    const before = [...new Set(trades.map(t => t.unsettledFrom || ''))];
    const carried = before.length === 1 ? before[0] : '';
    openSheet({
      title: `核銷 ${trades.length} 筆交割`, submitLabel: '完成核銷',
      body: `<div class="form-grid">
        <div class="preview full">${trades.map(t => `${esc(t.ticker)} ${sideName(t.side)} ${qty(t.qty)} 股`).join('、')}<br>${currency} 淨額 <strong>${money(Math.abs(netBase), 2)}</strong>，銀行應為${dir}</div>
        ${field('settledAt', '銀行實際' + dir + '日', { type: 'datetime-local', full: true, value: carried ? minute(carried) : localInput(), attrs: 'required', hint: carried ? '已帶入取消核銷前的日期' : '' })}
        ${currency === 'USD' ? field('actualTwd', `銀行實際${dir}（台幣）`, { attrs: small ? 'disabled' : '', hint: small ? '淨額太小，請改填成交匯率' : '輸入一次，系統會反算整批匯率' }) : field('actualTwd', `銀行實際${dir}（台幣）`)}
        ${currency === 'USD' ? field('actualFx', '或：銀行成交匯率', { hint: '和台幣金額擇一填寫' }) : ''}
        <div class="preview" id="settlePreview"></div>
      </div>`,
      onInput: form => {
        const out = $('settlePreview');
        try {
          const r = C.settleBatch(db, { ids, settledAt: val(form, 'settledAt') || C.nowIso(), actualTwd: numVal(form, 'actualTwd'), actualFx: numVal(form, 'actualFx'), referenceFx: C.fxRate(db) });
          out.className = 'preview' + (r.warnings.length ? ' warn' : '');
          out.innerHTML = `整批匯率 <strong>${r.rate.toFixed(4)}</strong> · 銀行${dir} NT$${money(Math.abs(r.netTwd))}${r.warnings.map(w => '<br>' + esc(w)).join('')}`;
        } catch (e) { out.className = 'preview'; out.textContent = e.message; }
      },
      onSubmit: form => {
        const r = C.settleBatch(db, { ids, settledAt: val(form, 'settledAt'), actualTwd: numVal(form, 'actualTwd'), actualFx: numVal(form, 'actualFx'), referenceFx: C.fxRate(db) });
        if (r.warnings.length && !confirm(r.warnings.join('\n') + '\n\n確定要用這個匯率完成核銷嗎？')) return false;
        return commit(r.db, `核銷 ${ids.length} 筆交割`, `已核銷 ${ids.length} 筆，匯率 ${r.rate.toFixed(4)}`);
      }
    });
  }

  // With an id: edit or delete an earlier reading. Without: record a new one.
  function openBank(id = '') {
    if (store.mode !== 'normal') return;
    const old = id ? db.bank.snapshots.find(x => x.id === id) : null;
    if (id && !old) return;
    const expected = C.bankSummary(db).expected;
    const read = form => ({ date: timeVal(form, 'date', old ? old.date : ''), balance: numVal(form, 'balance'), reserved: numVal(form, 'reserved'), note: val(form, 'note') });
    openSheet({
      title: old ? '修改核對紀錄' : '核對交割戶餘額', submitLabel: old ? '儲存修改' : '記錄餘額',
      body: `<div class="form-grid">
        ${field('date', '查詢時間', { type: 'datetime-local', full: true, value: old ? minute(old.date) : localInput(), attrs: 'required' })}
        ${field('balance', '銀行帳面餘額', { value: old ? blank(old.balance) : '', attrs: 'required min="0"', hint: !old && ok(expected) ? `系統推算應為 ${money(expected)}` : '' })}
        ${field('reserved', '圈存金額', { value: old ? blank(old.reserved) : 0, attrs: 'min="0"' })}
        ${field('note', '備註（選填）', { type: 'text', value: old ? old.note : '', full: true })}
        <div class="preview" id="bankPreview"></div>
      </div>`,
      buttons: old ? [{ label: '刪除', cls: 'btn-danger', run: () => deleteSnapshot('bank', old) }] : [],
      onInput: form => {
        const bal = numVal(form, 'balance'), out = $('bankPreview');
        out.className = 'preview';
        if (old) {
          try {
            const after = C.bankSummary(E.saveBankSnapshot(db, read(form), id)).expected;
            out.textContent = Math.round(after) === Math.round(expected) ? '目前應有餘額不變' : `目前應有餘額會從 ${money(expected)} 變成 ${money(after)}`;
          } catch (e) { out.textContent = e.message; }
          return;
        }
        if (!ok(bal) || !ok(expected)) { out.textContent = ok(expected) ? '輸入銀行顯示的帳面餘額' : '第一次輸入，之後的交割與轉帳都會從這個數字往下推算'; return; }
        const diff = bal - expected;
        if (Math.abs(diff) > 1) out.className = 'preview warn';
        out.textContent = Math.abs(diff) <= 1 ? '和系統推算一致 ✓' : `比系統推算${diff > 0 ? '多' : '少'} ${money(Math.abs(diff))} 元。可能有漏記的交割、轉帳或利息，記錄後差額會從這個時間點歸零`;
      },
      onSubmit: form => {
        const input = read(form);
        const diff = !old && ok(expected) && ok(input.balance) ? input.balance - expected : 0;
        const off = Math.abs(diff) > 1;
        if (off) input.note += `（與推算差 ${Math.round(diff)}）`;
        return commit(E.saveBankSnapshot(db, input, id), old ? '修改交割戶核對紀錄' : '核對交割戶餘額', old ? '核對紀錄已修改' : off ? `已記錄，與推算差 ${signed(diff)} 元` : '交割戶餘額已記錄');
      }
    });
  }

  function openBinance(id = '') {
    if (store.mode !== 'normal') return;
    const old = id ? db.binance.snapshots.find(x => x.id === id) : null;
    if (id && !old) return;
    const fx = C.fxRate(db);
    openSheet({
      title: old ? '修改總資產紀錄' : '更新幣安總資產', submitLabel: old ? '儲存修改' : '記錄總資產',
      body: `<div class="form-grid">
        ${field('date', '查詢時間', { type: 'datetime-local', full: true, value: old ? minute(old.date) : localInput(), attrs: 'required' })}
        ${field('total', '總資產（台幣）', { value: old ? blank(old.totalTwd) : '', hint: '幣安「資產總覽」的台幣估值' })}
        ${field('usdt', '或：總資產（USDT）', { hint: ok(fx) ? `以 ${fx} 換算` : '需要先設定匯率' })}
        ${field('note', '備註（選填）', { type: 'text', value: old ? old.note : '', full: true })}
        <p class="section-note full" style="padding:0">這只是記錄當時的價值，不會新增投入或損益。</p>
      </div>`,
      buttons: old ? [{ label: '刪除', cls: 'btn-danger', run: () => deleteSnapshot('binance', old) }] : [],
      onSubmit: form => {
        const twd = numVal(form, 'total'), usdt = numVal(form, 'usdt');
        // When editing, the TWD field starts filled in; only a changed value counts as typed.
        if (ok(usdt) && ok(twd) && !(old && twd === old.totalTwd)) throw E.problem('台幣和 USDT 請擇一填寫', 'usdt');
        if (ok(usdt) && !ok(fx)) throw E.problem('還沒有匯率可以換算，請直接填台幣', 'total');
        const total = ok(usdt) ? usdt * fx : twd;
        const next = E.saveBinanceSnapshot(db, { date: timeVal(form, 'date', old ? old.date : ''), totalTwd: total, note: val(form, 'note') }, id);
        return commit(next, old ? '修改幣安總資產紀錄' : '更新幣安總資產', old ? '總資產紀錄已修改' : '幣安總資產已更新');
      }
    });
  }

  // Say what the numbers will become before a reading they rest on is removed.
  function deleteSnapshot(account, old) {
    const next = E.removeSnapshot(db, account, old.id);
    const bank = account === 'bank';
    const pick = x => (bank ? C.bankSummary(x).expected : C.binanceSummary(x).pnl);
    const before = pick(db), after = pick(next), label = bank ? '目前應有餘額' : '幣安損益';
    const effect = !next[account].snapshots.length ? '這是最後一筆，刪除後總資產會暫時算不出來。'
      : Math.round(before) === Math.round(after) ? `${label}不會改變。` : `${label}會從 ${money(before)} 變成 ${money(after)}。`;
    if (!confirm(`確定刪除 ${dayTime(old.date)} 這筆紀錄？${effect}`)) return false;
    return commit(next, bank ? '刪除交割戶核對紀錄' : '刪除幣安總資產紀錄', '紀錄已刪除');
  }

  function openCashEvent(id = '') {
    if (store.mode !== 'normal') return;
    const old = id ? db.cashEvents.find(x => x.id === id) : null;
    if (id && !old) return;
    const types = [['contribution', '新增投入到交割戶'], ['to_binance', '交割戶轉入幣安'], ['binance_in', '其他資金直接入金幣安'], ['from_binance', '幣安出金'], ['withdrawal', '從交割戶提領'], ['allocation', '調整配置本金（不動用現金）'], ['income', '股利／手續費折讓／利息入帳']];
    if (old && old.type === 'bank_adjust') types.push(['bank_adjust', '交割戶對帳調整']);
    openSheet({
      title: old ? '修改資金紀錄' : '記錄資金', submitLabel: old ? '儲存修改' : '新增紀錄',
      body: `<div class="form-grid">
        ${select('type', '類型', types, old ? old.type : 'contribution', true)}
        ${field('amount', '金額（台幣）', { value: old ? blank(old.amountTwd) : '', attrs: 'required', full: true })}
        ${field('date', '日期時間', { type: 'datetime-local', full: true, value: old ? minute(old.date) : localInput(), attrs: 'required' })}
        ${select('bucket', '影響哪個本金', [['swing', '波段'], ['long', '長期'], ['', '都不影響']], old ? old.bucket || '' : 'swing')}
        ${select('source', '資金來源', [['', '不指定'], ['self', '自有'], ['loan', '信貸'], ['family', '家人'], ['other', '其他']], old ? old.source || '' : '')}
        ${field('note', '備註（選填）', { type: 'text', value: old ? old.note : '', full: true })}
        <div class="preview" id="eventPreview"></div>
      </div>`,
      onInput: form => {
        const type = val(form, 'type');
        form.elements.bucket.disabled = type === 'income' || type === 'bank_adjust';
        $('eventPreview').textContent = {
          contribution: '交割戶餘額增加，所選帳戶的本金增加',
          to_binance: '交割戶餘額減少，幣安投入增加；預設從波段本金扣除',
          binance_in: '不經過交割戶（例如信貸直接換 USDT），幣安投入增加',
          from_binance: '幣安投入減少，錢回到交割戶與所選本金',
          withdrawal: '交割戶餘額減少，所選本金減少。之後補回來時，記一筆「新增投入到交割戶」就會抵消',
          allocation: '只調整本金數字，不影響交割戶餘額（例如重新分配長期／波段）',
          income: '交割戶餘額增加，計入投資損益（不算投入本金）',
          bank_adjust: '只調整交割戶餘額，不影響本金與損益'
        }[type] || '';
      },
      onSubmit: form => {
        const type = val(form, 'type');
        const { db: next } = E.saveEvent(db, {
          type, date: timeVal(form, 'date', old ? old.date : ''), amountTwd: numVal(form, 'amount'),
          bucket: val(form, 'bucket') || null, source: val(form, 'source') || null, note: val(form, 'note')
        }, id);
        return commit(next, (old ? '修改' : '') + C.EVENT_LABEL[type], `${C.EVENT_LABEL[type]}${old ? '已修改' : '已記錄'}`);
      }
    });
  }

  function openStrategy(id = '') {
    if (store.mode !== 'normal') return;
    const old = id ? db.binance.strategies.find(x => x.id === id) : null;
    if (id && !old) return;
    openSheet({
      title: old ? '修改幣安策略' : '新增幣安策略結果', submitLabel: old ? '儲存修改' : '新增策略',
      body: `<div class="form-grid">
        ${field('name', '策略名稱', { type: 'text', value: old ? old.name : 'BTCUSDT-GRID', attrs: 'required' })}
        ${field('mode', '模式（選填）', { type: 'text', value: old ? MODE_LABEL[old.mode] || old.mode || '' : '', attrs: 'placeholder="例如 做多網格"' })}
        ${field('open', '開始時間', { type: 'datetime-local', full: true, value: old ? minute(old.open) : '', attrs: 'required' })}
        ${field('close', '結束時間', { type: 'datetime-local', full: true, value: old ? minute(old.close) : localInput(), attrs: 'required' })}
        ${field('pnl', '總收益（USDT）', { value: old ? blank(old.pnlUsdt) : '', attrs: 'required' })}
        ${field('margin', '投入保證金（USDT）', { value: old ? blank(old.marginUsdt) : '' })}
        ${field('returnPct', '報酬率（%）', { value: old ? blank(old.returnPct) : '', hint: '留空會用收益 ÷ 保證金計算' })}
        ${field('leverage', '槓桿（選填）', { value: old ? blank(old.leverage) : '' })}
        ${field('note', '備註（選填）', { type: 'text', value: old ? old.note || '' : '', full: true })}
      </div>`,
      buttons: old ? [{ label: '刪除', cls: 'btn-danger', run: () => (confirm(`確定刪除策略 ${old.name}？幣安總資產不會改變。`) ? commit(E.removeStrategy(db, id), '刪除幣安策略', '策略已刪除') : false) }] : [],
      onSubmit: form => {
        const mode = val(form, 'mode');
        const next = E.saveStrategy(db, {
          name: val(form, 'name').toUpperCase(), mode: old && mode === (MODE_LABEL[old.mode] || '') ? old.mode : mode,
          open: timeVal(form, 'open', old ? old.open : ''), close: timeVal(form, 'close', old ? old.close : ''),
          pnlUsdt: numVal(form, 'pnl'), marginUsdt: numVal(form, 'margin'), returnPct: numVal(form, 'returnPct'), leverage: C.num(val(form, 'leverage'), null), note: val(form, 'note')
        }, id);
        return commit(next, old ? '修改幣安策略' : '新增幣安策略', old ? '策略已修改' : '策略已新增');
      }
    });
  }

  function openReserve() {
    if (store.mode !== 'normal') return;
    const r = db.reserve, src = db.sources;
    openSheet({
      title: '保留資金與資金來源', submitLabel: '儲存',
      body: `<div class="form-grid">
        <p class="section-note full" style="padding:0">不拿來投資的錢。只是記錄，不會影響總資產與損益</p>
        ${field('loanPayment', '信貸扣款帳戶', { value: blank(r.loanPayment), attrs: 'min="0"' })}
        ${field('emergency', '緊急預備金', { value: blank(r.emergency), attrs: 'min="0"' })}
        <p class="section-note full" style="padding:0;margin-top:6px">一開始投入的錢從哪裡來</p>
        ${field('asOf', '起算日', { type: 'date', value: src.asOf ? src.asOf.slice(0, 10) : '' })}
        ${field('loan', '信貸', { value: blank(src.loan), attrs: 'min="0"' })}
        ${field('self', '自有', { value: blank(src.self), attrs: 'min="0"' })}
        ${field('family', '家人', { value: blank(src.family), attrs: 'min="0"' })}
      </div>`,
      onSubmit: form => {
        const input = { asOf: val(form, 'asOf') };
        for (const k of ['loanPayment', 'emergency', 'loan', 'self', 'family']) input[k] = numVal(form, k);
        return commit(E.saveReserve(db, input), '修改保留資金與來源', '已更新');
      }
    });
  }

  function openQuote() {
    const tickers = [...new Set([...C.portfolio(db).positions.map(r => r.ticker), ...(db.plans || []).map(pl => pl.refTicker)])];
    if (!tickers.length) { toast('目前沒有需要報價的股票'); return; }
    openSheet({
      title: '手動報價', submitLabel: '儲存報價',
      body: `<div class="form-grid">
        ${select('ticker', '代號', tickers.map(t => [t, t]), tickers[0], true)}
        ${field('price', '目前價格', { attrs: 'required min="0"' })}
        ${select('currency', '幣別', [['USD', 'USD'], ['TWD', 'TWD']], 'USD')}
      </div>`,
      onInput: form => {
        const pos = C.portfolio(db).positions.find(r => r.ticker === val(form, 'ticker'));
        if (pos && document.activeElement === form.elements.ticker) form.elements.currency.value = pos.currency;
      },
      onSubmit: form => {
        const price = numVal(form, 'price');
        if (!(price > 0)) throw E.problem('請填價格', 'price');
        const next = C.clone(db);
        next.quotes[val(form, 'ticker')] = { price, currency: val(form, 'currency'), asOf: C.nowIso(), source: '手動' };
        Object.assign(next, C.updatePlanHighs(next));
        return commit(next, `${val(form, 'ticker')} 手動報價`, '報價已更新');
      }
    });
  }

  function openLoan() {
    const L = db.loan;
    openSheet({
      title: '信貸設定', submitLabel: '儲存',
      body: `<div class="form-grid">
        ${field('principal', '原始本金', { value: L.principal || '' })}
        ${field('apr', '年利率（%）', { value: L.apr ?? '' })}
        ${field('termMonths', '期數（月）', { value: L.termMonths ?? '', hint: '10 年就填 120' })}
        ${field('startDate', '撥款日', { type: 'date', value: L.startDate, hint: '每月同一天扣款' })}
        ${field('payment', '每月應繳（選填）', { value: L.payment ?? '', hint: '留空會自動計算；和銀行不同時填銀行的數字' })}
        ${field('fee', '開辦費', { value: L.fee })}
        <div class="preview" id="loanPreview"></div>
        <p class="section-note full" style="padding:0">沒有年利率或期數時，改用下面兩個手動數字</p>
        ${field('interestPaid', '累計已付利息（手動）', { value: L.interestPaid })}
        ${field('principalRepaid', '累計已還本金（手動）', { value: L.principalRepaid })}
      </div>`,
      onInput: form => {
        const sch = C.loanSchedule({ principal: numVal(form, 'principal'), apr: numVal(form, 'apr'), termMonths: Math.round(numVal(form, 'termMonths')), startDate: val(form, 'startDate'), payment: numVal(form, 'payment') });
        const out = $('loanPreview');
        if (!sch) { out.textContent = '填好本金、年利率、期數和撥款日，這裡會顯示攤還表'; return; }
        out.innerHTML = `每月 <strong>${money(sch.payment)}</strong> · 已繳 ${sch.paidCount} 期：利息 ${money(sch.interestPaid)}、本金 ${money(sch.principalPaid)}<br>` +
          sch.rows.slice(Math.max(0, sch.paidCount - 2), sch.paidCount + 3).map(r => `${r.date.slice(5).replace('-', '/')}　本金 ${money(r.principal)}　利息 ${money(r.interest)}${r.paid ? ' ✓' : ''}`).join('<br>');
      },
      onSubmit: form => {
        const next = C.clone(db);
        next.loan = {
          principal: numVal(form, 'principal') || 0, apr: numVal(form, 'apr') > 0 ? numVal(form, 'apr') : null,
          termMonths: numVal(form, 'termMonths') > 0 ? Math.round(numVal(form, 'termMonths')) : null,
          payment: numVal(form, 'payment') > 0 ? numVal(form, 'payment') : null, startDate: val(form, 'startDate'),
          fee: numVal(form, 'fee') || 0, interestPaid: numVal(form, 'interestPaid') || 0, principalRepaid: numVal(form, 'principalRepaid') || 0
        };
        if (next.loan.principalRepaid > next.loan.principal) throw E.problem('已還本金不能大於原始本金', 'principalRepaid');
        return commit(next, '更新信貸設定', '信貸設定已更新');
      }
    });
  }

  function openFxManual() {
    openSheet({
      title: '手動輸入匯率', submitLabel: '儲存',
      body: `<div class="form-grid">${field('rate', 'USD/TWD', { value: db.fx.USDTWD.rate || '', attrs: 'required', full: true })}</div>`,
      onSubmit: form => {
        const rate = numVal(form, 'rate');
        if (!(rate > 20 && rate < 50)) throw E.problem('匯率看起來不合理，請確認', 'rate');
        const next = C.clone(db); next.fx.USDTWD = { rate, asOf: C.nowIso(), source: '手動' };
        return commit(next, '手動輸入匯率', '匯率已更新');
      }
    });
  }

  function openFinnhub() {
    openSheet({
      title: 'Finnhub 金鑰', submitLabel: '儲存並更新報價',
      body: `<div class="form-grid">${field('key', 'API 金鑰', { type: 'password', attrs: 'required autocomplete="off"', full: true, hint: '只存在這台裝置，不會寫進備份檔，也不會上傳到 GitHub' })}</div>`,
      onSubmit: form => {
        const key = val(form, 'key');
        if (!key) throw E.problem('請貼上金鑰', 'key');
        store.setKey(key); renderSettings(); refreshQuotes();
        return true;
      }
    });
  }

  /* ---------- market refresh ---------- */
  // why: 'button' — the owner asked: fetch everything and explain what failed.
  //      'open'   — launch or coming back: fetch what is out of date.
  //      'new'    — a record was just saved: fetch only tickers without any price.
  // The last two run in the background and must never cover, or overwrite, what the
  // owner is doing.
  async function refreshQuotes(why = 'button') {
    if (store.mode !== 'normal') return;
    if (ui.busy) { ui.refreshAgain = true; return; }
    ui.busy = true;
    const asked = why === 'button';
    const outdated = (asOf, hours) => asked || (why === 'open' && Date.now() - C.time(asOf) > hours * 36e5);
    const btn = $('refreshButton'); btn.disabled = true;
    const fresh = { fx: null, quotes: {} }, done = [], errors = [];
    const getFx = async () => {
      const fx = db.fx.USDTWD;
      if (fx.rate && !outdated(fx.asOf, 6)) return;
      try { const r = await Market.usdTwd(); fresh.fx = { rate: r.rate, asOf: C.nowIso(), source: r.source }; done.push(`匯率 ${r.rate}`); }
      catch (e) { errors.push(e.message); }
    };
    const getQuotes = async () => {
      const key = store.getKey();
      if (!key) { if (asked) errors.push('尚未設定 Finnhub 金鑰，美股報價請到設定頁設定或手動輸入'); return; }
      const wanted = [...C.computePositions(db).open.filter(p => p.currency === 'USD').map(p => p.ticker), ...(db.plans || []).map(pl => pl.refTicker)];
      // Finnhub's free plan has US prices only; Taiwanese codes start with a digit.
      const tickers = [...new Set(wanted)].filter(t => !/^\d/.test(t)).filter(t => !db.quotes[t] || outdated(db.quotes[t].asOf, 2));
      const results = await Promise.allSettled(tickers.map(t => Market.finnhubQuote(t, key)));
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') fresh.quotes[tickers[i]] = { price: r.value.price, currency: 'USD', asOf: C.normalizeTime(r.value.asOf), source: r.value.source };
        else errors.push(`${tickers[i]}：${r.reason instanceof TypeError ? '連不到報價服務' : r.reason.message}`);
      });
      const count = Object.keys(fresh.quotes).length;
      if (count) done.push(`${count} 檔報價`);
    };
    try {
      await Promise.all([getFx(), getQuotes()]);
      if (why !== 'new' && !errors.length) ui.checkedAt = Date.now();
      if (done.length) {
        // The fetch took a while: merge into the data as it is now, not as it was.
        syncFromStorage();
        // Market data is not an edit: save without a history version.
        db = store.save(E.applyMarket(db, fresh), '更新行情', { quiet: true });
        render();
      }
      if (errors.length && asked) showError('部分資料沒更新：' + errors.join('；') + `。舊資料仍保留。（版本 ${APP_VERSION}）`);
      else if (errors.length) toast(navigator.onLine === false ? '目前離線，先用上次的匯率與報價' : '部分行情沒更新，先用上次的數字', { wait: true });
      else if (done.length && why !== 'new') toast('已更新' + done.join('、'), { wait: !asked });
    } catch (e) { if (asked) showError(e.message); else toast(e.message, { wait: true }); }
    finally {
      ui.busy = false; btn.disabled = false;
      if (ui.refreshAgain) { ui.refreshAgain = false; refreshQuotes('new'); }
    }
  }

  /* ---------- import / export ---------- */
  function exportDb() {
    if (syncFromStorage()) render();
    const next = C.clone(db);
    next.meta.lastExportAt = C.nowIso();
    const blob = new Blob([JSON.stringify(next, null, 2)], { type: 'application/json' });
    download(blob, `stock-claude-${C.taipeiDate(Date.now())}.json`);
    try { db = store.save(next, '匯出備份', { quiet: true }); render(); toast('備份已匯出，請存到雲端硬碟或電腦'); }
    catch (e) { showError(e.message); }
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function importFile(file) {
    let raw;
    try { raw = JSON.parse(await file.text()); } catch (e) { showError('這個檔案不是有效的 JSON'); return; }
    let result;
    try {
      if (Migrate.isLegacy(raw)) result = Migrate.fromLegacy(raw);
      else { const r = C.normalizeDb(raw); result = { db: r.db, report: { notes: [], warnings: r.warnings, counts: { trades: r.db.trades.length, events: r.db.cashEvents.length, strategies: r.db.binance.strategies.length } } }; }
    } catch (e) { showError('無法匯入：' + e.message); return; }
    const { report } = result;
    const hasData = db.trades.length || db.cashEvents.length;
    openSheet({
      title: Migrate.isLegacy(raw) ? '匯入舊版備份' : '匯入備份', submitLabel: '確認匯入',
      body: `<p>將匯入 <strong>${report.counts.trades}</strong> 筆交易、<strong>${report.counts.events}</strong> 筆資金紀錄、<strong>${report.counts.strategies}</strong> 個幣安策略。</p>
        ${report.notes.length ? `<p class="small muted" style="margin-bottom:4px">轉換時做了這些調整：</p><ul class="report">${report.notes.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${report.warnings.length ? `<ul class="report" style="color:var(--critical)">${report.warnings.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${hasData || store.mode === 'recovery' ? '<p class="preview warn">會取代這台裝置目前的資料。目前的資料會保留在「還原紀錄」，匯入後還能救回。</p>' : ''}`,
      onSubmit: () => {
        try { db = store.replace(result.db, '匯入備份'); }
        catch (e) { showError(e.message); return false; }
        loadWarnings = report.warnings;
        render(); showView('overview'); toast('匯入完成');
        refreshQuotes('open');
        return true;
      }
    });
  }

  /* ---------- feedback ---------- */
  // wait: background news lets the current message finish instead of replacing it.
  function toast(message, { wait = false } = {}) {
    const t = $('toast');
    if (wait && t.classList.contains('show')) { toast.next = message; return; }
    toast.next = '';
    t.textContent = message; t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => {
      t.classList.remove('show');
      const next = toast.next;
      if (next) toast.timer = setTimeout(() => toast(next), 250);
    }, 2800);
  }
  function showError(message) {
    if ($('sheet').open && showSheetError(message)) return;
    openSheet({ title: '需要處理', body: `<p>${esc(message)}</p>`, submitLabel: '知道了' });
  }

  /* ---------- events ---------- */
  function onClick(ev) {
    const el = ev.target.closest('[data-act],[data-hold],[data-tfilter],[data-perf],[data-setupdown]');
    if (!el || el.disabled) return;
    const p = () => current || C.portfolio(db);
    if (el.dataset.hold) { ui.holdFilter = el.dataset.hold; renderHoldings(p()); return; }
    if (el.dataset.tfilter) { ui.tradeFilter = el.dataset.tfilter; ui.tradeLimit = PAGE; renderTradeList(p()); return; }
    if (el.dataset.perf) { ui.perf = el.dataset.perf; renderPerformance(p()); return; }
    if (el.dataset.setupdown) { commit({ ...C.clone(db), settings: { ...db.settings, upColor: el.dataset.setupdown } }, '變更漲跌顏色'); return; }
    const act = el.dataset.act;
    const actions = {
      refresh: () => refreshQuotes(), export: exportDb, import: () => $('fileInput').click(),
      bank: () => openBank(), bankEdit: () => openBank(el.dataset.id), binance: () => openBinance(), binanceEdit: () => openBinance(el.dataset.id),
      gotoTrades: () => showView('trades'), gotoFunds: () => showView('funds'), gotoHoldings: () => showView('holdings'),
      alerts: () => { ui.allAlerts = !ui.allAlerts; renderOverview(p()); },
      moreTrades: () => { ui.tradeLimit += PAGE; renderTradeList(p()); }, moreEvents: () => { ui.eventLimit += PAGE; renderFunds(p()); },
      addTrade: () => openTradeForm(), settle: openSettle, trade: () => openTrade(el.dataset.id), position: () => openPosition(el.dataset.key),
      event: () => openEvent(el.dataset.id), cashEvent: () => openCashEvent(), reserve: openReserve,
      strategy: () => openStrategy(), strategyEdit: () => openStrategy(el.dataset.id), quote: openQuote, loan: openLoan,
      fxManual: openFxManual, finnhub: openFinnhub,
      plan: () => openPlan(el.dataset.plan), planNew: () => openPlan(undefined, true), planDone: () => buyTranche(el.dataset.plan, el.dataset.tranche), planUndo: () => { if (confirm('取消這個加碼點的「已買進」標記？')) markTranche(el.dataset.plan, el.dataset.tranche, false); },
      finnhubRemove: () => { store.setKey(''); renderSettings(); toast('金鑰已從這台裝置移除'); },
      restore: () => {
        if (!confirm('確定還原到這個版本？目前的資料會先保留在還原紀錄裡。')) return;
        try { db = store.restore(Number(el.dataset.index)); render(); showView('overview'); toast('已還原'); } catch (e) { showError(e.message); }
      },
      rescue: () => download(new Blob([store.rescueText()], { type: 'application/json' }), `stock-claude-rescue-${C.taipeiDate(Date.now())}.json`),
      wipe: () => {
        if (!confirm('會清除這台裝置的所有投資資料、還原紀錄與金鑰，而且無法復原。確定已經匯出備份了嗎？')) return;
        store.wipe(); db = C.emptyDb(); render(); showView('overview'); toast('資料已清除');
      }
    };
    if (actions[act]) actions[act]();
  }

  function init() {
    $('tabbar').innerHTML = TABS.map(([k, l]) => `<button type="button" data-view="${k}" aria-current="${k === 'overview' ? 'page' : 'false'}">${ICON[k]}<span>${l}</span></button>`).join('');
    $('refreshButton').innerHTML = ICON.refresh; $('addButton').innerHTML = ICON.plus; $('settingsButton').innerHTML = ICON.settings;
    $('tabbar').addEventListener('click', ev => { const b = ev.target.closest('[data-view]'); if (b) showView(b.dataset.view); });
    $('settingsButton').onclick = () => showView(ui.view === 'settings' ? 'overview' : 'settings');
    $('addButton').onclick = () => openTradeForm();
    $('refreshButton').onclick = () => refreshQuotes();
    document.addEventListener('click', onClick);
    document.addEventListener('toggle', ev => { const id = ev.target.dataset && ev.target.dataset.disc; if (id) ui.open[ev.target.open ? 'add' : 'delete'](id); }, true);
    $('fileInput').onchange = ev => { const f = ev.target.files[0]; ev.target.value = ''; if (f) importFile(f); };
    store.markVersion(APP_VERSION);          // keep a restore point before this version writes anything
    render();
    if (loadWarnings.length) showError('部分紀錄格式有誤，已保留但暫不計入：' + loadWarnings.join('；'));
    const hasData = () => store.mode === 'normal' && (db.trades.length || db.cashEvents.length);
    if (hasData()) setTimeout(() => refreshQuotes('open'), 600);
    // Another window saved, or the app came back from the background (an installed
    // app can stay in memory for days without reloading).
    window.addEventListener('storage', ev => { if ((ev.key === window.Storage.KEYS.db || ev.key === null) && syncFromStorage()) render(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (syncFromStorage()) render();
      if (hasData() && Date.now() - ui.checkedAt > 15 * 6e4) refreshQuotes('open');
    });
    // Everything lives in this browser, so ask it not to evict the data when space is low.
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  init();
})();
