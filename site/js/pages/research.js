// 頁 6：研究 — 回測常見說法並與隨機進場比較；沒用的也照實列出
import { data, $, $$, esc, fmt, fmtU, fmtS, isNum, srcTag, store, COLORS } from '../util.js';

let D = {};
let f = store.get('res.f', 'all');

export async function render(view) {
  const names = ['research', 'sources'];
  const res = await Promise.allSettled(names.map(n => data(n)));
  names.forEach((n, i) => D[n] = res[i].status === 'fulfilled' ? res[i].value : null);
  const R = D.research;
  if (!R?.ok) { view.innerHTML = `<p class="nodata">${esc(R?.reason || '研究資料尚未產生')}</p>`; return; }
  const cl = R.claims.filter(c => c.id !== 'playbook');
  const cnt = k => cl.filter(c => c.verdict_code === k).length;
  view.innerHTML = `<div class="page">
    <section class="card"><header><h2>說法回測總覽</h2><span class="src">${srcTag(['taiex_daily', 'tx_daily', 'inst_fut', 'pcr', 'txo', 'stocks_daily'], D.sources?.sources)}</span></header><div class="body">
      <div class="stat-row">
        <div class="stat"><div class="l">檢驗說法</div><div class="v">${cl.length}</div></div>
        <div class="stat"><div class="l">有效（優於隨機）</div><div class="v" style="color:#7db6f5">${cnt('valid')}</div></div>
        <div class="stat"><div class="l">沒用（與隨機無異）</div><div class="v">${cnt('useless')}</div></div>
        <div class="stat"><div class="l">反向</div><div class="v" style="color:var(--bad)">${cnt('reverse')}</div></div>
        <div class="stat"><div class="l">不穩定 / 樣本不足 / 累積中</div><div class="v warn">${cnt('unstable') + cnt('few') + cnt('nodata')}</div></div>
      </div>
      <details style="margin-top:8px"><summary>方法說明（每個說法都和「同樣次數的隨機進場」比較 ${R.n_sim} 次）</summary><pre class="small muted" style="white-space:pre-wrap">${esc(R.method)}</pre>
        <p class="small dim">隨機種子 ${R.seed}，結果可重現。報酬皆為未扣成本之指數/期貨點數或股價百分比。</p></details>
      <div class="chips" id="rf" style="margin-top:8px"></div>
    </div></section>
    <div class="claims" id="claims"></div>
    <section class="card"><header><h2>每日多空劇本追蹤</h2></header><div class="body" id="track"></div></section>
  </div>`;
  const opts = [['all', '全部'], ['valid', '有效'], ['useless', '沒用'], ['reverse', '反向'], ['unstable', '不穩定'], ['few', '樣本不足'], ['nodata', '累積中/無資料']];
  $('#rf').innerHTML = opts.map(([k, l]) => `<button class="chip ${k === f ? 'on' : ''}" data-k="${k}">${l}</button>`).join('');
  $$('#rf .chip').forEach(b => b.onclick = () => { f = b.dataset.k; store.set('res.f', f); $$('#rf .chip').forEach(x => x.classList.toggle('on', x === b)); drawClaims(cl); });
  drawClaims(cl);
  drawTrack(R.claims.find(c => c.id === 'playbook'));
}

function hist(c) {
  const H = c.hist;
  if (!H) return '';
  const W = 320, Hh = 70, n = H.counts.length, mx = Math.max(...H.counts);
  const lo = H.lo, hi = H.lo + H.step * n;
  const X = v => (v - lo) / (hi - lo) * W;
  const bars = H.counts.map((v, i) => `<rect x="${(i * W / n + 0.5).toFixed(1)}" y="${(Hh - 12 - v / mx * (Hh - 16)).toFixed(1)}" width="${(W / n - 1).toFixed(1)}" height="${(v / mx * (Hh - 16)).toFixed(1)}" fill="#3a4556" rx="1"/>`).join('');
  const mx_ = Math.min(W - 1, Math.max(1, X(c.mean)));
  const out = c.mean < lo || c.mean > hi;
  const col = c.verdict_code === 'valid' ? '#7db6f5' : c.verdict_code === 'reverse' ? '#ef6b3b' : '#fbb315';
  return `<svg viewBox="0 0 ${W} ${Hh}" class="svgchart" style="height:${Hh}px" role="img" aria-label="隨機進場平均報酬分布與訊號平均">
    ${bars}<line x1="${mx_}" x2="${mx_}" y1="2" y2="${Hh - 12}" stroke="${col}" stroke-width="2"/>
    <text x="${Math.min(W - 4, mx_ + 3)}" y="10" style="fill:${col}" text-anchor="${mx_ > W - 90 ? 'end' : 'start'}">說法 ${fmtS(c.mean, 2)}${out ? '（超出隨機範圍）' : ''}</text>
    <text x="0" y="${Hh - 1}">${fmtS(lo, 2)}</text><text x="${W}" y="${Hh - 1}" text-anchor="end">${fmtS(hi, 2)}</text></svg>
    <div class="small dim">灰色＝隨機進場 ${c.n} 次的平均報酬分布（${D.research.n_sim} 次模擬）；線＝說法的實際平均</div>`;
}

