// 頁 4：選擇權 — 依看法比較策略、試算損益圖、最大虧損、保證金、新手常見錯誤
import { data, $, $$, esc, fmt, fmtU, fmtS, colored, isNum, srcTag, store, COLORS } from '../util.js';
import { plot } from '../svg.js';

const MULT = 50;  // 臺指選擇權每點 50 元
let D = {};
let st = Object.assign({ view: 'bull', exp: null, px: 'settle' }, store.get('opt.state', {}));
let legs = [];
let chain = null;

// ---------- 定價 ----------
const ncdf = x => 0.5 * (1 + erf(x / Math.SQRT2));
function erf(x) { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; }
function b76(F, K, T, s, call) {
  if (T <= 0 || !(s > 0)) return Math.max(0, call ? F - K : K - F);
  const d1 = (Math.log(F / K) + 0.5 * s * s * T) / (s * Math.sqrt(T)), d2 = d1 - s * Math.sqrt(T);
  return call ? F * ncdf(d1) - K * ncdf(d2) : K * ncdf(-d2) - F * ncdf(-d1);
}
const payoffAt = (S, ls) => ls.reduce((s, l) => s + l.qty * ((l.type === 'C' ? Math.max(0, S - l.k) : l.type === 'P' ? Math.max(0, l.k - S) : S - l.k) - l.price), 0);

export async function render(view) {
  const names = ['options', 'sources'];
  const res = await Promise.allSettled(names.map(n => data(n)));
  names.forEach((n, i) => D[n] = res[i].status === 'fulfilled' ? res[i].value : null);
  const O = D.options;
  if (!O?.ok) { view.innerHTML = `<p class="nodata">${esc(O?.reason || '選擇權資料尚未產生')}</p>`; return; }
  if (!O.chains.find(c => c.code === st.exp)) st.exp = (O.chains.find(c => c.T_days >= 3) || O.chains[0]).code;
  view.innerHTML = `<div class="page">
    <section class="card"><header><h2>你的看法</h2>
      <div class="seg" id="vw"><button data-v="bull">看多</button><button data-v="bear">看空</button><button data-v="range">盤整</button><button data-v="vol">大波動</button></div>
      <select id="exp">${O.chains.map(c => `<option value="${esc(c.code)}">${esc(c.code)}｜到期 ${esc(c.exp)}（${c.T_days} 天）</option>`).join('')}</select>
      <select id="px"><option value="settle">以結算價試算</option><option value="night">以夜盤收盤試算</option></select>
      <span id="optSrc" class="src"></span></header>
      <div class="body"><div id="ctx" class="small muted"></div><div class="tbl-wrap" id="cmp"></div></div></section>
    <div class="cols-2">
      <section class="card"><header><h2>損益圖</h2><span class="small dim" id="plTitle"></span></header><div class="body"><div id="pl"></div><div id="metrics" class="stat-row" style="margin-top:8px"></div></div></section>
      <section class="card"><header><h2>部位（可自行修改）</h2><button id="addLeg" style="margin-left:auto">＋ 加一隻腳</button></header><div class="body" id="legs"></div></section>
    </div>
    <section class="card"><header><h2>新手常見錯誤</h2></header><div class="body" id="mistakes"></div></section>
  </div>`;
  $('#optSrc').innerHTML = srcTag(['txo', 'margins', 'tx_daily'], D.sources?.sources);
  $$('#vw button').forEach(b => { b.classList.toggle('on', b.dataset.v === st.view); b.onclick = () => { st.view = b.dataset.v; $$('#vw button').forEach(x => x.classList.toggle('on', x === b)); save(); compare(); }; });
  $('#exp').value = st.exp;
  $('#exp').onchange = e => { st.exp = e.target.value; save(); compare(); };
  $('#px').value = st.px;
  $('#px').onchange = e => { st.px = e.target.value; save(); compare(); };
  $('#addLeg').onclick = () => { legs.push(mkLeg(-0, 'C', chain.atm, 1)); drawLegs(); drawPL(); };
  drawMistakes();
  compare();
}
function save() { store.set('opt.state', st); }

