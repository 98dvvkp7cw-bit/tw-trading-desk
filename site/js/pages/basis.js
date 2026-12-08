// 頁 5：依據 — 每個數字的來源與更新時間、事件日曆、未平倉分布、預期波動區間、完整圖表
import { data, $, $$, esc, fmt, fmtU, fmtS, isNum, timeAgo, fmtTime, COLORS, store } from '../util.js';
import { plot, oiMirror } from '../svg.js';

let D = {};
let evFilter = store.get('basis.ev', 'all');

export async function render(view, params) {
  const names = ['sources', 'events', 'options', 'flows', 'market', 'ladder'];
  const res = await Promise.allSettled(names.map(n => data(n)));
  names.forEach((n, i) => D[n] = res[i].status === 'fulfilled' ? res[i].value : null);
  view.innerHTML = `<div class="page">
    <nav class="subtabs"><a href="#/basis?s=src">資料來源</a>｜<a href="#/basis?s=cal">事件日曆</a>｜<a href="#/basis?s=oi">未平倉分布</a>｜<a href="#/basis?s=iv">預期波動區間</a>｜<a href="#/basis?s=charts">完整圖表</a>｜<a href="#/basis?s=method">計算方法</a></nav>
    <section class="card" id="s-src"><header><h2>資料來源與更新狀態</h2><span class="src small">網站資料產出：${esc(fmtTime(D.sources?.generated))}（${timeAgo(D.sources?.generated)}）</span></header><div class="body flush tbl-wrap" id="srcTbl"></div></section>
    <section class="card" id="s-cal"><header><h2>事件日曆</h2><div class="chips" id="evf"></div></header><div class="body" id="cal"></div></section>
    <div class="cols-2">
      <section class="card" id="s-oi"><header><h2>臺指選擇權未平倉分布</h2><select id="oiExp"></select></header><div class="body"><div id="oiInfo" class="small muted"></div><div id="oi" style="max-height:640px;overflow:auto"></div></div></section>
      <section class="card" id="s-iv"><header><h2>預期波動區間</h2></header><div class="body"><div id="ivTbl" style="overflow-x:auto"></div><h3>隱含波動走勢（價平）</h3><div id="ivHist"></div><h3>選擇權牆位置 vs 台指期（近週契約）</h3><div id="wallHist"></div></div></section>
    </div>
    <section class="card" id="s-charts"><header><h2>完整圖表</h2></header><div class="body"><div class="cols-2" id="charts"></div></div></section>
    <section class="card" id="s-method"><header><h2>計算方法</h2></header><div class="body" id="method"></div></section>
  </div>`;
  drawSources(params?.get('src'));
  drawCal();
  drawOI();
  drawIV();
  drawCharts();
  drawMethod();
  update(params);
}
export function update(params) {
  const s = params?.get('s') || (params?.get('src') ? 'src' : null);
  if (s) document.getElementById('s-' + s)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (params?.get('src')) drawSources(params.get('src'));
}

