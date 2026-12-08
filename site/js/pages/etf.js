// 頁 3：ETF — 輸入持股，算每月配息現金流、含息損益、持股重疊
import { data, $, $$, esc, fmt, fmtU, colored, isNum, srcTag, store, sortTable, COLORS } from '../util.js';
import { plot } from '../svg.js';

let D = {};
let hold = store.get('etf.holdings', []);
let cons = store.get('etf.constituents', {});
let q = '';

export async function render(view) {
  const names = ['etf', 'sources'];
  const res = await Promise.allSettled(names.map(n => data(n)));
  names.forEach((n, i) => D[n] = res[i].status === 'fulfilled' ? res[i].value : null);
  view.innerHTML = `<div class="page">
    <section class="card"><header><h2>我的 ETF 持股</h2><span id="etfSrc" class="src"></span></header><div class="body">
      <div class="form-row">
        <input id="hc" placeholder="代號 如 0056" style="width:110px" list="etfList">
        <input id="hs" type="number" placeholder="股數" style="width:100px" title="1 張 = 1000 股">
        <input id="hp" type="number" step="any" placeholder="成本均價" style="width:100px">
        <input id="hd" type="date" title="買進日（用來計算已領股息）">
        <button id="hadd">加入 / 更新</button>
        <span class="small dim">資料只存在你的瀏覽器（localStorage）。同代號再次加入會覆蓋。</span>
      </div>
      <datalist id="etfList"></datalist>
      <div id="htbl"></div>
    </div></section>
    <div class="cols-2">
      <section class="card"><header><h2>過去 12 個月實際領到的股息（依除息月）</h2></header><div class="body"><div id="pastChart"></div></div></section>
      <section class="card"><header><h2>未來 12 個月配息現金流（推估）</h2></header><div class="body"><div id="futChart"></div>
        <p class="small dim">推估方式：沿用各 ETF 去年同月的除息金額 × 目前股數；不保證未來配息。實際入帳日通常在除息後 3–5 週，以各投信公告為準。</p></div></section>
    </div>
    <section class="card"><header><h2>持股重疊</h2></header><div class="body" id="overlap"></div></section>
    <section class="card"><header><h2>ETF 一覽（配息資料）</h2><input id="eq" placeholder="搜尋代號或名稱" style="margin-left:auto;width:200px"></header>
      <div class="body flush tbl-wrap" id="elist" style="max-height:480px"></div></section>
  </div>`;
  $('#etfSrc').innerHTML = srcTag(['dividends', 'stocks_daily', 'profiles'], D.sources?.sources);
  if (!D.etf) { $('#htbl').innerHTML = '<p class="nodata">ETF 資料尚未產生</p>'; return; }
  const cov = D.etf.div_to && D.etf.div_to >= new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 7);
  if (!cov) $('#htbl').insertAdjacentHTML('beforebegin', `<div class="note">除權息資料尚未完整（目前涵蓋 ${esc(D.etf.div_from || '無')} ～ ${esc(D.etf.div_to || '無')}），已領股息、殖利率與配息推估暫不可靠，回補完成後自動更新。</div>`);
  $('#etfList').innerHTML = D.etf.rows.map(e => `<option value="${esc(e.code)}">${esc(e.name)}</option>`).join('');
  $('#hadd').onclick = () => {
    const code = $('#hc').value.trim().toUpperCase();
    const shares = +$('#hs').value, cost = +$('#hp').value;
    if (!code || !(shares > 0)) { alert('請輸入代號與股數'); return; }
    hold = hold.filter(h => h.code !== code).concat([{ code, shares, cost: cost || null, date: $('#hd').value || null }]);
    store.set('etf.holdings', hold);
    drawAll();
  };
  $('#eq').oninput = e => { q = e.target.value.trim(); drawList(); };
  drawAll();
}

const etfOf = code => D.etf.rows.find(e => e.code === code);
const today = () => new Date().toISOString().slice(0, 10);