function drawClaims(cl) {
  const list = cl.filter(c => f === 'all' || c.verdict_code === f);
  const unit = c => c.unit === '%' ? '%' : '';
  $('#claims').innerHTML = list.map(c => `<article class="claim">
    <div class="head"><span class="badge ${esc(c.verdict_code)}">${esc(c.verdict)}</span><h4>${esc(c.title)}</h4><span class="small dim">${esc(c.group)}</span></div>
    <p class="small" style="margin:6px 0">說法：「${esc(c.claim)}」</p>
    <p class="small muted" style="margin:4px 0">檢驗規則：${esc(c.rule)}</p>
    ${isNum(c.mean) ? `<table class="small" style="margin:6px 0"><thead><tr><th></th><th class="n">樣本</th><th class="n">平均${esc(c.unit === '%' ? '報酬' : '')}</th><th class="n">${c.unit === '%' ? (c.direction > 0 ? '上漲' : '下跌') + '比例' : ''}</th></tr></thead><tbody>
      <tr><td>說法訊號</td><td class="n num">${c.n}</td><td class="n num"><b>${fmtS(c.mean, 3)}${unit(c)}</b></td><td class="n num">${c.unit === '%' ? fmtU(c.win, 1, '%') : ''}</td></tr>
      <tr><td>隨機（全體）</td><td class="n num">${fmt(c.pop_n)}</td><td class="n num">${fmtS(c.pop_mean, 3)}${unit(c)}</td><td class="n num">${c.unit === '%' ? fmtU(c.pop_win, 1, '%') : ''}</td></tr>
      <tr><td>差異 / p 值</td><td></td><td class="n num ${c.edge * c.direction > 0 ? 'up' : 'down'}">${fmtS(c.edge, 3)}</td><td class="n num">p = ${fmt(c.p, 3)}</td></tr></tbody></table>
      ${c.unit !== '%' ? `<p class="small">${esc(c.unit)}：說法 ${fmt(c.mean, 1)}% vs 隨機 ${fmt(c.pop_mean, 1)}%</p>` : ''}
      ${hist(c)}
      <p class="small muted">前半段優勢 ${fmtS(c.h1_edge, 3)}、後半段 ${fmtS(c.h2_edge, 3)}（同方向才算穩定）；隨機 90% 範圍 ${fmtS(c.rand_p5, 3)} ～ ${fmtS(c.rand_p95, 3)}</p>
      <details><summary class="small">最近 ${c.events.length} 次訊號</summary><div class="small num" style="columns:2">${c.events.slice().reverse().map(([d, r]) => `<div>${esc(d)} <span class="${r > 0 ? 'up' : r < 0 ? 'down' : ''}">${fmtS(r, 2)}</span></div>`).join('')}</div></details>`
      : `<p class="small warn">${esc(c.verdict)}${c.n ? `（${c.n} 次）` : ''}</p>`}
    <p class="small dim">期間：${esc(c.range || '—')}｜持有：${esc(c.horizon || '—')}${c.note ? '｜' + esc(c.note) : ''}</p>
  </article>`).join('') || '<p class="nodata">此分類沒有項目</p>';
}

function drawTrack(t) {
  if (!t) { $('#track').innerHTML = '<p class="nodata">無資料</p>'; return; }
  const rows = t.track || [];
  if (!rows.length) { $('#track').innerHTML = '<p class="small">劇本紀錄累積中：每天產生的劇本會存檔，次一交易日收盤後自動對照日盤高低點，檢查是否觸發、達標或失效。</p>'; return; }
  const trig = rows.filter(r => r.triggered);
  const hit = trig.filter(r => r.target_hit && !r.invalid_hit).length, inv = trig.filter(r => r.invalid_hit && !r.target_hit).length;
  $('#track').innerHTML = `<p>共 ${rows.length} 個有價位的劇本，觸發 ${trig.length} 次；觸發後當日達標 ${hit} 次、當日失效 ${inv} 次、兩者皆觸及（日 K 無法判斷先後）${trig.length - hit - inv - trig.filter(r => !r.target_hit && !r.invalid_hit).length} 次。</p>
    <div class="tbl-wrap" style="max-height:360px"><table><thead><tr><th>劇本日</th><th>檢驗日</th><th>方向</th><th>劇本</th><th>觸發</th><th>達標</th><th>失效</th><th>備註</th></tr></thead><tbody>
    ${rows.slice().reverse().map(r => `<tr><td>${esc(r.date)}</td><td>${esc(r.next)}</td><td class="${r.side === '多' ? 'up' : 'down'}">${esc(r.side)}</td><td>${esc(r.title)}</td>
      <td>${r.triggered ? '✔' : '—'}</td><td>${r.target_hit ? '✔' : '—'}</td><td>${r.invalid_hit ? '✔' : '—'}</td><td class="small dim">${esc(r.note)}</td></tr>`).join('')}</tbody></table></div>`;
}
