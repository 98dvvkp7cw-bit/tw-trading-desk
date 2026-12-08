// 頁 1：現在 — K 線、價位階梯、消息/資金/籌碼、多空劇本
import { data, $, $$, h, esc, fmt, fmtS, colored, isNum, srcTag, store, fmtTime, COLORS } from '../util.js';
import { KChart, aggregateIntraday, aggregateDaily, MA_COLORS } from '../kchart.js';

let kc = null;
let D = {};
const st = Object.assign({ prod: 'tx', sess: 'day', per: 'D', news: 'tw' }, store.get('now.state', {}));
const LAYERS = [
  ['ma5', 'MA5', MA_COLORS[5]], ['ma10', 'MA10', MA_COLORS[10]], ['ma20', 'MA20', MA_COLORS[20]], ['ma60', 'MA60', MA_COLORS[60]],
  ['ma120', 'MA120', MA_COLORS[120]], ['ma240', 'MA240', MA_COLORS[240]], ['bb', '布林', '#00a888'], ['vol', '成交量', '#8b95a5'],
  ['ladder', '前高低', '#8b95a5'], ['gaps', '缺口', '#d28e05'], ['vp', '密集區', '#d28e05'], ['walls', '選擇權牆', COLORS.up], ['sigma', '±1σ', '#e24d8b'],
];
const layers = Object.assign({ ma5: true, ma20: true, ma60: true, vol: true, vp: true, walls: true }, store.get('now.layers', {}));
const PERIODS = [['1', '1分'], ['5', '5分'], ['15', '15分'], ['60', '60分'], ['D', '日'], ['W', '週'], ['M', '月']];

export async function render(view) {
  view.innerHTML = `
  <div class="now-grid">
    <section class="card now-chart">
      <header>
        <div class="seg" id="prod"><button data-v="tx">台指期</button><button data-v="taiex">加權指數</button></div>
        <div class="seg" id="sess"><button data-v="day">日盤</button><button data-v="night">夜盤</button><button data-v="all">全盤</button></div>
        <div class="seg" id="per">${PERIODS.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div>
        <span id="chartSrc" class="src"></span>
      </header>
      <div class="body flush" style="display:flex;flex-direction:column">
        <div class="chips" id="layers" style="padding:6px 8px">${LAYERS.map(([k, l, c]) => `<button class="chip" data-k="${k}"><i style="background:${c}"></i>${l}</button>`).join('')}</div>
        <div class="chart-wrap"><div class="chart-legend" id="klegend"></div><div class="kc" id="kc"></div></div>
        <div id="chartNote" class="small muted" style="padding:4px 8px"></div>
      </div>
    </section>
    <div class="now-side">
      <section class="card">
        <header><h2>價位階梯</h2><div class="seg" id="ladProd"><button data-v="tx">台指期</button><button data-v="taiex">加權</button></div><span class="src" id="ladSrc"></span></header>
        <div class="body flush" id="ladder"></div>
      </section>
      <section class="card">
        <header><h2>今日多空劇本</h2><span id="pbBadge"></span><span class="src" id="pbSrc"></span></header>
        <div class="body" id="playbook"></div>
      </section>
    </div>
    <div class="now-info">
      <section class="card"><header><h2>消息面</h2><div class="seg" id="newsTab"><button data-v="tw">台股</button><button data-v="head">頭條</button><button data-v="world">國際</button></div><span class="src" id="newsSrc"></span></header><div class="body" id="news"></div></section>
      <section class="card"><header><h2>主力資金</h2><span class="src" id="flowSrc"></span></header><div class="body" id="flows"></div></section>
      <section class="card"><header><h2>散戶籌碼</h2><span class="src" id="retailSrc"></span></header><div class="body" id="retail"></div></section>
    </div>
  </div>`;
  bindSeg('#prod', 'prod', () => { st.ladProd = st.prod; drawChart(); drawLadder(); });
  bindSeg('#sess', 'sess', drawChart);
  bindSeg('#per', 'per', drawChart);
  bindSeg('#ladProd', 'ladProd', drawLadder);
  bindSeg('#newsTab', 'news', drawNews);
  $$('#layers .chip').forEach(b => {
    b.classList.toggle('on', !!layers[b.dataset.k]);
    b.onclick = () => { layers[b.dataset.k] = !layers[b.dataset.k]; b.classList.toggle('on'); store.set('now.layers', layers); drawChart(false); };
  });
  await load();
}