function calc(h) {
  const e = etfOf(h.code);
  const price = e?.close;
  const mv = isNum(price) ? price * h.shares : null;
  const costv = isNum(h.cost) ? h.cost * h.shares : null;
  const divs = (e?.divs || []).filter(d => h.date && d[0] > h.date && d[0] <= today());
  const recv = h.date ? divs.reduce((s, d) => s + d[1] * h.shares, 0) : null;
  const pl = isNum(mv) && isNum(costv) ? mv - costv : null;
  const tot = isNum(pl) ? pl + (recv || 0) : null;
  return { e, price, mv, costv, recv, ndiv: divs.length, pl, tot, ret: isNum(tot) && costv ? tot / costv * 100 : null };
}

function drawAll() { drawHold(); drawCash(); drawOverlap(); drawList(); }

function drawHold() {
  if (!hold.length) { $('#htbl').innerHTML = '<p class="small dim">尚無持股。在上方輸入，或在下方 ETF 一覽點「＋」。</p>'; return; }
  const rows = hold.map(h => ({ h, ...calc(h) }));
  const sum = k => rows.reduce((s, r) => s + (isNum(r[k]) ? r[k] : 0), 0);
  $('#htbl').innerHTML = `<div class="tbl-wrap"><table><thead><tr><th>代號</th><th>名稱</th><th class="n">股數</th><th class="n">成本</th><th class="n">現價</th><th class="n">市值</th>
    <th class="n">價差損益</th><th class="n">已領股息</th><th class="n">含息損益</th><th class="n">含息報酬</th><th class="n">近一年殖利率</th><th>配息</th><th>買進日</th><th></th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${esc(r.h.code)}</td><td>${esc(r.e?.name || '查無此 ETF')}</td><td class="n num">${fmt(r.h.shares)}</td><td class="n num">${fmt(r.h.cost, 2)}</td>
      <td class="n num">${fmt(r.price, 2)}</td><td class="n num">${fmt(r.mv)}</td><td class="n">${colored(r.pl)}</td>
      <td class="n num" title="${r.ndiv} 次除息">${r.h.date ? fmt(r.recv) : '<span class="dim">填買進日</span>'}</td><td class="n">${colored(r.tot)}</td><td class="n">${colored(r.ret, 2, '%')}</td>
      <td class="n num">${fmtU(r.e?.ttm_yield, 2, '%')}</td><td>${esc(r.e?.freq || '')}</td><td>${esc(r.h.date || '—')}</td><td><button data-del="${esc(r.h.code)}">刪除</button></td></tr>`).join('')}
    <tr><td colspan="5"><b>合計</b></td><td class="n num"><b>${fmt(sum('mv'))}</b></td><td class="n">${colored(sum('pl'))}</td><td class="n num">${fmt(sum('recv'))}</td><td class="n">${colored(sum('tot'))}</td>
      <td class="n">${colored(sum('costv') ? sum('tot') / sum('costv') * 100 : null, 2, '%')}</td><td colspan="4"></td></tr></tbody></table></div>
    <p class="small dim">現價為 ${esc(D.etf.date)} 收盤。除權息資料完整涵蓋 ${esc(D.etf.div_from || '—')} 起，更早買進的股息可能少算。股息以「除息日在買進日之後」計，未扣二代健保補充保費（單筆 ≥ 2 萬元扣 2.11%）與所得稅；價差未計手續費與證交稅。</p>`;
  $$('#htbl [data-del]').forEach(b => b.onclick = () => { hold = hold.filter(h => h.code !== b.dataset.del); store.set('etf.holdings', hold); drawAll(); });
}

function monthsAhead(n) {
  const out = [];
  const d = new Date();
  for (let i = 0; i < n; i++) { const x = new Date(d.getFullYear(), d.getMonth() + i, 1); out.push(`${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`); }
  return out;
}
function monthsBack(n) {
  const out = [];
  const d = new Date();
  for (let i = n - 1; i >= 0; i--) { const x = new Date(d.getFullYear(), d.getMonth() - i, 1); out.push(`${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`); }
  return out;
}

function drawCash() {
  const series = hold.map((h, i) => ({ h, e: etfOf(h.code), color: COLORS.c[i % 7] }));
  if (!series.length) { $('#pastChart').innerHTML = $('#futChart').innerHTML = '<p class="small dim">加入持股後顯示。</p>'; return; }
  const back = monthsBack(12), ahead = monthsAhead(12);
  const past = back.map(m => series.reduce((s, x) => s + (x.e?.divs || []).filter(d => d[0].startsWith(m) && (!x.h.date || d[0] > x.h.date) && d[0] <= today()).reduce((a, d) => a + d[1] * x.h.shares, 0), 0));
  plot($('#pastChart'), { x: back, xFmt: m => m.slice(2).replace('-', '/'), height: 200, legend: false,
    series: [{ name: '股息（元）', type: 'bar', color: COLORS.c[0], values: past }],
    tipFmt: i => `<b>${back[i]}</b><br>合計 ${fmt(past[i])} 元<br>` + series.map(x => {
      const v = (x.e?.divs || []).filter(d => d[0].startsWith(back[i]) && (!x.h.date || d[0] > x.h.date)).reduce((a, d) => a + d[1] * x.h.shares, 0);
      return v ? `${esc(x.h.code)}：${fmt(v)} 元` : '';
    }).filter(Boolean).join('<br>') });
  const fut = ahead.map(m => {
    const lastYear = `${+m.slice(0, 4) - 1}${m.slice(4)}`;
    return series.map(x => (x.e?.divs || []).filter(d => d[0].startsWith(lastYear)).reduce((a, d) => a + d[1] * x.h.shares, 0));
  });
  const totals = fut.map(a => a.reduce((s, v) => s + v, 0));
  plot($('#futChart'), { x: ahead, xFmt: m => m.slice(2).replace('-', '/'), height: 200, legend: false,
    series: [{ name: '推估股息（元）', type: 'bar', color: COLORS.c[2], values: totals }],
    tipFmt: i => `<b>${ahead[i]}（推估）</b><br>合計 ${fmt(totals[i])} 元<br>` + series.map((x, j) => fut[i][j] ? `${esc(x.h.code)}：${fmt(fut[i][j])} 元` : '').filter(Boolean).join('<br>') });
  const yr = totals.reduce((a, b) => a + b, 0);
  $('#futChart').insertAdjacentHTML('beforeend', `<p>未來 12 個月推估合計 <b class="num">${fmt(yr)}</b> 元，平均每月 <b class="num">${fmt(yr / 12)}</b> 元；
    ${totals.filter(v => v === 0).length} 個月沒有配息。</p>`);
}

function parseCons(txt) {
  const out = {};
  for (const line of (txt || '').split(/\n/)) {
    const m = line.trim().match(/^([0-9A-Za-z]{4,6})\S*[\s,\t]+.*?(-?[\d.]+)\s*%?\s*$/);
    if (m) out[m[1].toUpperCase()] = (out[m[1].toUpperCase()] || 0) + parseFloat(m[2]);
  }
  return out;
}

function drawOverlap() {
  const codes = hold.map(h => h.code);
  if (codes.length === 0) { $('#overlap').innerHTML = '<p class="small dim">加入持股後顯示。</p>'; return; }
  const W = Object.fromEntries(codes.map(c => [c, parseCons(cons[c])]));
  const ready = codes.filter(c => Object.keys(W[c]).length);
  let matrix = '';
  if (ready.length >= 2) {
    matrix = `<table style="width:auto"><thead><tr><th></th>${ready.map(c => `<th class="n">${esc(c)}</th>`).join('')}</tr></thead><tbody>
      ${ready.map(a => `<tr><th>${esc(a)}</th>${ready.map(b => {
        if (a === b) return '<td class="n dim">—</td>';
        const ov = Object.keys(W[a]).reduce((s, k) => s + Math.min(W[a][k], W[b][k] || 0), 0);
        const n = Object.keys(W[a]).filter(k => W[b][k]).length;
        return `<td class="n num" title="共同持股 ${n} 檔" style="background:rgba(51,140,237,${Math.min(0.6, ov / 100)})">${ov.toFixed(1)}%</td>`;
      }).join('')}</tr>`).join('')}</tbody></table>
      <p class="small dim">重疊度＝各成分股在兩檔 ETF 權重取較小值後加總（0% 完全不重疊、100% 完全相同）。</p>`;
  }
  const expo = {};
  for (const h of hold) {
    const r = calc(h);
    if (!isNum(r.mv)) continue;
    for (const [k, w] of Object.entries(W[h.code])) expo[k] = (expo[k] || 0) + r.mv * w / 100;
  }
  const totalMv = hold.reduce((s, h) => s + (calc(h).mv || 0), 0);
  const top = Object.entries(expo).sort((a, b) => b[1] - a[1]).slice(0, 15);
  $('#overlap').innerHTML = `
    <div class="note">ETF 成分股目前沒有官方的統一開放 API（各投信自行公布申購買回清單 PCF）。請到該 ETF 投信官網或證交所 ETF 專區複製「成分股代號＋權重%」貼到下方，每行一檔，例如「2330 台積電 45.2」。資料存在本機瀏覽器。</div>
    <div class="cols-2">${codes.map(c => `<div><b>${esc(c)} ${esc(etfOf(c)?.name || '')}</b> <span class="small dim">${Object.keys(W[c]).length} 檔、權重合計 ${Object.values(W[c]).reduce((a, b) => a + b, 0).toFixed(1)}%</span>
      <textarea data-c="${esc(c)}" rows="5" style="width:100%" placeholder="2330 台積電 45.2&#10;2317 鴻海 5.1">${esc(cons[c] || '')}</textarea></div>`).join('')}</div>
    ${ready.length >= 2 ? '<h3>兩兩重疊度</h3>' + matrix : '<p class="small dim">至少兩檔 ETF 填入成分股後計算重疊度。</p>'}
    ${top.length ? `<h3>合併後個股曝險（前 15 大）</h3><table style="width:auto"><thead><tr><th>代號</th><th class="n">曝險金額</th><th class="n">占總市值</th></tr></thead><tbody>
      ${top.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n num">${fmt(v)}</td><td class="n num">${fmtU(totalMv ? v / totalMv * 100 : null, 1, '%')}</td></tr>`).join('')}</tbody></table>` : ''}`;
  $$('#overlap textarea').forEach(t => t.onchange = () => { cons[t.dataset.c] = t.value; store.set('etf.constituents', cons); drawOverlap(); });
}

