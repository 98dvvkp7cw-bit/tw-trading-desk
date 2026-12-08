// 頁 2：個股篩選 — 自由組合條件、現成組合、資金排行、族群強弱、自選股、個股詳情
import { data, $, $$, esc, fmt, fmtU, fmtS, colored, isNum, srcTag, store, sortTable, COLORS } from '../util.js';
import { KChart } from '../kchart.js';
import { plot } from '../svg.js';

let D = {};
let tab = 'screen';
let conds = store.get('scr.conds', [{ f: 'above_ma20', op: 'is', v: 1 }, { f: 'vratio20', op: '>=', v: 1.5 }, { f: 'amt', op: '>=', v: 100 }]);
let filt = store.get('scr.filt', { mkt: 'all', ind: 'all', etf: 'stock' });
let sortKey = 'amt', sortDir = -1;
let watch = store.get('watchlist', []);
let drawerChart = null;
let query = store.get('scr.q', '');

const F = {
  close: ['收盤價', '元'], chg: ['漲跌幅', '%'], amt: ['成交金額', '百萬'], vol: ['成交量', '張'],
  vratio5: ['量 / 5日均量', '倍'], vratio20: ['量 / 20日均量', '倍'],
  above_ma5: ['站上 MA5', 'bool', m => m.ma5 && m.close > m.ma5], above_ma10: ['站上 MA10', 'bool', m => m.ma10 && m.close > m.ma10],
  above_ma20: ['站上 MA20（月線）', 'bool', m => m.ma20 && m.close > m.ma20], above_ma60: ['站上 MA60（季線）', 'bool', m => m.ma60 && m.close > m.ma60],
  above_ma120: ['站上 MA120（半年線）', 'bool', m => m.ma120 && m.close > m.ma120], above_ma240: ['站上 MA240（年線）', 'bool', m => m.ma240 && m.close > m.ma240],
  bull_align: ['均線多頭排列 5>10>20>60', 'bool'], bear_align: ['均線空頭排列', 'bool'],
  ma20_gap: ['乖離 MA20', '%', m => m.ma20 ? (m.close / m.ma20 - 1) * 100 : null],
  r5: ['5日報酬', '%'], r20: ['20日報酬', '%'], r60: ['60日報酬', '%'], r120: ['120日報酬', '%'],
  vol20: ['20日年化波動', '%'], atr_pct: ['ATR(14) / 價', '%'],
  pos: ['52週位置（0=最低 100=最高）', '%'], from_hi: ['距 52週高', '%'], new_hi: ['今日創區間新高', 'bool'], new_lo: ['今日創區間新低', 'bool'],
  f1: ['外資今日買賣超', '張'], f5: ['外資 5日買賣超', '張'], f20: ['外資 20日買賣超', '張'], f_streak: ['外資連買(+)/連賣(−)天數', '天'],
  f20_pct: ['外資20日買超 / 股本', '%'], t5: ['投信 5日買賣超', '張'], t20: ['投信 20日買賣超', '張'], d5: ['自營商 5日買賣超', '張'],
  p400: ['400張以上大戶持股', '%', m => m.tdcc?.p400], p1000: ['千張大戶持股', '%', m => m.tdcc?.p1000],
  p400_chg1w: ['大戶持股週增減', '百分點', m => m.tdcc?.p400_chg1w], p400_chg4w: ['大戶持股 4週增減', '百分點', m => m.tdcc?.p400_chg4w],
  holders_chg1w: ['股東人數週增減', '人', m => m.tdcc?.holders_chg1w], cap: ['市值', '億'],
};
const val = (m, k) => F[k]?.[2] ? F[k][2](m) : m[k];

const PRESETS = [
  ['多頭排列＋量增', '均線多頭排列、量 ≥ 20日均量 1.5 倍、成交 ≥ 1 億', [{ f: 'bull_align', op: 'is', v: 1 }, { f: 'vratio20', op: '>=', v: 1.5 }, { f: 'amt', op: '>=', v: 100 }]],
  ['逼近 52 週新高', '52週位置 ≥ 95%、成交 ≥ 5,000 萬', [{ f: 'pos', op: '>=', v: 95 }, { f: 'amt', op: '>=', v: 50 }]],
  ['低檔爆量', '52週位置 ≤ 25%、量 ≥ 20日均量 2 倍', [{ f: 'pos', op: '<=', v: 25 }, { f: 'vratio20', op: '>=', v: 2 }, { f: 'amt', op: '>=', v: 30 }]],
  ['外資連買', '外資連買 ≥ 3 天、5日買超 > 0、成交 ≥ 5,000 萬', [{ f: 'f_streak', op: '>=', v: 3 }, { f: 'f5', op: '>', v: 0 }, { f: 'amt', op: '>=', v: 50 }]],
  ['投信認養中小型', '投信 5日與 20日皆買超、市值 ≤ 500 億', [{ f: 't5', op: '>', v: 0 }, { f: 't20', op: '>', v: 0 }, { f: 'cap', op: '<=', v: 500 }]],
  ['低波動站上季線', '20日年化波動 ≤ 25%、站上 MA60、成交 ≥ 5,000 萬', [{ f: 'vol20', op: '<=', v: 25 }, { f: 'above_ma60', op: 'is', v: 1 }, { f: 'amt', op: '>=', v: 50 }]],
  ['跌深（20日跌逾 15%）', '20日報酬 ≤ −15%、在季線下', [{ f: 'r20', op: '<=', v: -15 }, { f: 'above_ma60', op: 'is', v: 0 }]],
  ['大戶週增持', '400張大戶持股週增 ≥ 0.5 百分點（需 2 週以上集保資料）', [{ f: 'p400_chg1w', op: '>=', v: 0.5 }, { f: 'amt', op: '>=', v: 20 }]],
];