function priceOf(k, type) {
  const r = chain.rows.find(x => x[0] === k);
  if (!r) return null;
  if (st.px === 'night') return type === 'C' ? (r[9] ?? r[2]) : (r[10] ?? r[6]);
  return type === 'C' ? (r[2] ?? r[1]) : (r[6] ?? r[5]);
}
function ivOf(k, type) {
  const r = chain.rows.find(x => x[0] === k);
  return (type === 'C' ? r?.[11] : r?.[12]) || (type === 'C' ? r?.[12] : r?.[11]) || chain.iv;
}
function mkLeg(qty, type, k, q = 1) { return { qty: qty || q, type, k, price: type === 'F' ? chain.forward : priceOf(k, type) }; }

function near(x, type) {
  const ks = chain.rows.filter(r => isNum(type === 'C' ? r[2] : r[6]) && (type === 'C' ? r[2] : r[6]) > 0).map(r => r[0]);
  return ks.reduce((b, k) => Math.abs(k - x) < Math.abs(b - x) ? k : b, ks[0]);
}

function strategies() {
  const F = chain.forward, sg = chain.sigma, atm = chain.atm;
  const C = (q, x) => ({ qty: q, type: 'C', k: near(x, 'C') });
  const P = (q, x) => ({ qty: q, type: 'P', k: near(x, 'P') });
  const S = {
    bull: [['買進買權', '看大漲、願付權利金換無上限獲利', [C(1, atm)]],
      ['多頭買權價差', '溫和上漲、降低成本，獲利有上限', [C(1, atm), C(-1, F + sg)]],
      ['賣出賣權', '不跌就賺權利金，大跌時虧損大', [P(-1, F - 0.5 * sg)]],
      ['多頭賣權價差', '不跌就賺，虧損有上限', [P(-1, F - 0.3 * sg), P(1, F - sg)]]],
    bear: [['買進賣權', '看大跌、虧損有限', [P(1, atm)]],
      ['空頭賣權價差', '溫和下跌、降低成本', [P(1, atm), P(-1, F - sg)]],
      ['賣出買權', '不漲就賺權利金，大漲時虧損無上限', [C(-1, F + 0.5 * sg)]],
      ['空頭買權價差', '不漲就賺，虧損有上限', [C(-1, F + 0.3 * sg), C(1, F + sg)]]],
    range: [['賣出勒式', '在兩個履約價間結算就賺，兩邊虧損無上限', [C(-1, F + sg), P(-1, F - sg)]],
      ['鐵兀鷹', '區間盤整、兩邊都有保護', [C(-1, F + 0.7 * sg), C(1, F + 1.4 * sg), P(-1, F - 0.7 * sg), P(1, F - 1.4 * sg)]],
      ['賣出跨式', '價格幾乎不動才大賺，風險最高', [C(-1, atm), P(-1, atm)]],
      ['買進蝶式', '押注結算在中間價，成本低、獲利區間窄', [C(1, atm - 0.7 * sg), C(-2, atm), C(1, atm + 0.7 * sg)]]],
    vol: [['買進跨式', '不管方向，只要大漲或大跌', [C(1, atm), P(1, atm)]],
      ['買進勒式', '成本較低，需要更大波動', [C(1, F + 0.7 * sg), P(1, F - 0.7 * sg)]],
      ['反向鐵兀鷹', '大波動但限制成本與獲利', [C(1, F + 0.5 * sg), C(-1, F + 1.5 * sg), P(1, F - 0.5 * sg), P(-1, F - 1.5 * sg)]]],
  };
  return S[st.view].map(([name, desc, ls]) => ({ name, desc, legs: ls.map(l => ({ ...l, price: priceOf(l.k, l.type) })) }));
}