function bindSeg(sel, key, fn) {
  const el = $(sel);
  if (!st[key]) st[key] = key === 'ladProd' ? st.prod : st[key];
  $$('button', el).forEach(b => {
    b.classList.toggle('on', b.dataset.v === st[key]);
    b.onclick = () => {
      st[key] = b.dataset.v;
      $$('button', el).forEach(x => x.classList.toggle('on', x === b));
      store.set('now.state', st);
      fn();
    };
  });
}

async function load() {
  const names = ['market', 'intraday', 'ladder', 'playbook', 'flows', 'news', 'sources', 'options'];
  const res = await Promise.allSettled(names.map(n => data(n)));
  names.forEach((n, i) => D[n] = res[i].status === 'fulfilled' ? res[i].value : null);
  if (!$('#kc')) return;  // 使用者已切換到其他頁
  if (!D.market) { $('#kc').innerHTML = '<p class="nodata" style="padding:20px">市場資料尚未產生</p>'; return; }
  drawChart();
  drawLadder();
  drawPlaybook();
  drawNews();
  drawFlows();
  drawRetail();
}
export async function refresh() { D = {}; await load(); }
export function destroy() { if (kc) { kc.destroy(); kc = null; } }

// ---------------- K 線 ----------------
function txDaily(sess) {
  const day = D.market.tx_day.rows.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }));
  const night = D.market.tx_night.rows.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }));
  if (sess === 'day') return day;
  if (sess === 'night') return night;
  const nm = new Map(night.map(b => [b.t, b]));
  const dm = new Map(day.map(b => [b.t, b]));
  return [...new Set([...nm.keys(), ...dm.keys()])].sort().map(t => {
    const n = nm.get(t), d = dm.get(t);
    if (n && d) return { t, o: n.o, h: Math.max(n.h, d.h), l: Math.min(n.l, d.l), c: d.c, v: (n.v || 0) + (d.v || 0) };
    return { ...(d || n) };
  });
}

function drawChart(fit = true) {
  const S = D.sources?.sources;
  const isTx = st.prod === 'tx';
  $('#sess').style.display = isTx ? '' : 'none';
  $$('#per button').forEach(b => { b.disabled = !isTx && b.dataset.v === '1'; });
  let per = st.per;
  if (!isTx && per === '1') per = '5';
  let bars = [], note = '', srcKeys;
  const intra = /^\d+$/.test(per);
  if (isTx) {
    if (intra) {
      const I = D.intraday || {};
      let b1 = st.sess === 'day' ? I.tx_1m_day : st.sess === 'night' ? I.tx_1m_night : [...(I.tx_1m_night || []), ...(I.tx_1m_day || [])].sort((a, b) => a[0] - b[0]);
      b1 = (b1 || []).map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }));
      bars = aggregateIntraday(b1, +per);
      srcKeys = ['tx_1m'];
      note = '分 K 由期交所「每日期貨每筆成交資料」彙整（近月契約），期交所於盤後公布，非即時。';
      if (!bars.length) note = '台指期分 K 尚無資料：期交所逐筆資料於盤後公布，系統每日累積。請改看日 K。';
    } else {
      bars = aggregateDaily(txDaily(st.sess), per);
      srcKeys = ['tx_daily'];
      note = `近月連續（換月未做價差調整）。${st.sess === 'night' ? '夜盤日期為期交所歸屬之交易日（前一日 15:00 至當日 05:00）。' : st.sess === 'all' ? '全盤＝夜盤＋日盤合併為一根。' : ''}`;
    }
  } else {
    if (intra) {
      const b5 = (D.intraday?.taiex_5m || []).map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: 0 }));
      bars = aggregateIntraday(b5, +per);
      srcKeys = ['taiex_5m'];
      note = '加權指數分 K：Yahoo Finance（非官方），盤中約每 10 分鐘更新。';
    } else {
      bars = aggregateDaily(D.market.taiex.rows.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] })), per);
      srcKeys = ['taiex_daily', 'taiex_amount'];
      note = '成交量欄為集中市場成交金額（億元）。';
    }
  }
  bars = bars.filter(b => isNum(b.o) && isNum(b.c));
  $('#chartSrc').innerHTML = srcTag(srcKeys, S);
  $('#chartNote').textContent = note;
  if (!kc) kc = new KChart($('#kc'), { legendEl: $('#klegend') });
  const lad = D.ladder?.[isTx ? 'tx' : 'taiex'];
  kc.setData(bars.length ? bars : [], {
    layers: { ...layers, walls: layers.walls && isTx, sigma: layers.sigma && isTx },
    levels: lad?.levels || [], vpBins: lad?.vp_bins, vpNodes: (lad?.levels || []).filter(l => l.kind === 'vp').map(l => ({ mid: l.price })),
    precision: isTx ? 0 : 2, fit, visible: intra ? 200 : per === 'D' ? 130 : 100,
  });
}