function drawSources(hl) {
  const S = D.sources?.sources || {};
  const rows = Object.entries(S).sort((a, b) => (a[1].status === 'ok') - (b[1].status === 'ok') || a[0].localeCompare(b[0]));
  $('#srcTbl').innerHTML = `<table><thead><tr><th>狀態</th><th>資料集</th><th>提供單位</th><th>資料日</th><th>最後成功抓取</th><th>更新頻率</th><th>說明 / 錯誤</th><th>原始網址</th></tr></thead><tbody>
    ${rows.map(([k, s]) => `<tr id="src-${esc(k)}" class="${k === hl ? 'sel' : ''}"><td>${s.status === 'ok' ? '<span class="badge valid">正常</span>' : '<span class="badge reverse">失敗</span>'}</td>
      <td><b>${esc(s.name)}</b><br><span class="small dim">${esc(k)}</span></td><td>${esc(s.provider)}</td><td class="num">${esc(s.as_of || '—')}</td>
      <td class="small">${s.last_success ? `${esc(fmtTime(s.last_success))}<br><span class="dim">${timeAgo(s.last_success)}</span>` : '<span class="nodata">從未成功</span>'}</td>
      <td class="small">${esc(s.schedule || '')}</td>
      <td class="small" style="white-space:normal;min-width:220px">${s.status !== 'ok' ? `<span class="warn">最後一次（${esc(fmtTime(s.last_attempt))}）失敗：${esc(s.error)}</span><br>` : ''}${esc(s.note || '')}</td>
      <td class="small" style="white-space:normal">${String(s.url).split(' ; ').map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.replace(/^https?:\/\//, '').slice(0, 60))}</a>`).join('<br>')}</td></tr>`).join('')}
    </tbody></table>
    <p class="small dim" style="padding:6px 10px">失敗時網站繼續顯示上一次成功的資料，並在各區塊來源標籤加 ⚠。所有數字皆可由「原始網址」查證；沒有任何以估計值填補的欄位。</p>`;
  if (hl) document.getElementById('src-' + hl)?.scrollIntoView({ block: 'center' });
}

function drawCal() {
  const ev = D.events?.events || [];
  const types = ['all', ...new Set(ev.map(e => e.type))];
  $('#evf').innerHTML = types.map(t => `<button class="chip ${t === evFilter ? 'on' : ''}" data-t="${esc(t)}">${t === 'all' ? '全部' : esc(t)}</button>`).join('');
  $$('#evf .chip').forEach(b => b.onclick = () => { evFilter = b.dataset.t; store.set('basis.ev', evFilter); drawCal(); });
  const today = new Date().toISOString().slice(0, 10);
  const list = ev.filter(e => evFilter === 'all' || e.type === evFilter).filter(e => e.date >= today).slice(0, 150);
  const by = {};
  list.forEach(e => (by[e.date] ||= []).push(e));
  // 同一天的除權息合併成一列
  for (const d of Object.keys(by)) {
    const ex = by[d].filter(e => e.type === '除權息');
    if (ex.length > 1) {
      by[d] = by[d].filter(e => e.type !== '除權息').concat([{ type: '除權息', title: `${ex.length} 檔除權息`, detail: '',
        html: ex.map(e => `<a href="#/screener?code=${esc(e.code)}" title="${esc(e.detail)}">${esc(e.title.replace(/ 除.*$/, ''))}</a>`).join('、') }]);
    }
  }
  const wd = d => '日一二三四五六'[new Date(d + 'T00:00:00Z').getUTCDay()];
  const badge = t => ({ '結算': 'bull', '休市/開市': 'reverse', '國際': 'valid', '除權息': 'neu', '公告': 'neu' }[t] || 'neu');
  $('#cal').innerHTML = Object.keys(by).length ? `<table><tbody>${Object.entries(by).map(([d, es]) => es.map((e, i) => `<tr>
    ${i === 0 ? `<td rowspan="${es.length}" class="num" style="vertical-align:top"><b>${d.slice(5)}</b>（${wd(d)}）</td>` : ''}
    <td><span class="badge ${badge(e.type)}">${esc(e.type)}</span></td><td>${e.code ? `<a href="#/screener?code=${esc(e.code)}">${esc(e.title)}</a>` : esc(e.title)}</td><td class="small muted" style="white-space:normal">${e.html || esc(e.detail || '')}</td></tr>`).join('')).join('')}</tbody></table>
    <p class="small dim">來源：證交所休市表與除權息預告、櫃買中心除權息預告、期交所掛牌契約到期日、聯準會 2026 年會議時程；標「規則推算」者依法規或交易規則推得，以主管機關公告為準。</p>` : '<p class="nodata">無資料</p>';
}

function drawOI() {
  const O = D.options;
  if (!O?.ok) { $('#oi').innerHTML = '<p class="nodata">無資料</p>'; return; }
  $('#oiExp').innerHTML = O.chains.map(c => `<option value="${esc(c.code)}">${esc(c.code)}（到期 ${esc(c.exp)}）</option>`).join('');
  const draw = () => {
    const c = O.chains.find(x => x.code === $('#oiExp').value);
    const F = c.forward;
    const rows = c.rows.filter(r => r[0] >= F * 0.88 && r[0] <= F * 1.12 && ((r[3] || 0) + (r[7] || 0)) > 0).map(r => ({ k: r[0], call: r[3] || 0, put: r[7] || 0 }));
    const otmC = rows.filter(r => r.k >= F), otmP = rows.filter(r => r.k <= F);
    const cw = otmC.reduce((b, r) => r.call > (b?.call ?? -1) ? r : b, null), pw = otmP.reduce((b, r) => r.put > (b?.put ?? -1) ? r : b, null);
    const tc = c.rows.reduce((s, r) => s + (r[3] || 0), 0), tp = c.rows.reduce((s, r) => s + (r[7] || 0), 0);
    $('#oiInfo').innerHTML = `資料日 ${esc(O.date)}｜遠期價 ${fmt(F)}｜買權總 OI ${fmt(tc)}、賣權總 OI ${fmt(tp)}（P/C ${fmtU(tc ? tp / tc * 100 : null, 1, '%')}）｜
      價外最大買權 <b class="up">${cw?.k ?? '—'}</b>（${fmt(cw?.call)} 口）、價外最大賣權 <b class="down">${pw?.k ?? '—'}</b>（${fmt(pw?.put)} 口）｜顯示遠期價 ±12% 內`;
    oiMirror($('#oi'), rows, { price: F, walls: { call: cw?.k, put: pw?.k } });
  };
  $('#oiExp').value = (O.chains.find(c => /^\d+$/.test(c.code)) || O.chains[0]).code;
  $('#oiExp').onchange = draw;
  draw();
}

function drawIV() {
  const O = D.options;
  if (!O?.ok) { $('#ivTbl').innerHTML = '<p class="nodata">無資料</p>'; return; }
  $('#ivTbl').innerHTML = `<table><thead><tr><th>契約</th><th>到期</th><th class="n">天數</th><th class="n">遠期價</th><th class="n">價平</th><th class="n">跨式價</th><th class="n">IV</th><th>±1σ 區間</th><th>跨式區間</th></tr></thead><tbody>
    ${O.chains.map(c => {
      const r = c.rows.find(x => x[0] === c.atm);
      const ivs = [r?.[11], r?.[12]].filter(isNum);
      const iv = ivs.length ? ivs.reduce((a, b) => a + b) / ivs.length : null;
      const st = isNum(r?.[2]) && isNum(r?.[6]) ? r[2] + r[6] : null;
      const sg = iv && c.T_days > 0 ? c.forward * iv * Math.sqrt(c.T_days / 365) : null;
      return `<tr><td>${esc(c.code)}</td><td>${esc(c.exp)}</td><td class="n num">${c.T_days}</td><td class="n num">${fmt(c.forward)}</td><td class="n num">${fmt(c.atm)}</td>
        <td class="n num">${fmt(st, 1)}</td><td class="n num">${fmtU(iv ? iv * 100 : null, 1, '%')}</td>
        <td class="num">${sg ? `${fmt(c.forward - sg)} ～ ${fmt(c.forward + sg)}` : '<span class="nodata">無資料</span>'}</td>
        <td class="num">${st ? `${fmt(c.forward - st)} ～ ${fmt(c.forward + st)}` : '<span class="nodata">無資料</span>'}</td></tr>`;
    }).join('')}</tbody></table>
    <p class="small dim">±1σ：遠期價 × IV × √(天數/365)，約 68% 機率落在區間內（假設對數常態）。跨式區間：遠期價 ± 價平買權＋賣權結算價，約 1σ 的 0.8 倍。</p>`;
  const H = O.history || [];
  plot($('#ivHist'), { x: H.map(h => h.date), xFmt: d => d.slice(5), height: 170, yFmt: v => v.toFixed(0) + '%',
    series: [{ name: '近週契約 IV', color: COLORS.c[0], values: H.map(h => h.near?.iv ? h.near.iv * 100 : null) },
      { name: '近月契約 IV', color: COLORS.c[1], values: H.map(h => h.month?.iv ? h.month.iv * 100 : null) }] });
  const tx = new Map((D.market?.tx_day?.rows || []).map(r => [r[0], r[4]]));
  plot($('#wallHist'), { x: H.map(h => h.date), xFmt: d => d.slice(5), height: 190,
    series: [{ name: '買權牆', color: COLORS.up, values: H.map(h => h.near?.call_wall ?? null), dash: '4 3' },
      { name: '台指期日盤收盤', color: '#e6e9ef', values: H.map(h => tx.get(h.date) ?? null) },
      { name: '賣權牆', color: COLORS.down, values: H.map(h => h.near?.put_wall ?? null), dash: '4 3' }] });
}

function drawCharts() {
  const F = D.flows;
  const el = $('#charts');
  if (!F) { el.innerHTML = '<p class="nodata">無資料</p>'; return; }
  const box = (id, title, note) => `<div><h3>${title}</h3><div id="${id}"></div>${note ? `<p class="small dim">${note}</p>` : ''}</div>`;
  el.innerHTML = [
    box('cTx', '台指期近月日盤收盤（與下圖同期）'),
    box('cFut', '三大法人台指期淨未平倉（口）', '來源：期交所三大法人－區分各期貨契約'),
    box('cRetail', '小台散戶多空比（%）', '−(三大法人小台淨未平倉) ÷ 小台全市場未平倉'),
    box('cPcr', '臺指選擇權 P/C 未平倉比（%）', '>100 代表賣權未平倉多於買權'),
    box('cSpot', '現貨三大法人買賣超（億元）', '來源：證交所 BFI82U（上市）'),
    box('cMargin', '上市融資餘額（億元）', '來源：證交所信用交易統計'),
    box('cOpt', '外資臺指選擇權淨未平倉金額（千元）', '買權淨額為正＝外資買權偏多方；賣權淨額為正＝外資買進賣權（避險/看空）'),
    box('cLarge', '大額交易人前十大淨部位（台指期，口）', '期交所 OpenAPI 只提供最新一日，系統逐日累積'),
  ].join('');
  const fut = F.fut_inst.slice(-120);
  const dates = fut.map(r => r.date);
  const tx = new Map((D.market?.tx_day?.rows || []).map(r => [r[0], r[4]]));
  const xf = d => d.slice(5);
  plot($('#cTx'), { x: dates, xFmt: xf, height: 170, legend: false, series: [{ name: '台指期', color: '#e6e9ef', values: dates.map(d => tx.get(d) ?? null) }] });
  plot($('#cFut'), { x: dates, xFmt: xf, height: 170, zero: true, series: [
    { name: '外資', color: COLORS.c[0], values: fut.map(r => r.foreign) }, { name: '投信', color: COLORS.c[1], values: fut.map(r => r.trust) },
    { name: '自營商', color: COLORS.c[5], values: fut.map(r => r.dealer) }] });
  const rr = F.retail.slice(-120);
  plot($('#cRetail'), { x: rr.map(r => r.date), xFmt: xf, height: 170, legend: false, zero: true, series: [{ name: '散戶多空比', color: COLORS.c[3], values: rr.map(r => r.ratio) }] });
  const pc = F.pcr.slice(-120);
  plot($('#cPcr'), { x: pc.map(r => r.date), xFmt: xf, height: 170, legend: false, refY: [{ y: 100, label: '100' }], series: [{ name: 'P/C OI', color: COLORS.c[2], values: pc.map(r => r.oi_ratio) }] });
  const sp = F.spot_inst.slice(-60);
  plot($('#cSpot'), { x: sp.map(r => r.date), xFmt: xf, height: 170, series: [
    { name: '外資', type: 'bar', color: COLORS.c[0], values: sp.map(r => r.foreign) }, { name: '投信', type: 'bar', color: COLORS.c[1], values: sp.map(r => r.trust) },
    { name: '自營商', type: 'bar', color: COLORS.c[5], values: sp.map(r => r.dealer) }] });
  const mg = F.margin;
  plot($('#cMargin'), { x: mg.map(r => r.date), xFmt: xf, height: 170, legend: false, series: [{ name: '融資餘額', color: COLORS.c[4], values: mg.map(r => r.fin_amt) }] });
  const op = F.opt_inst.slice(-120);
  plot($('#cOpt'), { x: op.map(r => r.date), xFmt: xf, height: 170, zero: true, yFmt: v => (v / 1e6).toFixed(1) + '億', series: [
    { name: '外資買權淨額', color: COLORS.up, values: op.map(r => r.foreign_call_amt) }, { name: '外資賣權淨額', color: COLORS.down, values: op.map(r => r.foreign_put_amt) }] });
  const lg = F.large;
  if (lg.length >= 2) plot($('#cLarge'), { x: lg.map(r => r.date), xFmt: xf, height: 170, zero: true, series: [
    { name: '前十大', color: COLORS.c[0], values: lg.map(r => r.top10_net) }, { name: '前十大特定法人', color: COLORS.c[1], values: lg.map(r => r.inst_top10_net) }] });
  else $('#cLarge').innerHTML = `<p class="small">${lg.length ? `${esc(lg[0].date)}：前五大 ${fmtS(lg[0].top5_net)}、前十大 ${fmtS(lg[0].top10_net)} 口` : '無資料'}；累積 2 日以上顯示走勢。</p>`;
}

function drawMethod() {
  $('#method').innerHTML = `<ul class="err-list">
    <li><b>價位階梯</b>：前日高低收取最近一個完整交易時段；均線為日收盤簡單平均；「缺口」為當日最低 &gt; 前日最高（或最高 &lt; 前日最低）且之後未被完全回補的區間（部分回補會縮小）；
      「密集區」把每根 K 的量平均分配到其高低區間後取局部峰值（台指期有分 K 時用最近 5 個日盤 1 分 K）；「選擇權牆」為未平倉量最大的價外買權/賣權（遠期價 ±15% 內）。</li>
    <li><b>遠期價與隱含波動</b>：取買賣權結算價差最小的履約價為價平，遠期價＝履約價＋買權−賣權；以 Black-76 由結算價反推隱含波動，時間以交易日 13:45 至到期日 13:30 的日曆時間計。</li>
    <li><b>多空劇本</b>：趨勢（價與月線、月線與季線、月線斜率）、外資台指期淨部位變化、散戶多空比（反向）、P/C 未平倉比，各給 ±1 分；觸發價取距現價 ≥0.25 日σ 的最近價位，目標再往外 ≥0.5σ，失效為觸發價反向 0.3σ。
      這些因子本身是否有用，請看「研究」頁的回測，<b>多數單一因子並沒有統計優勢</b>。</li>
    <li><b>散戶多空比</b>：小台全市場未平倉減去三大法人部位即為散戶（含大額自然人），比值＝散戶淨口數 ÷ 全市場未平倉。</li>
    <li><b>個股 52 週位置</b>：以最多 240 個交易日的最高最低計；價格未還原權息，除權息後可能失真。</li>
    <li><b>夜盤日期</b>：依期交所規定，夜盤交易歸屬於次一交易日，所以「日期 D 的夜盤」發生在 D 的前一晚。</li>
  </ul>`;
}