function drawList() {
  let rows = D.etf.rows.filter(e => e.close != null || e.divs.length);
  if (q) rows = rows.filter(e => e.code.includes(q.toUpperCase()) || (e.name || '').includes(q));
  rows = sortTable(rows, 'ttm_yield', -1);
  $('#elist').innerHTML = `<table><thead><tr><th></th><th>代號</th><th>名稱</th><th class="n">收盤</th><th class="n">近一年配息</th><th class="n">殖利率</th><th>頻率</th><th>除息月</th><th>最近除息</th><th>類型</th></tr></thead><tbody>
    ${rows.slice(0, 300).map(e => `<tr><td><button data-add="${esc(e.code)}" title="加入持股">＋</button></td><td>${esc(e.code)}</td><td>${esc(e.name)}</td><td class="n num">${fmt(e.close, 2)}</td>
      <td class="n num">${fmtU(e.ttm_cash, 3)}</td><td class="n num">${fmtU(e.ttm_yield, 2, '%')}</td><td>${esc(e.freq)}</td><td class="small">${e.months.join(',')}</td><td>${esc(e.last_ex || '—')}</td><td class="small dim">${esc((e.type || '').replace(/證券投資信託基金|交易所交易基金/g, ''))}</td></tr>`).join('')}
    </tbody></table><p class="small dim" style="padding:6px">殖利率＝近 365 天除息現金合計 ÷ 最新收盤；含上市與上櫃（債券 ETF 多在櫃買）。除權息資料回補近 2 年。</p>`;
  $$('#elist [data-add]').forEach(b => b.onclick = () => { $('#hc').value = b.dataset.add; $('#hs').focus(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
}
