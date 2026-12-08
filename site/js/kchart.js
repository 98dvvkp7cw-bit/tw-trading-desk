// K 線圖元件（TradingView Lightweight Charts）＋技術圖層
import { COLORS, isNum, esc } from './util.js';

export const MA_COLORS = { 5: '#d28e05', 10: '#e24d8b', 20: '#338ced', 60: '#9887ef', 120: '#e76624', 240: '#8b95a5' };
const TZ_SHIFT = 8 * 3600;

export function sma(vals, n) {
  const out = new Array(vals.length).fill(null);
  let s = 0;
  for (let i = 0; i < vals.length; i++) {
    s += vals[i];
    if (i >= n) s -= vals[i - n];
    if (i >= n - 1) out[i] = s / n;
  }
  return out;
}
function stdev(vals, n, means) {
  return vals.map((_, i) => {
    if (i < n - 1) return null;
    const m = means[i];
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += (vals[j] - m) ** 2;
    return Math.sqrt(s / n);
  });
}

// 聚合 K 線：bars=[{t(秒或'YYYY-MM-DD'), o,h,l,c,v}]
export function aggregateIntraday(bars, minutes) {
  if (minutes <= 1) return bars;
  const out = [];
  let cur = null;
  const step = minutes * 60;
  for (const b of bars) {
    const key = Math.floor((b.t + TZ_SHIFT) / step) * step - TZ_SHIFT;
    if (!cur || cur.t !== key) { cur = { t: key, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }; out.push(cur); }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += b.v || 0; }
  }
  return out;
}
export function aggregateDaily(bars, unit) {
  if (unit === 'D') return bars;
  const out = [];
  let cur = null;
  for (const b of bars) {
    const d = new Date(b.t + 'T00:00:00Z');
    let key;
    if (unit === 'W') { const dd = new Date(d); dd.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); key = dd.toISOString().slice(0, 10); }
    else key = b.t.slice(0, 7) + '-01';
    if (!cur || cur.key !== key) { cur = { key, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }; out.push(cur); }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += b.v || 0; }
  }
  return out;
}