// ---------------- 價位階梯 ----------------
const KIND = { prev: '前高低', ma: '均線', range: '區間', gap: '缺口', vp: '密集區', wall: '選擇權牆', sigma: '預期波動' };
function drawLadder() {
  const prod = st.ladProd || st.prod;
  $$('#ladProd button').forEach(b => b.classList.toggle('on', b.dataset.v === prod));
  const lad = D.ladder?.[prod];
  const S = D.sources?.sources;
  $('#ladSrc').innerHTML = srcTag(prod === 'tx' ? ['tx_daily', 'txo'] : ['taiex_daily'], S);
  if (!lad) { $('#ladder').innerHTML = '<p class="nodata" style="padding:10px">無資料</p>'; return; }
  const sigma = D.playbook?.sigma_day;
  const rows = [];
  let inserted = false;
  const curRow = `<tr class="cur"><td class="n num">${fmt(lad.price, prod === 'tx' ? 0 : 2)}</td><td colspan="4">現價（${lad.date || ''}${lad.session === 'night' ? ' 夜盤' : ''}）</td></tr>`;
  const maxAbs = Math.max(...lad.levels.map(l => Math.abs(l.dist_pct || 0)), 0.1);
  for (const l of lad.levels) {
    if (!inserted && l.price < lad.price) { rows.push(curRow); inserted = true; }
    const w = Math.min(100, Math.abs(l.dist_pct) / maxAbs * 100);
    const near = isNum(sigma) && prod === 'tx' && Math.abs(l.dist) <= sigma;
    rows.push(`<tr title="${esc(l.note || '')}"><td class="n num">${fmt(l.price, prod === 'tx' ? 0 : 2)}</td>
      <td>${esc(l.label)}${near ? ' <span class="badge neu" title="在 1 日σ 內">近</span>' : ''}</td><td><span class="kind">${KIND[l.kind] || l.kind}</span></td>
      <td class="n num ${l.dist > 0 ? 'up' : 'down'}">${fmtS(l.dist, prod === 'tx' ? 0 : 1)}</td><td class="n num muted">${fmtS(l.dist_pct, 2)}%</td></tr>`);
  }
  if (!inserted) rows.push(curRow);
  $('#ladder').innerHTML = `<table class="ladder"><thead><tr><th class="n">價位</th><th>名稱</th><th>類型</th><th class="n">距離</th><th class="n">%</th></tr></thead><tbody>${rows.join('')}</tbody></table>
    <p class="small dim" style="padding:4px 8px">滑過列可看說明（缺口範圍、密集區占量、牆的契約）。密集區：${esc(lad.vp_src || '')}。「近」＝在 1 日σ（${fmt(sigma)} 點）內。</p>`;
  const cur = $('#ladder tr.cur');
  const body = $('#ladder');
  if (cur && body.scrollHeight > body.clientHeight) body.scrollTop = cur.offsetTop - body.clientHeight / 2;
}