// ---------- 分析 ----------
function analyze(ls) {
  const F = chain.forward;
  if (ls.some(l => !isNum(l.price))) return { bad: true };
  const lo = F * 0.4, hi = F * 1.6, N = 1200;
  const xs = [], ys = [];
  for (let i = 0; i <= N; i++) { const S = lo + (hi - lo) * i / N; xs.push(S); ys.push(payoffAt(S, ls)); }
  const slopeHi = ls.reduce((s, l) => s + (l.type === 'C' || l.type === 'F' ? l.qty : 0), 0);
  const slopeLo = ls.reduce((s, l) => s + (l.type === 'P' ? -l.qty : l.type === 'F' ? l.qty : 0), 0);
  let maxP = Math.max(...ys), maxL = Math.min(...ys);
  const unlimP = slopeHi > 0 || slopeLo < 0, unlimL = slopeHi < 0 || slopeLo > 0;
  const be = [];
  for (let i = 1; i < ys.length; i++) if ((ys[i - 1] < 0) !== (ys[i] < 0)) be.push(xs[i - 1] + (xs[i] - xs[i - 1]) * (-ys[i - 1]) / (ys[i] - ys[i - 1]));
  // 到期獲利機率（對數常態、以價平隱含波動）
  const s = chain.iv * Math.sqrt(chain.T), mu = -0.5 * s * s;
  let pop = 0, tot = 0;
  for (let i = 0; i <= N; i++) {
    const S = xs[i], z = (Math.log(S / F) - mu) / s;
    const dens = Math.exp(-0.5 * z * z) / S;
    tot += dens;
    if (ys[i] > 0) pop += dens;
  }
  const net = -ls.reduce((a, l) => a + l.qty * l.price, 0);  // 正＝收權利金
  return { xs, ys, maxP: unlimP ? Infinity : maxP, maxL: unlimL ? -Infinity : maxL, be, pop: s > 0 ? pop / tot * 100 : null, net, margin: margin(ls) };
}

// 保證金：依期交所公式估算（原始保證金）
function margin(ls) {
  const M = D.options.margins || {};
  const A = M['臺指選擇權風險保證金(A)值']?.initial, B = M['臺指選擇權風險保證金(B)值']?.initial;
  if (!isNum(A) || !isNum(B)) return { v: null, note: '無保證金參數' };
  const F = chain.forward;
  const shortM = l => l.price * MULT + Math.max(A - Math.max(0, (l.type === 'C' ? l.k - F : F - l.k) * MULT), B);
  const units = [];
  for (const l of ls) for (let i = 0; i < Math.abs(l.qty); i++) units.push({ ...l, side: l.qty > 0 ? 1 : -1 });
  const shorts = units.filter(u => u.side < 0), longs = units.filter(u => u.side > 0);
  const spreads = { C: [], P: [] };
  const naked = [];
  for (const sh of shorts) {
    // 配對同類型、保護效果最好的買方腳
    const cand = longs.filter(l => l.type === sh.type && !l.used).sort((a, b) => Math.abs(a.k - sh.k) - Math.abs(b.k - sh.k));
    if (cand.length) { cand[0].used = true; spreads[sh.type].push(Math.max(0, (sh.type === 'C' ? cand[0].k - sh.k : sh.k - cand[0].k)) * MULT); }
    else naked.push(sh);
  }
  let total = 0;
  const parts = [];
  const sc = spreads.C.reduce((a, b) => a + b, 0), sp = spreads.P.reduce((a, b) => a + b, 0);
  if (sc && sp && spreads.C.length === spreads.P.length) { total += Math.max(sc, sp); parts.push('買賣權價差組合取較大者'); }
  else { total += sc + sp; if (sc + sp) parts.push('價差＝履約價差×50'); }
  const nc = naked.filter(u => u.type === 'C'), np = naked.filter(u => u.type === 'P');
  const pairs = Math.min(nc.length, np.length);
  for (let i = 0; i < pairs; i++) {
    const mc = shortM(nc[i]), mp = shortM(np[i]);
    total += Math.max(mc, mp) + (mc >= mp ? np[i].price : nc[i].price) * MULT;
  }
  if (pairs) parts.push('賣出跨/勒式＝較大一邊保證金＋另一邊權利金');
  for (const u of [...nc.slice(pairs), ...np.slice(pairs)]) { total += shortM(u); parts.push('單一賣方＝權利金＋MAX(A−價外值, B)'); }
  return { v: Math.round(total), note: [...new Set(parts)].join('；') || '純買方不需保證金（付權利金）', A, B };
}

