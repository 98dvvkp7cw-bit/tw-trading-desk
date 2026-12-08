// 輕量 SVG 圖表：單一 Y 軸（不做雙軸）、十字線＋提示框、圖例
import { tip, esc, COLORS, isNum } from './util.js';

const NS = 'http://www.w3.org/2000/svg';
function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}
function niceTicks(lo, hi, n = 5) {
  if (!(hi > lo)) { hi = lo + 1; }
  const span = hi - lo, step0 = span / n;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map(s => s * mag).find(s => span / s <= n) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}
const defFmt = v => Math.abs(v) >= 1000 ? v.toLocaleString('zh-TW', { maximumFractionDigits: 0 }) : +v.toFixed(2) + '';

/**
 * plot(container, {
 *   x: [...] 類別或數值, series: [{name, color, type:'line'|'bar'|'area', values:[...] , dash}],
 *   height, yFmt, xFmt, xNumeric, refY:[{y,label,color}], refX:[{x,label,color}], zero:true, legend:true,
 *   barColor:(v,i)=>color, tipFmt:(i)=>html
 * })
 */
export function plot(container, o) {
  container.innerHTML = '';
  const W = container.clientWidth || 600, H = o.height || 220;
  const m = { l: o.ml ?? 54, r: 12, t: 10, b: 22 };
  const legend = o.legend !== false && o.series.length > 1;
  if (legend) {
    const lg = document.createElement('div');
    lg.className = 'legend';
    lg.innerHTML = o.series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('');
    container.appendChild(lg);
  }
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'svgchart', height: H, role: 'img', 'aria-label': o.title || o.series.map(s => s.name).join('、') });
  container.appendChild(svg);
  const n = o.x.length;
  if (!n) { const t = el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle' }, svg); t.textContent = '無資料'; return; }
  const xs = o.xNumeric ? o.x : o.x.map((_, i) => i);
  const xlo = Math.min(...xs), xhi = Math.max(...xs);
  let vals = o.series.flatMap(s => s.values.filter(isNum));
  (o.refY || []).forEach(r => vals.push(r.y));
  if (o.zero || o.series.some(s => s.type === 'bar')) vals.push(0);
  let ylo = Math.min(...vals), yhi = Math.max(...vals);
  if (o.yMin != null) ylo = o.yMin;
  if (o.yMax != null) yhi = o.yMax;
  const pad = (yhi - ylo) * 0.06 || 1;
  ylo -= pad; yhi += pad;
  const bw = o.xNumeric ? 0 : (W - m.l - m.r) / n;
  const X = v => o.xNumeric ? m.l + (v - xlo) / ((xhi - xlo) || 1) * (W - m.l - m.r) : m.l + bw * (v + 0.5);
  const Y = v => m.t + (yhi - v) / (yhi - ylo) * (H - m.t - m.b);
  const yf = o.yFmt || defFmt;
  for (const t of niceTicks(ylo, yhi, Math.max(3, Math.floor(H / 45)))) {
    el('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), stroke: COLORS.grid }, svg);
    const tx = el('text', { x: m.l - 6, y: Y(t) + 3.5, 'text-anchor': 'end' }, svg);
    tx.textContent = yf(t);
  }
  if (ylo < 0 && yhi > 0) el('line', { x1: m.l, x2: W - m.r, y1: Y(0), y2: Y(0), stroke: '#4a5568' }, svg);
  // X 軸標籤
  const xf = o.xFmt || (v => v);
  const nl = Math.max(2, Math.floor((W - m.l) / 90));
  if (o.xNumeric) {
    for (const t of niceTicks(xlo, xhi, nl)) {
      const tx = el('text', { x: X(t), y: H - 6, 'text-anchor': 'middle' }, svg); tx.textContent = xf(t);
    }
  } else {
    const step = Math.ceil(n / nl);
    for (let i = 0; i < n; i += step) {
      const tx = el('text', { x: X(i), y: H - 6, 'text-anchor': 'middle' }, svg); tx.textContent = xf(o.x[i]);
    }
  }
  for (const r of o.refY || []) {
    el('line', { x1: m.l, x2: W - m.r, y1: Y(r.y), y2: Y(r.y), stroke: r.color || '#8b95a5', 'stroke-dasharray': '4 3' }, svg);
    if (r.label) { const t = el('text', { x: W - m.r - 2, y: Y(r.y) - 3, 'text-anchor': 'end', style: `fill:${r.color || '#8b95a5'}` }, svg); t.textContent = r.label; }
  }
  const placed = [];
  for (const r of (o.refX || []).slice().sort((a, b) => a.x - b.x)) {
    const xx = X(o.xNumeric ? r.x : o.x.indexOf(r.x));
    el('line', { x1: xx, x2: xx, y1: m.t, y2: H - m.b, stroke: r.color || '#8b95a5', 'stroke-dasharray': '4 3', 'stroke-width': r.width || 1 }, svg);
    if (r.label) {
      // 標籤錯開避免重疊
      const w = r.label.length * 6.5 + 6;
      let row = 0;
      while (placed.some(p => p.row === row && xx < p.x2 && xx + w > p.x1)) row++;
      placed.push({ row, x1: xx, x2: xx + w });
      const t = el('text', { x: xx + 3, y: m.t + 10 + row * 12, style: `fill:${r.color || '#8b95a5'}` }, svg); t.textContent = r.label;
    }
  }
  const nb = o.series.filter(s => s.type === 'bar').length;
  let bi = 0;
  for (const s of o.series) {
    if (s.type === 'bar') {
      const w = Math.max(1, (bw - 2) / nb);
      s.values.forEach((v, i) => {
        if (!isNum(v)) return;
        const y0 = Y(0), y1 = Y(v);
        el('rect', { x: X(i) - bw / 2 + 1 + bi * w, y: Math.min(y0, y1), width: Math.max(1, w - (nb > 1 ? 1 : 0)), height: Math.max(1, Math.abs(y1 - y0)),
          fill: s.colorFn ? s.colorFn(v, i) : s.color, rx: Math.min(2, w / 3) }, svg);
      });
      bi++;
    } else {
      let d = '', pen = false;
      s.values.forEach((v, i) => {
        if (!isNum(v)) { pen = false; return; }
        d += (pen ? 'L' : 'M') + X(xs[i]).toFixed(1) + ' ' + Y(v).toFixed(1);
        pen = true;
      });
      if (s.type === 'area' && d) {
        const first = s.values.findIndex(isNum), last = s.values.length - 1 - [...s.values].reverse().findIndex(isNum);
        el('path', { d: d + `L${X(xs[last])} ${Y(Math.max(ylo, 0))}L${X(xs[first])} ${Y(Math.max(ylo, 0))}Z`, fill: s.color, opacity: 0.15 }, svg);
      }
      el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': s.width || 2, 'stroke-dasharray': s.dash || '', 'stroke-linejoin': 'round' }, svg);
    }
  }
  // 互動層
  const cross = el('line', { y1: m.t, y2: H - m.b, stroke: '#6b7585', 'stroke-width': 1, visibility: 'hidden' }, svg);
  const hit = el('rect', { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, fill: 'transparent' }, svg);
  const idxAt = ev => {
    const r = svg.getBoundingClientRect();
    const px = (ev.clientX - r.left) * W / r.width;
    if (o.xNumeric) {
      const xv = xlo + (px - m.l) / (W - m.l - m.r) * (xhi - xlo);
      let best = 0;
      xs.forEach((v, i) => { if (Math.abs(v - xv) < Math.abs(xs[best] - xv)) best = i; });
      return best;
    }
    return Math.max(0, Math.min(n - 1, Math.floor((px - m.l) / bw)));
  };
  const move = ev => {
    const i = idxAt(ev.touches ? ev.touches[0] : ev);
    const xx = X(xs[i]);
    cross.setAttribute('x1', xx); cross.setAttribute('x2', xx); cross.setAttribute('visibility', 'visible');
    const html = o.tipFmt ? o.tipFmt(i) : `<b>${esc(xf(o.x[i]))}</b><br>` + o.series.map(s =>
      `<span style="color:${s.color}">■</span> ${esc(s.name)}：<b class="num">${isNum(s.values[i]) ? yf(s.values[i]) : '無資料'}</b>`).join('<br>');
    const p = ev.touches ? ev.touches[0] : ev;
    tip(html, p.clientX, p.clientY);
  };
  hit.addEventListener('mousemove', move);
  hit.addEventListener('touchstart', move, { passive: true });
  hit.addEventListener('touchmove', move, { passive: true });
  const leave = () => { cross.setAttribute('visibility', 'hidden'); tip(null); };
  hit.addEventListener('mouseleave', leave);
  hit.addEventListener('touchend', leave);
  return svg;
}

/** 未平倉分布：左右鏡像的水平長條（買權/賣權），並標示現價 */
export function oiMirror(container, rows, { price, height, callColor = COLORS.up, putColor = COLORS.down, walls = {} } = {}) {
  container.innerHTML = '';
  const W = container.clientWidth || 500;
  const rh = 13;
  const H = height || Math.max(200, rows.length * rh + 30);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'svgchart', height: H, role: 'img', 'aria-label': '各履約價未平倉分布' });
  container.appendChild(svg);
  const mid = W / 2, lab = 54;
  const maxv = Math.max(1, ...rows.flatMap(r => [r.call, r.put]));
  const bwid = (W / 2 - lab / 2 - 8);
  const t1 = el('text', { x: mid - lab / 2 - 4, y: 11, 'text-anchor': 'end', style: `fill:${putColor}` }, svg); t1.textContent = '賣權 OI ←';
  const t2 = el('text', { x: mid + lab / 2 + 4, y: 11, style: `fill:${callColor}` }, svg); t2.textContent = '→ 買權 OI';
  const rs = rows.slice().sort((a, b) => b.k - a.k);
  rs.forEach((r, i) => {
    const y = 18 + i * rh;
    const pw = r.put / maxv * bwid, cw = r.call / maxv * bwid;
    el('rect', { x: mid - lab / 2 - pw, y, width: Math.max(0, pw), height: rh - 3, fill: putColor, opacity: r.k === walls.put ? 1 : 0.7, rx: 2 }, svg);
    el('rect', { x: mid + lab / 2, y, width: Math.max(0, cw), height: rh - 3, fill: callColor, opacity: r.k === walls.call ? 1 : 0.7, rx: 2 }, svg);
    const t = el('text', { x: mid, y: y + rh - 4, 'text-anchor': 'middle', style: r.k === walls.call || r.k === walls.put ? 'fill:#fff;font-weight:700' : '' }, svg);
    t.textContent = r.k;
    const hitr = el('rect', { x: 0, y: y - 1, width: W, height: rh, fill: 'transparent' }, svg);
    hitr.addEventListener('mousemove', ev => tip(`<b>履約價 ${r.k}</b><br><span class="up">買權 OI</span>：${r.call.toLocaleString()} 口<br><span class="down">賣權 OI</span>：${r.put.toLocaleString()} 口${r.k === walls.call ? '<br>★ 買權牆' : ''}${r.k === walls.put ? '<br>★ 賣權牆' : ''}`, ev.clientX, ev.clientY));
    hitr.addEventListener('mouseleave', () => tip(null));
  });
  if (isNum(price) && rs.length > 1) {
    const ks = rs.map(r => r.k);
    let i = ks.findIndex(k => k <= price);
    if (i < 0) i = ks.length - 1;
    const k0 = ks[Math.max(0, i - 1)], k1 = ks[i];
    const frac = k0 === k1 ? 0 : (k0 - price) / (k0 - k1);
    const y = 18 + (Math.max(0, i - 1) + frac) * rh + rh / 2;
    el('line', { x1: 0, x2: W, y1: y, y2: y, stroke: '#fbb315', 'stroke-dasharray': '5 3' }, svg);
    const t = el('text', { x: 4, y: y - 3, style: 'fill:#fbb315' }, svg); t.textContent = '現價 ' + Math.round(price);
  }
}
