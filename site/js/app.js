// 路由與全域狀態列
import { data, $, $$, fmt, colored, isNum, timeAgo, clearCache, esc } from './util.js';

const pages = {
  now: () => import('./pages/now.js'),
  screener: () => import('./pages/screener.js'),
  etf: () => import('./pages/etf.js'),
  options: () => import('./pages/options.js'),
  basis: () => import('./pages/basis.js'),
  research: () => import('./pages/research.js'),
};
let current = null;

function parseHash() {
  const [path, q] = (location.hash.replace(/^#\/?/, '') || 'now').split('?');
  return { page: pages[path] ? path : 'now', params: new URLSearchParams(q || '') };
}

async function route() {
  const { page, params } = parseHash();
  $$('#tabs a').forEach(a => a.classList.toggle('active', a.dataset.page === page));
  const view = $('#view');
  if (current?.page === page && current.mod.update) { current.mod.update(params); return; }
  if (current?.mod.destroy) current.mod.destroy();
  view.innerHTML = '<div class="loading">載入中…</div>';
  try {
    const mod = await pages[page]();
    current = { page, mod };
    await mod.render(view, params);
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div class="card"><div class="body"><p class="warn">頁面載入失敗：${esc(e.message)}</p>
      <p class="muted">若剛部署完成，資料檔可能尚未產生；請稍候或至「依據」頁查看資料狀態。</p></div></div>`;
  }
}

async function topbar() {
  try {
    const [m, s, n] = await Promise.all([data('market'), data('sources'), data('news')]);
    const q = [];
    if (m.tx_last) {
      const day = m.tx_day.rows;
      const prev = m.tx_last.session === 'night' ? day[day.length - 1]?.[4] : day[day.length - 2]?.[4];
      q.push(`<span class="q"><b>台指期${m.tx_last.session === 'night' ? '夜' : ''}</b><span class="num">${fmt(m.tx_last.price)}</span>${colored(isNum(prev) ? m.tx_last.price - prev : null)}</span>`);
    }
    const tl = m.taiex_last;
    if (tl?.price) {
      const rows = m.taiex.rows;
      const prev = tl.prev_close ?? (rows.length > 1 ? rows[rows.length - 2][4] : null);
      q.push(`<span class="q"><b>加權</b><span class="num">${fmt(tl.price, 2)}</span>${colored(isNum(prev) ? tl.price - prev : null, 2)}</span>`);
    }
    for (const g of (n.global || []).filter(g => ['^SOX', 'TSM', '^IXIC'].includes(g.symbol))) {
      q.push(`<span class="q"><b>${esc(g.name)}</b>${colored(g.chg_pct, 2, '%')}</span>`);
    }
    $('#ticker').innerHTML = q.join('');
    const all = Object.values(s.sources || {});
    const bad = all.filter(x => x.status !== 'ok');
    const st = $('#status');
    st.className = 'status ' + (bad.length ? 'err' : 'ok');
    st.textContent = bad.length ? `${bad.length} 項資料異常` : `更新 ${timeAgo(s.generated)}`;
    st.title = `資料產出時間 ${s.generated}` + (bad.length ? '\n異常：' + bad.map(b => b.name).join('、') : '');
  } catch (e) {
    $('#status').textContent = '資料未載入';
    $('#status').className = 'status err';
  }
}

window.addEventListener('hashchange', route);
window.addEventListener('DOMContentLoaded', () => {
  route();
  topbar();
  // 每 5 分鐘重新讀取資料（排程更新後自動反映）
  setInterval(() => { clearCache(); topbar(); if (current?.mod.refresh) current.mod.refresh(); }, 5 * 60 * 1000);
});