const pts = v => v === Infinity ? '<span class="up">無上限</span>' : v === -Infinity ? '<span class="down">無上限</span>' : `${fmt(v, 1)} 點`;
const money = v => !isFinite(v) ? '' : `<span class="small dim">${fmt(v * MULT)} 元</span>`;
const legTxt = ls => ls.map(l => `${l.qty > 0 ? '買' : '賣'}${Math.abs(l.qty) > 1 ? Math.abs(l.qty) : ''} ${l.k}${l.type === 'C' ? 'C' : l.type === 'P' ? 'P' : '期'}@${fmt(l.price, 1)}`).join('、');

function compare() {
  const O = D.options;
  const c = O.chains.find(x => x.code === st.exp);
  const s = O.summary || {};
  const T = c.T_days / 365;
  // 以價平買賣權隱含波動平均作為整體 IV
  const r = c.rows.find(x => x[0] === c.atm);
  const ivs = [r?.[11], r?.[12]].filter(isNum);
  const iv = ivs.length ? ivs.reduce((a, b) => a + b) / ivs.length : (s.month?.iv || 0.2);
  chain = { ...c, T, iv, sigma: c.forward * iv * Math.sqrt(Math.max(T, 0.5 / 365)) };
  $('#ctx').innerHTML = `資料日 <b>${esc(O.date)}</b>｜台指期 ${fmt(O.tx_price)}｜${esc(c.code)} 遠期價（價平買賣權推算）<b>${fmt(c.forward, 0)}</b>｜價平 ${c.atm}｜隱含波動 <b>${fmtU(iv * 100, 1, '%')}</b>｜
    到期前 1σ 約 ±<b>${fmt(chain.sigma)}</b> 點（${fmt(c.forward - chain.sigma)}～${fmt(c.forward + chain.sigma)}）｜每點 ${MULT} 元｜保證金 A/B 值 ${fmt(O.margins?.['臺指選擇權風險保證金(A)值']?.initial)} / ${fmt(O.margins?.['臺指選擇權風險保證金(B)值']?.initial)} 元`;
  const list = strategies().map(x => ({ ...x, a: analyze(x.legs) }));
  $('#cmp').innerHTML = `<table><thead><tr><th>策略</th><th>組成（${st.px === 'night' ? '夜盤收盤' : '結算價'}）</th><th class="n">權利金收(+)/付(−)</th><th class="n">最大獲利</th><th class="n">最大虧損</th>
    <th>損益兩平</th><th class="n">到期獲利機率</th><th class="n">保證金（估）</th><th>適合</th></tr></thead><tbody>
    ${list.map((x, i) => x.a.bad ? `<tr><td>${esc(x.name)}</td><td colspan="8" class="nodata">部分履約價無報價，無法試算</td></tr>` :
      `<tr class="click" data-i="${i}"><td><b>${esc(x.name)}</b></td><td class="small">${legTxt(x.legs)}</td>
      <td class="n">${colored(x.a.net, 1)} ${money(x.a.net)}</td><td class="n">${pts(x.a.maxP)} ${money(x.a.maxP)}</td><td class="n">${pts(x.a.maxL)} ${money(x.a.maxL)}</td>
      <td class="num small">${x.a.be.map(v => fmt(v)).join(' / ') || '—'}</td><td class="n num">${fmtU(x.a.pop, 0, '%')}</td>
      <td class="n num" title="${esc(x.a.margin.note)}">${x.a.margin.v ? fmt(x.a.margin.v) : '0'}</td><td class="small muted">${esc(x.desc)}</td></tr>`).join('')}
    </tbody></table>
    <p class="small dim">履約價依 1σ 自動挑選，點列可載入下方試算並修改。獲利機率以價平隱含波動、對數常態估算，未計交易成本；保證金依期交所公式（權利金＋MAX(A−價外值, B)、價差＝履約價差×50 等）估算，以期貨商實際計算為準。</p>`;
  $$('#cmp tr.click').forEach(tr => tr.onclick = () => { legs = list[+tr.dataset.i].legs.map(l => ({ ...l })); $('#plTitle').textContent = list[+tr.dataset.i].name; drawLegs(); drawPL(); });
  const first = list.findIndex(x => !x.a.bad);
  if (first >= 0) { legs = list[first].legs.map(l => ({ ...l })); $('#plTitle').textContent = list[first].name; }
  drawLegs(); drawPL();
}