// ---------------- 劇本 ----------------
function drawPlaybook() {
  const pb = D.playbook;
  const el = $('#playbook');
  $('#pbSrc').innerHTML = srcTag(['tx_daily', 'inst_fut', 'pcr', 'txo'], D.sources?.sources);
  if (!pb?.ok) { el.innerHTML = `<p class="nodata">${esc(pb?.reason || '無資料')}</p>`; return; }
  $('#pbBadge').innerHTML = `<span class="badge ${pb.bias === '偏多' ? 'bull' : pb.bias === '偏空' ? 'bear' : 'neu'}">${pb.bias}（${pb.score > 0 ? '+' : ''}${pb.score}）</span>`;
  el.innerHTML = `
    <div class="small muted" style="margin-bottom:6px">依據 ${esc(pb.as_of)} 收盤資料（台指期 ${fmt(pb.price)}）；1 日σ ≈ ${fmt(pb.sigma_day)} 點</div>
    ${pb.scenarios.map(s => `<div class="scen s-${s.side}"><div class="t">${s.side === '多' ? '▲' : s.side === '空' ? '▼' : '◆'} ${esc(s.title)}</div>
      <dl><dt>觸發</dt><dd>${esc(s.trigger)}</dd><dt>目標</dt><dd>${esc(s.target)}</dd><dt>失效</dt><dd>${esc(s.invalid)}</dd></dl></div>`).join('')}
    <details><summary>多空分數怎麼算（${pb.factors.length} 項）</summary>
      ${pb.factors.map(f => `<div class="factor"><span>${esc(f.name)}<br><span class="small dim">${esc(f.why)}</span></span><b class="${f.score > 0 ? 'up' : f.score < 0 ? 'down' : 'flat'}">${f.score > 0 ? '+1' : f.score < 0 ? '−1' : '0'}</b></div>`).join('')}
      <p class="small dim">${esc(pb.method)}</p>
      <p class="small"><a href="#/research">→ 研究頁：這些因子與過去劇本的命中紀錄</a></p>
    </details>`;
}

// ---------------- 消息面 ----------------
function drawNews() {
  const n = D.news;
  $('#newsSrc').innerHTML = srcTag(['news', 'global'], D.sources?.sources);
  if (!n) { $('#news').innerHTML = '<p class="nodata">無資料</p>'; return; }
  const g = (n.global || []).map(x => x.error ? `<span class="chip">${esc(x.name)} <span class="nodata">無資料</span></span>` :
    `<span class="chip" title="${esc(x.symbol)} ${fmtTime(new Date(x.time * 1000).toISOString())}">${esc(x.name)} <span class="num">${fmt(x.last, x.last < 100 ? 2 : 0)}</span> ${colored(x.chg_pct, 2, '%')}</span>`).join('');
  const cat = { tw: ['tw_stock', 'tw_quo'], head: ['headline'], world: ['wd_stock'] }[st.news];
  const items = (n.items || []).filter(x => cat.includes(x.cat)).slice(0, 40);
  $('#news').innerHTML = `<div class="chips" style="margin-bottom:6px">${g}</div>` + (items.length ? items.map(x => `
    <div class="news-item"><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>
    <div class="meta">${fmtTime(new Date(x.t * 1000).toISOString())}${x.stocks.length ? ' · ' + x.stocks.map(s => `<a href="#/screener?code=${esc(s.code)}">${esc(s.name)}</a>`).join(' ') : ''}</div></div>`).join('') : '<p class="nodata">無資料</p>');
}

function miniBars(vals, { signed = true } = {}) {
  const v = vals.filter(isNum);
  if (!v.length) return '';
  const mx = Math.max(...v.map(Math.abs)) || 1;
  return `<div class="mini-bars" title="近 ${vals.length} 日">${vals.map(x => isNum(x) ? `<i style="height:${Math.max(2, Math.abs(x) / mx * 26)}px;background:${!signed ? '#338ced' : x >= 0 ? COLORS.up : COLORS.down};align-self:${signed ? (x >= 0 ? 'flex-end' : 'flex-start') : 'flex-end'}"></i>` : '<i></i>').join('')}</div>`;
}