const COLS = [
  ['code', '代號'], ['name', '名稱'], ['ind', '產業'], ['close', '收盤', 2], ['chg', '漲跌%', 2, true], ['amt', '成交(百萬)', 0], ['vratio20', '量比20', 2],
  ['r20', '20日%', 1, true], ['pos', '52週位置', 0], ['vol20', '波動%', 0], ['f5', '外資5日', 0, true], ['t5', '投信5日', 0, true], ['p400', '大戶%', 1],
];

export async function render(view, params) {
  view.innerHTML = `<div class="page">
    <div class="subtabs" id="stabs">
      <button data-t="screen">條件篩選</button><button data-t="rank">資金排行</button><button data-t="sector">族群強弱</button><button data-t="watch">自選股</button>
      <form id="qform" class="qform" role="search"><input id="q" type="search" enterkeyhint="search" placeholder="搜尋產業或個股：資訊股、半導體、2330" aria-label="搜尋產業或個股"><button>搜尋</button></form>
      <span id="scrSrc" class="src" style="margin-left:auto"></span>
    </div>
    <div id="spane"></div></div>`;
  $$('#stabs button[data-t]').forEach(b => b.onclick = () => { tab = b.dataset.t; draw(); });
  $('#q').value = query;
  $('#qform').onsubmit = e => {
    e.preventDefault(); query = $('#q').value.trim(); store.set('scr.q', query); tab = query ? 'search' : 'screen'; draw();
  };
  const names = ['screener', 'rank', 'sectors', 'sources'];
  const res = await Promise.allSettled(names.map(n => data(n)));
  names.forEach((n, i) => D[n] = res[i].status === 'fulfilled' ? res[i].value : null);
  $('#scrSrc').innerHTML = srcTag(['stocks_daily', 'tdcc', 'profiles'], D.sources?.sources);
  draw();
  update(params);
}
export function update(params) {
  const q = params?.get('q');
  if (q != null && D.screener) { query = q; $('#q').value = q; tab = q ? 'search' : 'screen'; draw(); }
  const c = params?.get('code'); if (c) openStock(c);
}
export function destroy() { closeDrawer(); }

function draw() {
  $$('#stabs button').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
  ({ screen: drawScreen, rank: drawRank, sector: drawSector, watch: drawWatch, search: drawSearch })[tab]();
}