export class KChart {
  constructor(container, { legendEl } = {}) {
    this.el = container;
    this.legendEl = legendEl;
    const LW = window.LightweightCharts;
    this.chart = LW.createChart(container, {
      autoSize: true,
      layout: { background: { color: 'transparent' }, textColor: COLORS.text2, fontSize: 11 },
      grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } },
      rightPriceScale: { borderColor: COLORS.line, scaleMargins: { top: 0.06, bottom: 0.22 } },
      timeScale: { borderColor: COLORS.line, rightOffset: 4, barSpacing: 7 },
      crosshair: { mode: 0 },
      localization: { locale: 'zh-TW' },
    });
    this.candles = this.chart.addCandlestickSeries({
      upColor: COLORS.up, downColor: COLORS.down, borderUpColor: COLORS.up, borderDownColor: COLORS.down,
      wickUpColor: COLORS.up, wickDownColor: COLORS.down, priceLineColor: '#fbb315',
    });
    this.precision = 2;
    this.vol = this.chart.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    this.chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    this.lines = {};
    this.priceLines = [];
    this.vpSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.vpSvg.setAttribute('class', 'vp-overlay');
    container.parentElement.appendChild(this.vpSvg);
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(() => requestAnimationFrame(() => this.drawVP()));
    this.ro = new ResizeObserver(() => requestAnimationFrame(() => this.drawVP()));
    this.ro.observe(container);
    this.chart.subscribeCrosshairMove(p => this.legend(p));
  }
  destroy() { this.ro.disconnect(); this.chart.remove(); this.vpSvg.remove(); }

  setData(bars, opt) {
    this.bars = bars;
    this.opt = opt;
    const intraday = typeof bars[0]?.t === 'number';
    this.chart.applyOptions({ timeScale: { timeVisible: intraday, secondsVisible: false } });
    const prec = opt.precision ?? 2;
    this.candles.applyOptions({ priceFormat: { type: 'price', precision: prec, minMove: prec ? 0.01 : 1 } });
    const T = b => intraday ? b.t + TZ_SHIFT : b.t;
    this.candles.setData(bars.map(b => ({ time: T(b), open: b.o, high: b.h, low: b.l, close: b.c })));
    const L = opt.layers;
    this.vol.setData(L.vol ? bars.map(b => ({ time: T(b), value: b.v || 0, color: b.c >= b.o ? 'rgba(240,72,72,.45)' : 'rgba(31,184,102,.45)' })) : []);
    for (const s of Object.values(this.lines)) this.chart.removeSeries(s);
    this.lines = {};
    const closes = bars.map(b => b.c);
    this.maVals = {};
    for (const n of [5, 10, 20, 60, 120, 240]) {
      if (!L['ma' + n]) continue;
      const v = sma(closes, n);
      this.maVals[n] = v;
      const s = this.chart.addLineSeries({ color: MA_COLORS[n], lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      s.setData(bars.map((b, i) => v[i] == null ? { time: T(b) } : { time: T(b), value: v[i] }));
      this.lines['ma' + n] = s;
    }
    if (L.bb) {
      const m = sma(closes, 20), sd = stdev(closes, 20, m);
      for (const [k, f] of [['bbU', 2], ['bbM', 0], ['bbL', -2]]) {
        const s = this.chart.addLineSeries({ color: '#00a888', lineWidth: 1, lineStyle: f === 0 ? 2 : 0, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        s.setData(bars.map((b, i) => m[i] == null ? { time: T(b) } : { time: T(b), value: m[i] + f * sd[i] }));
        this.lines[k] = s;
      }
    }
    for (const pl of this.priceLines) this.candles.removePriceLine(pl);
    this.priceLines = [];
    const add = (price, color, title, style = 2, width = 1) => {
      if (!isNum(price)) return;
      this.priceLines.push(this.candles.createPriceLine({ price, color, lineWidth: width, lineStyle: style, axisLabelVisible: true, title }));
    };
    const lv = opt.levels || [];
    if (L.ladder) for (const l of lv.filter(l => l.kind === 'prev' || l.kind === 'range')) add(l.price, '#8b95a5', l.label, 1);
    if (L.walls) for (const l of lv.filter(l => l.kind === 'wall')) add(l.price, l.label.includes('買權') ? COLORS.up : COLORS.down, l.label, 2, 2);
    if (L.sigma) for (const l of lv.filter(l => l.kind === 'sigma')) add(l.price, '#e24d8b', l.label, 3);
    if (L.gaps) for (const l of lv.filter(l => l.kind === 'gap')) add(l.price, '#d28e05', l.label, 2);
    if (opt.fit !== false) {
      const n = bars.length;
      this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - (opt.visible || 120)), to: n + 3 });
    }
    this.legend(null);
    requestAnimationFrame(() => this.drawVP());
  }

  drawVP() {
    const svg = this.vpSvg;
    svg.innerHTML = '';
    const bins = this.opt?.layers?.vp ? this.opt.vpBins : null;
    if (!bins || !bins.length) return;
    const H = this.el.clientHeight;
    svg.setAttribute('viewBox', `0 0 90 ${H}`);
    svg.style.height = H + 'px';
    const maxv = Math.max(...bins.map(b => b[2]));
    const nodes = new Set((this.opt.vpNodes || []).map(n => n.mid));
    for (const [lo, hi, v] of bins) {
      const y1 = this.candles.priceToCoordinate(hi), y2 = this.candles.priceToCoordinate(lo);
      if (y1 == null || y2 == null) continue;
      const w = v / maxv * 86;
      const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      const isNode = nodes.has(Math.round((lo + hi) / 2 * 100) / 100);
      r.setAttribute('x', 90 - w); r.setAttribute('y', Math.min(y1, y2) + 0.5);
      r.setAttribute('width', w); r.setAttribute('height', Math.max(1, Math.abs(y2 - y1) - 1));
      r.setAttribute('fill', isNode ? 'rgba(210,142,5,.55)' : 'rgba(139,149,165,.25)');
      svg.appendChild(r);
    }
  }

  legend(p) {
    if (!this.legendEl || !this.bars?.length) return;
    let i = this.bars.length - 1;
    if (p && p.logical != null && p.logical >= 0 && p.logical < this.bars.length) i = Math.round(p.logical);
    const b = this.bars[i];
    const prev = this.bars[i - 1];
    const chg = prev ? b.c - prev.c : null;
    const f = v => isNum(v) ? v.toLocaleString('zh-TW', { maximumFractionDigits: 2 }) : '—';
    const t = typeof b.t === 'number' ? new Date(b.t * 1000).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : b.t;
    const cc = chg == null ? 'flat' : chg > 0 ? 'up' : chg < 0 ? 'down' : 'flat';
    let html = `<span class="muted">${esc(t)}</span><span>開 ${f(b.o)}</span><span>高 ${f(b.h)}</span><span>低 ${f(b.l)}</span><span class="${cc}">收 ${f(b.c)} ${chg != null ? (chg > 0 ? '+' : '') + f(chg) : ''}</span>`;
    if (b.v) html += `<span class="muted lg-x">量 ${f(b.v)}</span>`;
    for (const [n, v] of Object.entries(this.maVals || {})) if (v[i] != null) html += `<span class="lg-x" style="color:${MA_COLORS[n]}">MA${n} ${f(v[i])}</span>`;
    this.legendEl.innerHTML = html;
  }
}