function drawLegs() {
  const ks = chain.rows.map(r => r[0]);
  $('#legs').innerHTML = `<table><thead><tr><th>買/賣</th><th>類型</th><th>履約價</th><th class="n">口數</th><th class="n">價格（點）</th><th class="n">IV</th><th></th></tr></thead><tbody>
    ${legs.map((l, i) => `<tr data-i="${i}"><td><select class="ls"><option value="1">買進</option><option value="-1">賣出</option></select></td>
      <td><select class="lt"><option value="C">買權</option><option value="P">賣權</option><option value="F">期貨(小台等值)</option></select></td>
      <td><select class="lk">${ks.map(k => `<option>${k}</option>`).join('')}</select></td>
      <td class="n"><input class="lq" type="number" min="1" value="${Math.abs(l.qty)}" style="width:60px"></td>
      <td class="n"><input class="lp" type="number" step="0.1" value="${l.price ?? ''}" style="width:80px"></td>
      <td class="n num small">${l.type === 'F' ? '' : fmtU((ivOf(l.k, l.type) || 0) * 100, 1, '%')}</td><td><button class="lx">×</button></td></tr>`).join('')}</tbody></table>
    <p class="small dim">改履約價或類型會自動帶入該履約價${st.px === 'night' ? '夜盤收盤' : '結算價'}；價格可手動改成你的實際成交價。「期貨」腳以每點 50 元計（等同小台）。</p>`;
  $$('#legs tr[data-i]').forEach(tr => {
    const l = legs[+tr.dataset.i];
    $('.ls', tr).value = l.qty > 0 ? '1' : '-1';
    $('.lt', tr).value = l.type;
    $('.lk', tr).value = l.k;
    $('.lk', tr).disabled = l.type === 'F';
    const re = () => { l.price = l.type === 'F' ? chain.forward : priceOf(l.k, l.type); drawLegs(); drawPL(); };
    $('.ls', tr).onchange = e => { l.qty = Math.abs(l.qty) * +e.target.value; drawPL(); };
    $('.lt', tr).onchange = e => { l.type = e.target.value; if (l.type === 'F') l.k = Math.round(chain.forward); re(); };
    $('.lk', tr).onchange = e => { l.k = +e.target.value; re(); };
    $('.lq', tr).onchange = e => { l.qty = Math.sign(l.qty || 1) * Math.max(1, +e.target.value); drawPL(); };
    $('.lp', tr).onchange = e => { l.price = +e.target.value; drawPL(); };
    $('.lx', tr).onclick = () => { legs.splice(+tr.dataset.i, 1); drawLegs(); drawPL(); };
  });
}