// ---------------- 主力資金 ----------------
function drawFlows() {
  const f = D.flows;
  $('#flowSrc').innerHTML = srcTag(['inst_fut', 'stocks_daily', 'inst_opt', 'large_traders'], D.sources?.sources);
  if (!f) { $('#flows').innerHTML = '<p class="nodata">無資料</p>'; return; }
  const fut = f.fut_inst || [];
  const a = fut[fut.length - 1] || {}, b = fut[fut.length - 2] || {};
  const d = k => isNum(a[k]) && isNum(b[k]) ? a[k] - b[k] : null;
  const sp = f.spot_inst?.[f.spot_inst.length - 1];
  const op = f.opt_inst?.[f.opt_inst.length - 1];
  const lg = f.large?.[f.large.length - 1];
  $('#flows').innerHTML = `
    <div class="small muted">台指期淨未平倉（口）· ${esc(a.date || '無資料')}</div>
    <div class="kv">
      <span>外資</span>${colored(a.foreign)}<span class="v small">${colored(d('foreign'))}</span>
      <span>投信</span>${colored(a.trust)}<span class="v small">${colored(d('trust'))}</span>
      <span>自營商</span>${colored(a.dealer)}<span class="v small">${colored(d('dealer'))}</span>
    </div>
    ${miniBars(fut.slice(-30).map(x => x.foreign))}
    <div class="small dim">外資淨部位近 30 日（紅＝淨多、綠＝淨空）</div>
    <h3>現貨三大法人買賣超（億元）· ${esc(sp?.date || '無資料')}</h3>
    <div class="kv"><span>外資</span>${colored(sp?.foreign, 1)}<span></span><span>投信</span>${colored(sp?.trust, 1)}<span></span><span>自營商</span>${colored(sp?.dealer, 1)}<span></span></div>
    <h3>外資臺指選擇權淨未平倉金額（千元）· ${esc(op?.date || '無資料')}</h3>
    <div class="kv"><span>買權</span>${colored(op?.foreign_call_amt)}<span></span><span>賣權</span>${colored(op?.foreign_put_amt)}<span></span></div>
    <h3>大額交易人（台指期 TX+MTX/4，全月份）· ${esc(lg?.date || '無資料')}</h3>
    <div class="kv"><span>前五大淨部位</span>${colored(lg?.top5_net)}<span></span><span>前十大淨部位</span>${colored(lg?.top10_net)}<span></span><span>前十大特定法人</span>${colored(lg?.inst_top10_net)}<span></span></div>`;
}

// ---------------- 散戶籌碼 ----------------
function drawRetail() {
  const f = D.flows;
  $('#retailSrc').innerHTML = srcTag(['inst_fut', 'tx_daily', 'stocks_daily', 'pcr'], D.sources?.sources);
  if (!f) { $('#retail').innerHTML = '<p class="nodata">無資料</p>'; return; }
  const r = f.retail || [];
  const a = r[r.length - 1], b = r[r.length - 2];
  const m = f.margin || [];
  const mm = m[m.length - 1];
  const p = f.pcr?.[f.pcr.length - 1];
  $('#retail').innerHTML = `
    <div class="small muted">小台散戶多空比 · ${esc(a?.date || '無資料')}</div>
    <div class="kv"><span>多空比</span><b>${colored(a?.ratio, 2, '%')}</b><span class="v small">${colored(a && b ? a.ratio - b.ratio : null, 2)}</span>
      <span>散戶淨口數</span>${colored(a?.retail_net)}<span></span><span>小台總未平倉</span><span class="num">${fmt(a?.oi)}</span><span></span></div>
    ${miniBars(r.slice(-30).map(x => x.ratio))}
    <div class="small dim">算法：−(三大法人小台淨未平倉) ÷ 小台全市場未平倉。正值＝散戶偏多。</div>
    <h3>融資融券（上市）· ${esc(mm?.date || '無資料')}</h3>
    <div class="kv"><span>融資餘額（億）</span><span class="num">${fmt(mm?.fin_amt, 1)}</span><span class="v small">${colored(mm?.fin_chg, 1)}</span>
      <span>融券餘額（張）</span><span class="num">${fmt(mm?.short)}</span><span class="v small">${colored(mm?.short_chg)}</span></div>
    ${miniBars(m.slice(-30).map(x => x.fin_chg))}
    <div class="small dim">融資每日增減（億）</div>
    <h3>臺指選擇權 P/C 比 · ${esc(p?.date || '無資料')}</h3>
    <div class="kv"><span>未平倉比</span><span class="num">${fmt(p?.oi_ratio, 1)}%</span><span></span><span>成交量比</span><span class="num">${fmt(p?.vol_ratio, 1)}%</span><span></span></div>`;
}
