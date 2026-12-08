// 共用工具：資料載入、格式化、DOM 輔助
const cache = new Map();

export async function data(name, { fresh = false } = {}) {
  if (!fresh && cache.has(name)) return cache.get(name);
  const p = fetch(`data/${name}.json?t=${Math.floor(Date.now() / 60000)}`).then(r => {
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    return r.json();
  });
  cache.set(name, p);
  p.catch(() => cache.delete(name));
  return p;
}
export function clearCache() { cache.clear(); }

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function isNum(x) { return typeof x === 'number' && isFinite(x); }
export function fmt(x, d = 0) {
  if (!isNum(x)) return '<span class="nodata">無資料</span>';
  return x.toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function fmtS(x, d = 0) {  // 帶正負號
  if (!isNum(x)) return '<span class="nodata">無資料</span>';
  return (x > 0 ? '+' : '') + x.toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function fmtU(x, d = 0, unit = '') { return isNum(x) ? fmt(x, d) + unit : fmt(x); }
export function cls(x) { return !isNum(x) || x === 0 ? 'flat' : x > 0 ? 'up' : 'down'; }
export function colored(x, d = 0, suffix = '') {
  if (!isNum(x)) return '<span class="nodata">無資料</span>';
  return `<span class="${cls(x)} num">${fmtS(x, d)}${suffix}</span>`;
}
export function pctOf(a, b) { return isNum(a) && isNum(b) && b ? (a / b - 1) * 100 : null; }

export function timeAgo(iso) {
  if (!iso) return '未知';
  const t = new Date(iso).getTime();
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return '剛剛';
  if (m < 60) return `${m} 分鐘前`;
  if (m < 60 * 24) return `${Math.round(m / 60)} 小時前`;
  return `${Math.round(m / 1440)} 天前`;
}
export function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

// 來源標籤：精簡顯示「來源 · 資料日」，滑過看完整資訊，點擊到依據頁
export function srcTag(keys, sources) {
  const ks = Array.isArray(keys) ? keys : [keys];
  const ss = ks.map(k => [k, sources?.[k]]);
  const bad = ss.filter(([, s]) => !s || s.status !== 'ok');
  const SHORT = [['臺灣證券交易所', '證交所'], ['證券櫃檯買賣中心', '櫃買'], ['臺灣期貨交易所', '期交所'], ['臺灣集中保管結算所', '集保'], ['Yahoo', 'Yahoo'], ['鉅亨', '鉅亨網']];
  const provs = [...new Set(ss.filter(([, s]) => s).flatMap(([, s]) => SHORT.filter(([k]) => s.provider.includes(k)).map(([, v]) => v)))];
  const asof = ss.map(([, s]) => s?.as_of).filter(Boolean).map(x => x.slice(5, 10)).sort();
  const title = ss.map(([k, s]) => s ? `${s.name}｜${s.provider}｜資料日 ${s.as_of || '—'}｜最後成功 ${s.last_success || '無'}${s.status !== 'ok' ? '｜錯誤：' + s.error : ''}` : `${k}：尚無紀錄`).join('\n');
  return `<a class="src ${bad.length ? 'warn' : ''}" href="#/basis?src=${ks[0]}" title="${esc(title)}">${esc(provs.join('·') || '來源')} ${asof.length ? asof[0] === asof[asof.length - 1] ? asof[0] : asof[0] + '~' + asof[asof.length - 1] : ''}${bad.length ? ' ⚠' : ''} ⓘ</a>`;
}

export const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('twd.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('twd.' + k, JSON.stringify(v)); } catch { /* 瀏覽器不允許儲存時略過 */ } },
};

// 浮動提示
let tipEl;
export function tip(html, x, y) {
  if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'tip'; document.body.appendChild(tipEl); }
  if (html == null) { tipEl.style.display = 'none'; return; }
  tipEl.innerHTML = html;
  tipEl.style.display = 'block';
  const w = tipEl.offsetWidth, hh = tipEl.offsetHeight;
  tipEl.style.left = Math.min(window.innerWidth - w - 8, x + 14) + 'px';
  tipEl.style.top = Math.max(8, Math.min(window.innerHeight - hh - 8, y + 14)) + 'px';
}

export const COLORS = {
  up: '#f04848', down: '#1fb866', flat: '#c9ced6', text2: '#9aa4b2', grid: '#1c232e', line: '#2e3848',
  c: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#9887ef', '#8b95a5'],
};

export function sortTable(rows, key, dir) {
  return rows.slice().sort((a, b) => {
    const x = typeof key === 'function' ? key(a) : a[key];
    const y = typeof key === 'function' ? key(b) : b[key];
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return (x > y ? 1 : x < y ? -1 : 0) * dir;
  });
}