// ---------------- 條件篩選 ----------------
function drawScreen() {
  const S = D.screener;
  if (!S?.ok) { $('#spane').innerHTML = `<p class="nodata">${esc(S?.reason || '無資料')}</p>`; return; }
  const inds = [...new Set(S.rows.map(m => m.ind))].sort();
  $('#spane').innerHTML = `<div class="cols-side">
    <section class="card"><header><h2>條件</h2><button id="addC" style="margin-left:auto">＋ 新增</button><button id="clrC">清除</button></header>
      <div class="body">
        <div class="form-row"><select id="fm"><option value="all">上市＋上櫃</option><option value="上市">上市</option><option value="上櫃">上櫃</option></select>
          <select id="fe"><option value="stock">只看股票</option><option value="etf">只看 ETF</option><option value="all">股票＋ETF</option></select></div>
        <div class="form-row"><select id="fi" style="width:100%"><option value="all">全部產業</option>${inds.map(i => `<option>${esc(i)}</option>`).join('')}</select></div>
        <div id="conds"></div>
        <h3>現成組合</h3>
        ${PRESETS.map((p, i) => `<button class="preset" data-i="${i}">${esc(p[0])}<small>${esc(p[1])}</small></button>`).join('')}
        <p class="small dim">資料期間 ${esc(S.first_date)} ～ ${esc(S.date)}（${S.days} 個交易日）。52 週位置以可取得的最多 240 日計；價格未還原權息。
        集保大戶資料 ${S.tdcc_weeks} 週（${esc(S.tdcc_date || '無')}）。</p>
      </div></section>
    <section class="card"><header><h2 id="cnt"></h2><span class="small dim">點欄位排序、點列看個股</span><button id="csv" style="margin-left:auto">匯出 CSV</button></header>
      <div class="body flush tbl-wrap" id="tbl"></div></section></div>`;
  $('#fm').value = filt.mkt; $('#fe').value = filt.etf; $('#fi').value = filt.ind;
  ['fm', 'fe', 'fi'].forEach(id => $('#' + id).onchange = () => { filt = { mkt: $('#fm').value, etf: $('#fe').value, ind: $('#fi').value }; store.set('scr.filt', filt); drawTable(); });
  $('#addC').onclick = () => { conds.push({ f: 'r20', op: '>', v: 0 }); saveC(); };
  $('#clrC').onclick = () => { conds = []; saveC(); };
  $$('.preset').forEach(b => b.onclick = () => { conds = JSON.parse(JSON.stringify(PRESETS[+b.dataset.i][2])); saveC(); });
  $('#csv').onclick = exportCsv;
  drawConds();
  drawTable();
}
function saveC() { store.set('scr.conds', conds); drawConds(); drawTable(); }
function drawConds() {
  const opts = Object.entries(F).map(([k, v]) => `<option value="${k}">${esc(v[0])}</option>`).join('');
  $('#conds').innerHTML = conds.map((c, i) => {
    const bool = F[c.f]?.[1] === 'bool';
    return `<div class="cond" data-i="${i}"><select class="cf">${opts}</select>
      ${bool ? `<select class="cv"><option value="1">是</option><option value="0">否</option></select><span></span>` :
      `<select class="co"><option>&gt;</option><option>&gt;=</option><option>&lt;</option><option>&lt;=</option></select><input class="cv" type="number" step="any" value="${esc(c.v)}" title="${esc(F[c.f]?.[1] || '')}">`}
      <button class="cx" title="移除">×</button></div>`;
  }).join('') || '<p class="small dim">尚無條件，顯示全部。</p>';
  $$('#conds .cond').forEach(row => {
    const i = +row.dataset.i, c = conds[i];
    $('.cf', row).value = c.f;
    if ($('.co', row)) $('.co', row).value = c.op;
    if (F[c.f]?.[1] === 'bool') $('.cv', row).value = String(c.v);
    $('.cf', row).onchange = e => { c.f = e.target.value; if (F[c.f][1] === 'bool') { c.op = 'is'; c.v = 1; } else { c.op = '>'; c.v = 0; } saveC(); };
    if ($('.co', row)) $('.co', row).onchange = e => { c.op = e.target.value; saveC(); };
    $('.cv', row).onchange = e => { c.v = +e.target.value; saveC(); };
    $('.cx', row).onclick = () => { conds.splice(i, 1); saveC(); };
  });
}
function pass(m) {
  if (filt.mkt !== 'all' && m.mkt !== filt.mkt) return false;
  if (filt.etf === 'stock' && m.etf) return false;
  if (filt.etf === 'etf' && !m.etf) return false;
  if (filt.ind !== 'all' && m.ind !== filt.ind) return false;
  for (const c of conds) {
    const v = val(m, c.f);
    if (F[c.f]?.[1] === 'bool') { if (!!v !== !!c.v) return false; continue; }
    if (!isNum(v)) return false;
    if (c.op === '>' && !(v > c.v)) return false;
    if (c.op === '>=' && !(v >= c.v)) return false;
    if (c.op === '<' && !(v < c.v)) return false;
    if (c.op === '<=' && !(v <= c.v)) return false;
  }
  return true;
}
let lastRows = [];
function drawTable() {
  const rows = D.screener.rows.filter(pass);
  lastRows = sortTable(rows, m => sortKey === 'p400' ? m.tdcc?.p400 : m[sortKey], sortDir);
  $('#cnt').textContent = `符合 ${rows.length} 檔`;
  $('#tbl').innerHTML = stockTable(lastRows.slice(0, 400), true) + (rows.length > 400 ? `<p class="small dim" style="padding:6px">只顯示前 400 筆，請加條件或匯出 CSV。</p>` : '');
  bindTable($('#tbl'), () => drawTable());
}
function stockTable(rows, sortable) {
  return `<table><thead><tr><th>★</th>${COLS.map(([k, l, d]) => `<th class="${d != null ? 'n' : ''} ${sortable ? 'sort' : ''}" data-k="${k}">${l}${sortKey === k ? (sortDir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead><tbody>
  ${rows.map(m => `<tr class="click" data-code="${esc(m.code)}"><td class="star" data-code="${esc(m.code)}">${watch.includes(m.code) ? '★' : '☆'}</td>${COLS.map(([k, , d, sign]) => {
    const v = k === 'p400' ? m.tdcc?.p400 : m[k];
    if (d == null) return `<td>${esc(v)}</td>`;
    return `<td class="n num">${sign ? colored(v, d) : fmt(v, d)}</td>`;
  }).join('')}</tr>`).join('')}</tbody></table>`;
}
function bindTable(root, redraw) {
  $$('th.sort', root).forEach(th => th.onclick = () => { const k = th.dataset.k; sortDir = sortKey === k ? -sortDir : -1; sortKey = k; redraw(); });
  $$('tr.click', root).forEach(tr => tr.onclick = ev => {
    if (ev.target.classList.contains('star')) { toggleWatch(tr.dataset.code); ev.target.textContent = watch.includes(tr.dataset.code) ? '★' : '☆'; return; }
    location.hash = '#/screener?code=' + tr.dataset.code;
  });
}
function toggleWatch(code) {
  watch = watch.includes(code) ? watch.filter(c => c !== code) : [...watch, code];
  store.set('watchlist', watch);
}
function exportCsv() {
  const head = COLS.map(c => c[1]).join(',');
  const body = lastRows.map(m => COLS.map(([k]) => k === 'p400' ? m.tdcc?.p400 ?? '' : m[k] ?? '').join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + head + '\n' + body], { type: 'text/csv' }));
  a.download = `篩選_${D.screener.date}.csv`;
  a.click();
}

// ---------------- 資金排行 ----------------
function drawRank() {
  const R = D.rank;
  if (!R) { $('#spane').innerHTML = '<p class="nodata">無資料</p>'; return; }
  const box = (title, rows, valCol, note) => `<section class="card"><header><h2>${title}</h2><span class="src small">${note || ''}</span></header><div class="body flush tbl-wrap" style="max-height:440px">
    <table><thead><tr><th>#</th><th>代號</th><th>名稱</th><th class="n">收盤</th><th class="n">漲跌%</th><th class="n">${valCol[1]}</th></tr></thead><tbody>
    ${rows.map((m, i) => `<tr class="click" data-code="${esc(m.code)}"><td class="dim">${i + 1}</td><td>${esc(m.code)}</td><td>${esc(m.name)}</td><td class="n num">${fmt(m.close, 2)}</td><td class="n">${colored(m.chg, 2)}</td><td class="n num">${valCol[2] ? colored(m[valCol[0]], valCol[3]) : fmt(m[valCol[0]], valCol[3])}</td></tr>`).join('')}
    </tbody></table></div></section>`;
  $('#spane').innerHTML = `<p class="small dim">資料日 ${esc(R.date)}；買賣超金額＝張數 × 收盤價估算（億元）。</p><div class="cols-2">
    ${box('成交金額排行', R.amount, ['amt', '成交(百萬)', false, 0])}
    ${box('量能放大排行（量 / 20日均量）', R.volume_surge, ['vratio20', '倍數', false, 2], '成交 > 5,000 萬')}
    ${box('外資 5 日買超（億）', R.foreign_buy, ['val', '金額', true, 2])}
    ${box('外資 5 日賣超（億）', R.foreign_sell, ['val', '金額', true, 2])}
    ${box('投信 5 日買超（億）', R.trust_buy, ['val', '金額', true, 2])}
  </div>`;
  $$('#spane tr.click').forEach(tr => tr.onclick = () => location.hash = '#/screener?code=' + tr.dataset.code);
}

// ---------------- 族群強弱 ----------------
function drawSector() {
  const S = D.sectors;
  if (!S) { $('#spane').innerHTML = '<p class="nodata">無資料</p>'; return; }
  const heat = v => !isNum(v) ? '#1b2230' : v > 0 ? `rgba(240,72,72,${Math.min(0.75, 0.12 + Math.abs(v) / 8)})` : `rgba(31,184,102,${Math.min(0.75, 0.12 + Math.abs(v) / 8)})`;
  const g = S.groups;
  $('#spane').innerHTML = `<div class="page">
    <section class="card"><header><h2>族群 5 日強弱（成分股中位數）</h2><span class="src small">資料日 ${esc(S.date)}</span></header><div class="body">
      <div class="heat">${g.map(x => `<div class="cell" style="background:${heat(x.r5)}" title="點擊篩選此產業"><div class="nm">${esc(x.ind)}</div>
        <div class="num">5日 ${fmtS(x.r5, 2)}%｜今 ${fmtS(x.chg, 2)}%</div><div class="small">外資5日 ${fmtS(x.f5_yi, 1)} 億｜量能 ${fmt(x.amt_ratio, 2)}x</div></div>`).join('')}</div>
      <p class="small dim">色深＝5 日漲跌幅中位數大小（紅漲綠跌）。量能＝今日成交金額 / 前 5 日平均。</p></div></section>
    <section class="card"><header><h2>族群明細</h2></header><div class="body flush tbl-wrap"><table><thead><tr><th>產業</th><th class="n">檔數</th><th class="n">今日%</th><th class="n">5日%</th><th class="n">20日%</th><th class="n">上漲家數%</th><th class="n">站上月線%</th><th class="n">成交占比%</th><th class="n">量能</th><th class="n">外資5日(億)</th><th class="n">投信5日(億)</th><th>成交前五大</th></tr></thead><tbody>
      ${g.map(x => `<tr class="click" data-ind="${esc(x.ind)}"><td>${esc(x.ind)}</td><td class="n">${x.n}</td><td class="n">${colored(x.chg, 2)}</td><td class="n">${colored(x.r5, 2)}</td><td class="n">${colored(x.r20, 2)}</td><td class="n num">${fmt(x.up_pct)}</td><td class="n num">${fmt(x.above_ma20_pct)}</td><td class="n num">${fmt(x.amt_share, 1)}</td><td class="n num">${fmt(x.amt_ratio, 2)}</td><td class="n">${colored(x.f5_yi, 1)}</td><td class="n">${colored(x.t5_yi, 1)}</td>
      <td class="small">${x.leaders.map(l => `${esc(l[1])}<span class="${l[2] > 0 ? 'up' : l[2] < 0 ? 'down' : ''}">${fmtS(l[2], 1)}</span>`).join(' ')}</td></tr>`).join('')}
    </tbody></table></div></section>
    <section class="card"><header><h2>證交所官方類股指數</h2></header><div class="body flush tbl-wrap"><table><thead><tr><th>類股</th><th class="n">收盤</th><th class="n">今日%</th><th class="n">5日%</th><th class="n">20日%</th><th class="n">60日%</th></tr></thead><tbody>
      ${sortTable(S.official, 'r5', -1).map(x => `<tr><td>${esc(x.name)}</td><td class="n num">${fmt(x.close, 2)}</td><td class="n">${colored(x.chg, 2)}</td><td class="n">${colored(x.r5, 2)}</td><td class="n">${colored(x.r20, 2)}</td><td class="n">${colored(x.r60, 2)}</td></tr>`).join('')}
    </tbody></table></div></section></div>`;
  const go = ind => { filt = { ...filt, ind }; store.set('scr.filt', filt); conds = []; store.set('scr.conds', conds); tab = 'screen'; draw(); };
  $$('#spane tr[data-ind]').forEach(tr => tr.onclick = () => go(tr.dataset.ind));
  $$('#spane .heat .cell').forEach((c, i) => c.onclick = () => go(g[i].ind));
}

// ---------------- 自選股 ----------------
function drawWatch() {
  const rows = (D.screener?.rows || []).filter(m => watch.includes(m.code));
  $('#spane').innerHTML = `<section class="card"><header><h2>自選股（${watch.length}）</h2>
    <input id="wadd" placeholder="輸入代號加入，如 2330" style="width:180px;margin-left:auto"><button id="wbtn">加入</button></header>
    <div class="body flush tbl-wrap" id="wtbl">${rows.length ? stockTable(sortTable(rows, sortKey, sortDir), true) : '<p class="nodata" style="padding:10px">尚無自選股；在篩選表點 ☆ 或在上方輸入代號。自選股存在本機瀏覽器。</p>'}</div></section>`;
  bindTable($('#wtbl'), drawWatch);
  const add = () => { const c = $('#wadd').value.trim().toUpperCase(); if (c && !watch.includes(c)) { watch.push(c); store.set('watchlist', watch); } drawWatch(); };
  $('#wbtn').onclick = add;
  $('#wadd').onkeydown = e => { if (e.key === 'Enter') add(); };
}

// ---------------- 個股詳情 ----------------
function closeDrawer() {
  if (drawerChart) { drawerChart.destroy(); drawerChart = null; }
  $('.drawer')?.remove();
}
async function openStock(code) {
  closeDrawer();
  const m = D.screener?.rows.find(x => x.code === code);
  const dr = document.createElement('div');
  dr.className = 'drawer';
  dr.innerHTML = `<header><b style="font-size:15px">${esc(code)} ${esc(m?.name || '')}</b><span class="muted">${esc(m?.mkt || '')} · ${esc(m?.ind || '')}</span>
    <button id="dwatch">${watch.includes(code) ? '★ 已自選' : '☆ 加入自選'}</button><button class="x" id="dx">✕</button></header><div class="body" id="dbody"><div class="loading">載入中…</div></div>`;
  document.body.appendChild(dr);
  $('#dx').onclick = () => { closeDrawer(); history.replaceState(null, '', '#/screener'); };
  $('#dwatch').onclick = () => { toggleWatch(code); $('#dwatch').textContent = watch.includes(code) ? '★ 已自選' : '☆ 加入自選'; };
  let s;
  try { s = (await data('stocks/' + code.slice(0, 2)))[code]; if (!s) throw 0; } catch { $('#dbody').innerHTML = '<p class="nodata">找不到此代號的日資料（可能非上市櫃普通股/ETF，或資料尚未產生）。</p>'; return; }
  const rows = s.rows.filter(r => isNum(r[4]));
  const last = rows[rows.length - 1];
  $('#dbody').innerHTML = `
    <div class="stat-row">
      <div class="stat"><div class="l">收盤 ${esc(last?.[0] || '')}</div><div class="v">${fmt(last?.[4], 2)} ${colored(m?.chg, 2, '%')}</div></div>
      <div class="stat"><div class="l">成交金額（百萬）</div><div class="v">${fmt(last?.[6], 1)}</div></div>
      <div class="stat"><div class="l">量 / 20日均量</div><div class="v">${fmt(m?.vratio20, 2)}</div></div>
      <div class="stat"><div class="l">52週位置</div><div class="v">${fmtU(m?.pos, 0, '%')}</div></div>
      <div class="stat"><div class="l">20日年化波動</div><div class="v">${fmtU(m?.vol20, 1, '%')}</div></div>
      <div class="stat"><div class="l">市值（億）</div><div class="v">${fmt(m?.cap)}</div></div>
      <div class="stat"><div class="l">外資 5/20 日（張）</div><div class="v">${colored(m?.f5)} / ${colored(m?.f20)}</div></div>
      <div class="stat"><div class="l">投信 5/20 日（張）</div><div class="v">${colored(m?.t5)} / ${colored(m?.t20)}</div></div>
    </div>
    <h3>日 K（未還原權息）</h3>
    <div class="chart-wrap" style="height:340px"><div class="chart-legend" id="dleg"></div><div class="kc" id="dkc"></div></div>
    <div class="legend"><span><i style="background:#d28e05"></i>MA5</span><span><i style="background:#338ced"></i>MA20</span><span><i style="background:#9887ef"></i>MA60</span><span><i style="background:#8b95a5"></i>MA240</span></div>
    <h3>三大法人買賣超（張）</h3><div id="dinst"></div>
    <h3>集保大戶持股（400 張以上 %）</h3><div id="dtdcc"></div>
    <p class="small dim">資料：證交所／櫃買中心日行情與三大法人、集保結算所股權分散表。法人資料只回補最近 60 個交易日。</p>`;
  drawerChart = new KChart($('#dkc'), { legendEl: $('#dleg') });
  drawerChart.setData(rows.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] })),
    { layers: { ma5: true, ma20: true, ma60: true, ma240: true, vol: true }, levels: [], visible: 120 });
  const inst = s.inst || [];
  if (inst.length) {
    plot($('#dinst'), {
      x: inst.map(r => r[0]), xFmt: d => d.slice(5), height: 170,
      series: [{ name: '外資', type: 'bar', color: COLORS.c[0], values: inst.map(r => r[1]) },
        { name: '投信', type: 'bar', color: COLORS.c[1], values: inst.map(r => r[2]) },
        { name: '自營商', type: 'bar', color: COLORS.c[5], values: inst.map(r => r[3]) }],
    });
  } else $('#dinst').innerHTML = '<p class="nodata">無資料</p>';
  const td = s.tdcc || [];
  if (td.length >= 2) {
    plot($('#dtdcc'), { x: td.map(r => r[0]), height: 150, xFmt: d => d.slice(5), yFmt: v => v.toFixed(1) + '%',
      series: [{ name: '400張以上', color: COLORS.c[0], values: td.map(r => r[1]) }, { name: '1000張以上', color: COLORS.c[1], values: td.map(r => r[2]) }] });
  } else if (td.length === 1) {
    $('#dtdcc').innerHTML = `<p>${esc(td[0][0])}：400 張以上 <b class="num">${fmt(td[0][1], 2)}%</b>、1000 張以上 <b class="num">${fmt(td[0][2], 2)}%</b>、股東 ${fmt(td[0][3])} 人</p>
      <p class="small dim">集保開放資料只提供最新一週，系統每週累積，滿 2 週後顯示趨勢圖。</p>`;
  } else $('#dtdcc').innerHTML = '<p class="nodata">無資料</p>';
}


// ---------------- 搜尋：產業或個股，含法人買賣狀態 ----------------
// 俗稱 → 證交所/櫃買產業別（產業名稱以 build_stocks.INDUSTRY 為準）
const ELECTRONIC = ['半導體', '電腦及週邊', '光電', '通信網路', '電子零組件', '電子通路', '資訊服務', '其他電子', '數位雲端'];
const ALIAS = {
  '資訊': ['資訊服務', '電腦及週邊', '數位雲端'], '電子': ELECTRONIC, '科技': ELECTRONIC,
  'ai': ['電腦及週邊', '半導體'], '伺服器': ['電腦及週邊'], '電腦': ['電腦及週邊'], '筆電': ['電腦及週邊'],
  '晶圓': ['半導體'], 'ic': ['半導體'], '面板': ['光電'], '網通': ['通信網路'], '通訊': ['通信網路'], '電信': ['通信網路'],
  'pcb': ['電子零組件'], '零組件': ['電子零組件'], '被動元件': ['電子零組件'], '雲端': ['數位雲端'], '資安': ['數位雲端', '資訊服務'],
  '金融': ['金融保險'], '銀行': ['金融保險'], '金控': ['金融保險'], '保險': ['金融保險'], '證券': ['金融保險'],
  '航運': ['航運'], '貨櫃': ['航運'], '散裝': ['航運'], '航空': ['航運'], '生技': ['生技醫療'], '醫療': ['生技醫療'], '藥': ['生技醫療'],
  '塑化': ['塑膠', '化學'], '石化': ['塑膠', '化學'], '營建': ['建材營造'], '建設': ['建材營造'], '營造': ['建材營造'], '資產': ['建材營造'],
  '觀光': ['觀光餐旅'], '餐飲': ['觀光餐旅'], '飯店': ['觀光餐旅'], '綠能': ['綠能環保'], '太陽能': ['綠能環保'], '風電': ['綠能環保', '電機機械'],
  '車用': ['汽車'], '電動車': ['汽車', '電機機械'], '紡織': ['紡織纖維'], '成衣': ['紡織纖維'], '鞋': ['運動休閒'], '運動': ['運動休閒'],
  '百貨': ['貿易百貨'], '通路': ['貿易百貨', '電子通路'], '重電': ['電機機械', '電器電纜'], '電線': ['電器電纜'], '機械': ['電機機械'],
  '機器人': ['電機機械'], '油電': ['油電燃氣'], '瓦斯': ['油電燃氣'], '食品': ['食品'], '水泥': ['水泥'],
  '鋼鐵': ['鋼鐵'], '鋼': ['鋼鐵'], '造紙': ['造紙'], '紙': ['造紙'], '玻璃': ['玻璃陶瓷'], '橡膠': ['橡膠'], '輪胎': ['橡膠'],
  '文創': ['文化創意'], '遊戲': ['文化創意'], '農業': ['農業科技'], 'etf': ['ETF'],
};
const TRAD = ind => !ELECTRONIC.includes(ind) && !['ETF', '存託憑證', '其他', '金融保險', '生技醫療'].includes(ind);

export function searchMatch(q, rows) {
  const inds = [...new Set(rows.map(m => m.ind).filter(Boolean))];
  const raw = q.trim();
  const low = raw.toLowerCase().replace(/\s+/g, '');
  const key = low.replace(/(類股|族群|概念股|股|類|業)$/, '') || low;
  let hitInds = [];
  if (key === '傳產' || key === '傳統產') hitInds = inds.filter(TRAD);
  else if (ALIAS[key]) hitInds = ALIAS[key].filter(i => inds.includes(i));
  if (!hitInds.length) hitInds = inds.filter(i => i.toLowerCase().includes(key) || (key.length >= 2 && key.includes(i.toLowerCase())));
  const isCode = /^\d/.test(raw);
  const hitStocks = rows.filter(m => !hitInds.includes(m.ind) &&
    (isCode ? m.code.startsWith(raw.toUpperCase()) : m.name.toLowerCase().includes(low)));
  return { hitInds, hitStocks };
}

const sum = (xs, k) => { const v = xs.map(m => m[k]).filter(isNum); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
const median = xs => {
  const v = xs.filter(isNum).sort((a, b) => a - b);
  if (!v.length) return null;
  return v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
};
const side = v => !isNum(v) || v === 0 ? '<span class="flat">持平</span>' : v > 0 ? '<span class="up">買超</span>' : '<span class="down">賣超</span>';

// 個股買賣狀態：描述三大法人今日/5日買賣超與外資連續買賣天數（描述資料，不是建議）
function stockStatus(m) {
  const tags = [];
  if (isNum(m.f_streak) && Math.abs(m.f_streak) >= 3) tags.push(m.f_streak > 0 ? ['up', `外資連買 ${m.f_streak} 天`] : ['down', `外資連賣 ${-m.f_streak} 天`]);
  const five = [m.f5, m.t5, m.d5];
  if (five.every(v => isNum(v) && v > 0)) tags.push(['up', '三大法人 5日同買']);
  else if (five.every(v => isNum(v) && v < 0)) tags.push(['down', '三大法人 5日同賣']);
  else if (isNum(m.f5) && isNum(m.t5) && m.f5 * m.t5 < 0) tags.push(['flat', m.t5 > 0 ? '投信買、外資賣' : '外資買、投信賣']);
  if (isNum(m.t5) && m.t5 > 0 && isNum(m.t20) && m.t20 > 0 && !tags.some(t => t[1].includes('投信'))) tags.push(['up', '投信 5/20日皆買']);
  return tags.length ? tags.map(([c, t]) => `<span class="tag ${c}">${esc(t)}</span>`).join(' ') : '<span class="dim">—</span>';
}

function groupCard(name, xs) {
  const up = xs.filter(m => m.chg > 0).length, dn = xs.filter(m => m.chg < 0).length;
  const f1 = sum(xs, 'f1'), f5 = sum(xs, 'f5'), t5 = sum(xs, 't5'), d5 = sum(xs, 'd5');
  const fb = xs.filter(m => m.f1 > 0).length, fsell = xs.filter(m => m.f1 < 0).length;
  const legal = [f5, t5, d5].filter(isNum);
  const pos = legal.filter(v => v > 0).length, neg = legal.filter(v => v < 0).length;
  const verdict = !legal.length ? '<span class="dim">無法人資料</span>'
    : pos === legal.length ? '<span class="tag up">法人 5日同步買超</span>'
    : neg === legal.length ? '<span class="tag down">法人 5日同步賣超</span>' : '<span class="tag flat">法人看法分歧</span>';
  return `<div class="qcard"><div class="qhd"><b>${esc(name)}</b><span class="muted">${xs.length} 檔</span>${verdict}</div>
    <div class="stat-row">
      <div class="stat"><div class="l">今日漲跌中位數</div><div class="v">${colored(median(xs.map(m => m.chg)), 2)}%</div></div>
      <div class="stat"><div class="l">上漲 / 下跌家數</div><div class="v"><span class="up">${up}</span> / <span class="down">${dn}</span></div></div>
      <div class="stat"><div class="l">5日漲跌中位數</div><div class="v">${colored(median(xs.map(m => m.r5)), 2)}%</div></div>
      <div class="stat"><div class="l">外資今日（張）</div><div class="v">${colored(f1, 0)} ${side(f1)}</div><small class="dim">買超 ${fb} 檔・賣超 ${fsell} 檔</small></div>
      <div class="stat"><div class="l">外資 5日（張）</div><div class="v">${colored(f5, 0)} ${side(f5)}</div></div>
      <div class="stat"><div class="l">投信 5日（張）</div><div class="v">${colored(t5, 0)} ${side(t5)}</div></div>
      <div class="stat"><div class="l">自營商 5日（張）</div><div class="v">${colored(d5, 0)} ${side(d5)}</div></div>
    </div></div>`;
}

function drawSearch() {
  const S = D.screener;
  if (!S?.ok) { $('#spane').innerHTML = `<p class="nodata">${esc(S?.reason || '無資料')}</p>`; return; }
  if (!query) { tab = 'screen'; draw(); return; }
  const { hitInds, hitStocks } = searchMatch(query, S.rows);
  const members = S.rows.filter(m => hitInds.includes(m.ind));
  const list = [...members, ...hitStocks].sort((a, b) => (b.amt ?? -1) - (a.amt ?? -1));
  const cols = [['code', '代號'], ['name', '名稱'], ['chg', '漲跌%', 2, true], ['_st', '買賣狀態'],
    ['f1', '外資今日', 0, true], ['f5', '外資5日', 0, true], ['t5', '投信5日', 0, true], ['d5', '自營5日', 0, true],
    ['close', '收盤', 2], ['amt', '成交(百萬)', 0], ['ind', '產業']];
  const head = hitInds.length ? `對應產業：${hitInds.map(esc).join('、')}` : '沒有對應的產業';
  const table = !list.length ? '' : `<section class="card"><header><h2>個股買賣狀態</h2><span class="small dim">依成交金額排序，點列看 K 線與籌碼</span></header>
      <div class="body flush tbl-wrap"><table id="qtbl"><thead><tr>${cols.map(c => `<th class="${c[2] != null ? 'n' : ''}">${esc(c[1])}</th>`).join('')}</tr></thead><tbody>
      ${list.slice(0, 300).map(m => `<tr class="click" data-code="${esc(m.code)}">${cols.map(([k, , d, col]) => k === '_st' ? `<td class="st">${stockStatus(m)}</td>` : d == null ? `<td>${esc(m[k] ?? '')}</td>`
        : `<td class="n">${col ? colored(m[k], d) : `<span class="num">${fmt(m[k], d)}</span>`}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>${list.length > 300 ? '<p class="small dim">只列成交金額前 300 檔。</p>' : ''}</section>`;
  $('#spane').innerHTML = `
    <p class="small muted">「${esc(query)}」${head}${hitStocks.length ? `；名稱/代號符合 ${hitStocks.length} 檔` : ''}。
    資料日 ${esc(S.date)}；買賣超單位為張，來自證交所與櫃買中心三大法人買賣超（盤後公布）。狀態只描述法人買賣，不是買賣建議。</p>
    ${list.length ? '' : `<p class="nodata">找不到「${esc(query)}」。可試試：資訊股、半導體、金融、航運、生技、傳產，或輸入股票名稱、代號。</p>`}
    ${hitInds.length > 1 ? groupCard(`${query}（合計）`, members) : ''}
    ${hitInds.map(i => groupCard(i, members.filter(m => m.ind === i))).join('')}
    ${table}`;
  $$('#qtbl tr[data-code]').forEach(tr => tr.onclick = () => openStock(tr.dataset.code));
}