function drawPL() {
  if (!legs.length) { $('#pl').innerHTML = '<p class="nodata">請加入部位</p>'; $('#metrics').innerHTML = ''; return; }
  const a = analyze(legs);
  if (a.bad) { $('#pl').innerHTML = '<p class="nodata">有腳沒有價格，請手動輸入</p>'; return; }
  const F = chain.forward, sg = chain.sigma;
  const lo = F - Math.max(3 * sg, F * 0.04), hi = F + Math.max(3 * sg, F * 0.04);
  const xs = [], exp = [], now = [];
  for (let i = 0; i <= 160; i++) {
    const S = lo + (hi - lo) * i / 160;
    xs.push(Math.round(S));
    exp.push(payoffAt(S, legs) * MULT);
    now.push(legs.reduce((s, l) => s + l.qty * ((l.type === 'F' ? S - l.k : b76(S, l.k, chain.T, ivOf(l.k, l.type), l.type === 'C')) - l.price), 0) * MULT);
  }
  plot($('#pl'), {
    x: xs, xNumeric: true, height: 290, yFmt: v => (v / 1000).toFixed(0) + 'k', xFmt: v => Math.round(v),
    series: [{ name: '到期損益（元）', color: COLORS.c[0], values: exp }, { name: `今日理論損益（剩 ${chain.T_days} 天）`, color: COLORS.c[1], values: now, dash: '5 4' }],
    refX: [{ x: F, label: '遠期 ' + Math.round(F), color: '#fbb315' }, { x: F - sg, label: '−1σ', color: '#6b7585' }, { x: F + sg, label: '+1σ', color: '#6b7585' },
      ...a.be.filter(b => b > lo && b < hi).map(b => ({ x: b, label: '兩平 ' + Math.round(b), color: '#9887ef' }))],
    tipFmt: i => `<b>結算 ${xs[i]}</b>（${fmtS((xs[i] / F - 1) * 100, 1)}%）<br>到期損益：<b class="${exp[i] >= 0 ? 'up' : 'down'}">${fmtS(exp[i])}</b> 元<br>今日理論：${fmtS(now[i])} 元`,
  });
  const m = a.margin;
  const cost = Math.max(0, -a.net) * MULT;
  $('#metrics').innerHTML = [
    ['權利金', `${colored(a.net, 1)} 點<br><span class="small">${fmtS(a.net * MULT)} 元</span>`],
    ['最大獲利', a.maxP === Infinity ? '<span class="up">無上限</span>' : `${fmt(a.maxP * MULT)} 元`],
    ['最大虧損', a.maxL === -Infinity ? '<span class="down">無上限</span>' : `<span class="down">${fmt(a.maxL * MULT)}</span> 元`],
    ['損益兩平', a.be.map(v => fmt(v)).join(' / ') || '—'],
    ['到期獲利機率', fmtU(a.pop, 0, '%')],
    ['保證金（估）', `${fmt(m.v)} 元<br><span class="small dim">${esc(m.note)}</span>`],
    ['需準備資金', `${fmt((m.v || 0) + cost)} 元<br><span class="small dim">保證金＋付出權利金</span>`],
  ].map(([l, v]) => `<div class="stat"><div class="l">${l}</div><div class="v" style="font-size:13px">${v}</div></div>`).join('');
}

function drawMistakes() {
  const items = [
    ['買方只看方向、不看時間', '買進選擇權每天都在流失時間價值，越接近到期流失越快。方向看對但漲得太慢，一樣會虧。'],
    ['把深價外當樂透', '價外很多檔的權利金便宜，但到期歸零的機率很高。先看上表的「到期獲利機率」。'],
    ['以為賣方「收租」很安全', '賣出買權或賣權的最大虧損可能沒有上限。跳空（尤其夜盤、國際重大消息）會讓虧損瞬間放大並被追繳。'],
    ['忽略保證金會變動', '賣方保證金隨指數與期交所調整的 A/B 值變動，行情不利時須補繳，否則會被代沖銷（斷頭）。'],
    ['搞錯結算價', '臺指選擇權的最後結算價是到期日加權指數開盤後 15 分鐘內的平均價，不是前一天的收盤，也不是台指期價格。'],
    ['週選、月選、週五選混用', '各契約到期日不同（月選為第三個週三，另有週三與週五到期的週選）。下單前確認契約代碼與到期日。'],
    ['用結算價當成交價', '結算價只是參考，遠月或深價外的買賣價差很大，實際成交可能差很多。下單前看五檔報價。'],
    ['在大事件前買高價選擇權', '事件前隱含波動通常偏高，事件公布後波動率回落（IV crush），即使方向對也可能虧損。'],
    ['算錯合約價值', '臺指選擇權每點 50 元；台指期每點 200 元、小台 50 元、微台 10 元。'],
    ['忘了交易成本', '選擇權交易稅為權利金的 0.1%，加上手續費；頻繁進出、小價差策略的成本比例很高。'],
    ['沒有先設出場條件', '進場前就寫好停損與停利（例如權利金虧損 50% 出場），不要攤平賣方部位。'],
  ];
  $('#mistakes').innerHTML = `<div class="heat" style="grid-template-columns:repeat(auto-fill,minmax(280px,1fr))">${items.map(([t, d], i) => `<div class="cell"><div class="nm">${i + 1}. ${esc(t)}</div><div class="small muted">${esc(d)}</div></div>`).join('')}</div>`;
}
