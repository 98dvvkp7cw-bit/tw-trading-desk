"""研究：把常見說法寫成可檢驗的規則，用歷史資料回測，並和「隨機進場」比較。

方法：
- 每個說法產生 N 個訊號，各自計算之後 k 日報酬。
- 隨機基準：從同一母體（所有可進場的日子／股票日）隨機抽 N 個，計算平均報酬，重複 2000 次。
- 單尾 p 值＝隨機平均報酬「至少和訊號一樣好」的比例。
- 判定：N<20 樣本不足；p<0.05 且前後半段方向一致→有效；p<0.05 但前後半段不一致→不穩定；
  反方向顯著→反向；其餘→沒用（與隨機無異）。
- 注意：多日報酬會重疊、連續出現的訊號會讓 p 值偏樂觀；未計交易成本與滑價。
"""
from __future__ import annotations

import datetime as dt
import math
import random
import zlib
from statistics import mean

from lib import OUT, STORE, load, log, save

N_SIM = 2000
SEED = 20261203


def r(x, n=3):
    return round(x, n) if isinstance(x, (int, float)) and not math.isnan(x) else None


def evaluate(cid, group, title, claim, rule, events, population, direction, horizon, unit="%",
             data_range=None, note=None):
    """events: [(date, ret)]；population: [ret]；direction: +1 說法看漲（或數值越大越支持），−1 看跌。"""
    rng = random.Random(SEED + zlib.crc32(cid.encode()) % 1000)
    n = len(events)
    res = {"id": cid, "group": group, "title": title, "claim": claim, "rule": rule, "horizon": horizon,
           "direction": direction, "n": n, "pop_n": len(population), "unit": unit, "range": data_range,
           "note": note}
    if not population:
        res.update({"verdict": "無資料", "verdict_code": "nodata"})
        return res
    pop_mean = mean(population)
    pop_win = sum(1 for x in population if x * direction > 0) / len(population)
    res.update({"pop_mean": r(pop_mean), "pop_win": r(pop_win * 100, 1)})
    if n == 0:
        res.update({"verdict": "期間內無訊號", "verdict_code": "nodata"})
        return res
    rets = [e[1] for e in events]
    m = mean(rets)
    win = sum(1 for x in rets if x * direction > 0) / n
    sims = []
    k = min(n, len(population))
    for _ in range(N_SIM):
        sims.append(mean(rng.sample(population, k)) if k < len(population) else mean(rng.choices(population, k=k)))
    better = sum(1 for s in sims if s * direction >= m * direction)
    worse = sum(1 for s in sims if s * direction <= m * direction)
    p = (better + 1) / (N_SIM + 1)
    p_opp = (worse + 1) / (N_SIM + 1)
    half = n // 2
    h1 = mean(rets[:half]) - pop_mean if half >= 5 else None
    h2 = mean(rets[half:]) - pop_mean if n - half >= 5 else None
    stable = h1 is not None and h2 is not None and (h1 * direction > 0) and (h2 * direction > 0)
    if n < 20:
        verdict, code = "樣本不足", "few"
    elif p < 0.05 and stable:
        verdict, code = "有效（優於隨機）", "valid"
    elif p < 0.05:
        verdict, code = "顯著但前後期不一致", "unstable"
    elif p_opp < 0.05:
        verdict, code = "反向（說法相反才對）", "reverse"
    else:
        verdict, code = "沒用（與隨機無異）", "useless"
    lo, hi = min(sims), max(sims)
    bins = 30
    step = (hi - lo) / bins or 1e-9
    hist = [0] * bins
    for s in sims:
        hist[min(bins - 1, int((s - lo) / step))] += 1
    sims.sort()
    res.update({"mean": r(m), "win": r(win * 100, 1), "edge": r(m - pop_mean), "p": r(p, 4),
                "p_opp": r(p_opp, 4), "h1_edge": r(h1), "h2_edge": r(h2),
                "rand_p5": r(sims[int(0.05 * N_SIM)]), "rand_p95": r(sims[int(0.95 * N_SIM)]),
                "hist": {"lo": r(lo, 4), "step": r(step, 5), "counts": hist},
                "verdict": verdict, "verdict_code": code,
                "events": [[d, r(x)] for d, x in events[-40:]]})
    return res


def fwd(closes, i, k):
    return (closes[i + k] / closes[i] - 1) * 100 if i + k < len(closes) else None


def taiex_claims(out):
    raw = load(STORE / "taiex_daily.json", {})
    rows = [[d] + v for d, v in sorted(raw.items()) if v[3] is not None]
    # 只用最後一段連續資料（相鄰交易日間隔 > 14 天視為缺漏），避免跨缺口計算報酬
    cut = 0
    for i in range(1, len(rows)):
        if (dt.date.fromisoformat(rows[i][0]) - dt.date.fromisoformat(rows[i - 1][0])).days > 14:
            cut = i
    rows = rows[cut:]
    if len(rows) < 300:
        out.append({"id": "taiex_pending", "group": "大盤技術面", "title": "大盤類說法", "claim": "站上月線、缺口回補、星期效應等",
                    "rule": "", "n": 0, "verdict": f"資料不足（連續資料 {len(rows)} 日，需 ≥ 300）", "verdict_code": "nodata"})
        return
    d = [x[0] for x in rows]
    o = [x[1] for x in rows]
    h = [x[2] for x in rows]
    l = [x[3] for x in rows]
    c = [x[4] for x in rows]
    amt = [x[5] for x in rows]
    rng = f"{d[0]} ～ {d[-1]}（{len(d)} 個交易日）"

    def ma(i, n):
        return sum(c[i - n + 1:i + 1]) / n if i >= n - 1 else None

    def pop(k, start=60):
        return [fwd(c, i, k) for i in range(start, len(c) - k)]

    ev = [(d[i], fwd(c, i, 5)) for i in range(21, len(c) - 5)
          if c[i - 1] <= ma(i - 1, 20) and c[i] > ma(i, 20)]
    out.append(evaluate("taiex_ma20_up", "大盤技術面", "站上月線後偏多", "加權指數站上 20 日均線，之後一週偏多",
                        "收盤由 MA20 下方轉為站上 MA20 的當日收盤進場，持有 5 個交易日", ev, pop(5), 1, "5日", data_range=rng))
    ev = [(d[i], fwd(c, i, 20)) for i in range(21, len(c) - 20)
          if c[i - 1] <= ma(i - 1, 20) and c[i] > ma(i, 20)]
    out.append(evaluate("taiex_ma20_up20", "大盤技術面", "站上月線後一個月偏多", "站上 20 日均線後一個月偏多",
                        "同上，持有 20 個交易日", ev, pop(20), 1, "20日", data_range=rng))
    ev = [(d[i], fwd(c, i, 5)) for i in range(21, len(c) - 5)
          if c[i - 1] >= ma(i - 1, 20) and c[i] < ma(i, 20)]
    out.append(evaluate("taiex_ma20_dn", "大盤技術面", "跌破月線後偏空", "加權指數跌破 20 日均線，之後一週偏空",
                        "收盤由 MA20 上方轉為跌破的當日收盤進場，觀察 5 日報酬", ev, pop(5), -1, "5日", data_range=rng))
    ev = [(d[i], fwd(c, i, 5)) for i in range(60, len(c) - 5)
          if ma(i, 5) > ma(i, 20) > ma(i, 60) and c[i] > ma(i, 5)]
    out.append(evaluate("taiex_bull_align", "大盤技術面", "均線多頭排列時做多", "MA5>MA20>MA60 且收盤在 MA5 之上時做多較有利",
                        "符合條件的每個交易日收盤進場，持有 5 日（訊號連續出現，p 值偏樂觀）", ev, pop(5), 1, "5日", data_range=rng))
    ev = [(d[i], fwd(c, i, 1)) for i in range(60, len(c) - 1) if (c[i] / c[i - 1] - 1) <= -0.02]
    out.append(evaluate("taiex_bigdown_bounce", "大盤技術面", "大跌後隔日反彈", "單日跌超過 2% 後，隔天容易反彈",
                        "日跌幅 ≤ −2% 的收盤進場，持有 1 日", ev, pop(1), 1, "1日", data_range=rng))
    ev = [(d[i], fwd(c, i, 5)) for i in range(60, len(c) - 5) if c[i] < c[i - 1] < c[i - 2] < c[i - 3]]
    out.append(evaluate("taiex_3down", "大盤技術面", "連跌三天後反彈", "連續三天收黑後，接下來一週會反彈",
                        "連續 3 日收盤下跌的收盤進場，持有 5 日", ev, pop(5), 1, "5日", data_range=rng))
    ev = [(d[i], fwd(c, i, 5)) for i in range(60, len(c) - 5)
          if amt[i] and all(amt[i - k] for k in range(1, 21))
          and amt[i] > 1.5 * sum(amt[i - 20:i]) / 20 and c[i] / c[i - 1] - 1 > 0.01]
    out.append(evaluate("taiex_vol_up", "大盤技術面", "量增價漲續攻", "成交金額放大 1.5 倍且上漲超過 1%，後市續強",
                        "成交金額 > 前 20 日均量 1.5 倍且漲幅 > 1% 的收盤進場，持有 5 日", ev, pop(5), 1, "5日", data_range=rng))
    # 星期效應
    p1 = [(d[i], (c[i] / c[i - 1] - 1) * 100) for i in range(1, len(c))]
    mon = [(x, y) for x, y in p1 if dt.date.fromisoformat(x).weekday() == 0]
    out.append(evaluate("taiex_monday", "大盤日曆效應", "週一效應（週一偏弱）", "週一比較容易下跌",
                        "比較週一的當日漲跌幅與所有交易日", mon, [y for _, y in p1], -1, "當日", data_range=rng))
    dec = []
    for y in sorted({x[:4] for x in d}):
        idx = [i for i, x in enumerate(d) if x.startswith(f"{y}-12")]
        prev = [i for i, x in enumerate(d) if x < f"{y}-12"]
        if idx and prev and d[idx[-1]][5:7] == "12" and int(d[idx[-1]][8:]) >= 24:
            dec.append((f"{y}-12", (c[idx[-1]] / c[prev[-1]] - 1) * 100))
    monthly = []
    months = sorted({x[:7] for x in d})
    for a, b in zip(months, months[1:]):
        ia = max(i for i, x in enumerate(d) if x.startswith(a))
        ib = max(i for i, x in enumerate(d) if x.startswith(b))
        monthly.append((c[ib] / c[ia] - 1) * 100)
    out.append(evaluate("taiex_december", "大盤日曆效應", "年底作帳行情（12 月偏多）", "12 月有作帳行情，容易上漲",
                        "12 月整月報酬 vs 所有月份報酬", dec, monthly, 1, "1個月", data_range=rng))
    # 結算週
    settle_idx = []
    for y in range(int(d[0][:4]), int(d[-1][:4]) + 1):
        for mth in range(1, 13):
            first = dt.date(y, mth, 1)
            wed = first + dt.timedelta(days=(2 - first.weekday()) % 7 + 14)
            s = wed.isoformat()
            cand = [i for i, x in enumerate(d) if x >= s]
            if cand and d[cand[0]][:7] == s[:7]:
                settle_idx.append(cand[0])
    ev = [(d[i], (c[i] / c[i - 5] - 1) * 100) for i in settle_idx if i >= 65]
    out.append(evaluate("taiex_settle_week", "大盤日曆效應", "結算週偏空", "月選結算前一週容易被壓低（結算行情）",
                        "月結算日（第三個週三）收盤相對 5 個交易日前的報酬 vs 任意 5 日報酬",
                        ev, [(c[i] / c[i - 5] - 1) * 100 for i in range(65, len(c))], -1, "5日", data_range=rng))
    # 缺口回補
    ev, base = [], []
    rng_ = random.Random(SEED)
    for i in range(60, len(c) - 5):
        if l[i] > h[i - 1]:
            s = (l[i] - h[i - 1]) / l[i]
            filled = min(l[i + 1:i + 6]) <= h[i - 1]
            ev.append((d[i], 100.0 if filled else 0.0))
            for _ in range(20):
                j = rng_.randrange(60, len(c) - 5)
                base.append(100.0 if min(l[j + 1:j + 6]) <= l[j] * (1 - s) else 0.0)
    out.append(evaluate("taiex_gap_fill", "大盤技術面", "向上缺口 5 日內必補", "跳空向上的缺口很快會回補",
                        "向上跳空（當日低 > 前日高）後 5 日內最低價回到前日高的比例；隨機基準＝任意交易日 5 日內回落同樣幅度的比例",
                        ev, base, 1, "5日", unit="% 回補率", data_range=rng))


def tx_claims(out):
    raw = load(STORE / "tx_daily.json", {})
    ds = sorted(raw)
    rows = [(x, raw[x].get("day"), raw[x].get("night")) for x in ds]
    rows = [x for x in rows if x[1] and x[1][4]]
    if len(rows) < 100:
        return
    rng = f"{rows[0][0]} ～ {rows[-1][0]}"
    ev, pop = [], []
    for i in range(1, len(rows)):
        d, day, night = rows[i]
        prev = rows[i - 1][1]
        if not night or not night[4] or night[0] != day[0] or prev[0] != night[0]:
            continue
        nret = (night[4] / prev[4] - 1) * 100
        dret = (day[4] / night[4] - 1) * 100
        pop.append(dret)
        if nret > 0.5:
            ev.append((d, dret))
    out.append(evaluate("tx_night_follow", "台指期", "夜盤大漲，隔天日盤續漲", "夜盤漲超過 0.5%，隔天日盤會延續",
                        "夜盤收盤相對前一日盤收盤上漲 > 0.5%；觀察日盤收盤相對夜盤收盤的報酬", ev, pop, 1, "日盤", data_range=rng))
    ev, pop = [], []
    for i in range(1, len(rows)):
        d, day, _ = rows[i]
        prev = rows[i - 1][1]
        if not day[1]:
            continue
        ret = (day[4] / day[1] - 1) * 100
        pop.append(ret)
        if day[1] / prev[4] - 1 > 0.005:
            ev.append((d, ret))
    out.append(evaluate("tx_gap_open_fade", "台指期", "開高走低", "日盤開高（> 前日收 0.5%）容易開高走低",
                        "日盤開盤高於前一日盤收盤 0.5% 以上；觀察收盤相對開盤的報酬", ev, pop, -1, "日盤", data_range=rng))
    return {r_[0]: r_[1] for r_ in rows}


def flow_claims(out, txmap):
    if not txmap:
        return
    ds = sorted(txmap)
    closes = [txmap[x][4] for x in ds]
    idx = {x: i for i, x in enumerate(ds)}

    def fret(d, k):
        i = idx.get(d)
        return fwd(closes, i, k) if i is not None else None

    inst = load(STORE / "inst_fut.json", {})
    keys = sorted(x for x in inst if x in idx)
    chg = []
    for a, b in zip(keys, keys[1:]):
        fa = ((inst[a].get("TXF") or {}).get("foreign") or {}).get("oi_net")
        fb = ((inst[b].get("TXF") or {}).get("foreign") or {}).get("oi_net")
        if fa is not None and fb is not None:
            chg.append((b, fb - fa))
    if len(chg) > 50:
        rng = f"{chg[0][0]} ～ {chg[-1][0]}"
        vals = sorted(x for _, x in chg)
        q20, q80 = vals[len(vals) // 5], vals[len(vals) * 4 // 5]
        pop = [fret(x, 1) for x, _ in chg if fret(x, 1) is not None]
        ev = [(x, fret(x, 1)) for x, v in chg if v <= q20 and fret(x, 1) is not None]
        out.append(evaluate("fut_foreign_short_add", "法人籌碼", "外資大增空單，隔日跌", "外資台指期淨空單大增，隔天容易跌",
                            f"外資淨未平倉單日減少幅度在最低 20%（≤ {q20:+,} 口）；觀察隔日台指期日盤收盤報酬", ev, pop, -1, "1日", data_range=rng))
        ev = [(x, fret(x, 1)) for x, v in chg if v >= q80 and fret(x, 1) is not None]
        out.append(evaluate("fut_foreign_long_add", "法人籌碼", "外資大增多單，隔日漲", "外資台指期淨多單大增，隔天容易漲",
                            f"外資淨未平倉單日增加在最高 20%（≥ {q80:+,} 口）；觀察隔日報酬", ev, pop, 1, "1日", data_range=rng))
    pcr = load(STORE / "pcr.json", {})
    pk = sorted(x for x in pcr if x in idx)
    if len(pk) > 50:
        rng = f"{pk[0]} ～ {pk[-1]}"
        pop = [fret(x, 5) for x in pk if fret(x, 5) is not None]
        ev = [(x, fret(x, 5)) for x in pk if (pcr[x]["oi_ratio"] or 0) > 120 and fret(x, 5) is not None]
        out.append(evaluate("pcr_high", "選擇權籌碼", "P/C 比高於 120% 偏多", "Put/Call 未平倉比高，代表賣方在下方撐盤，偏多",
                            "P/C 未平倉比 > 120% 的當日收盤進場，持有 5 日（台指期近月）", ev, pop, 1, "5日", data_range=rng))
        ev = [(x, fret(x, 5)) for x in pk if (pcr[x]["oi_ratio"] or 999) < 80 and fret(x, 5) is not None]
        out.append(evaluate("pcr_low", "選擇權籌碼", "P/C 比低於 80% 偏空", "Put/Call 未平倉比低，偏空",
                            "P/C 未平倉比 < 80% 的當日收盤進場，觀察 5 日", ev, pop, -1, "5日", data_range=rng))
    mtx = load(STORE / "mtx_oi.json", {})
    rr = []
    for x in keys:
        m = inst[x].get("MXF")
        if m and mtx.get(x):
            net = sum((m.get(w) or {}).get("oi_net") or 0 for w in ("foreign", "trust", "dealer"))
            rr.append((x, -net / mtx[x] * 100))
    if len(rr) > 50:
        rng = f"{rr[0][0]} ～ {rr[-1][0]}"
        vals = sorted(v for _, v in rr)
        q80 = vals[len(vals) * 4 // 5]
        pop = [fret(x, 5) for x, _ in rr if fret(x, 5) is not None]
        ev = [(x, fret(x, 5)) for x, v in rr if v >= q80 and fret(x, 5) is not None]
        out.append(evaluate("retail_long", "散戶籌碼", "散戶偏多是反指標", "小台散戶多空比偏高（散戶看多）時，之後偏跌",
                            f"小台散戶多空比在最高 20%（≥ {q80:.1f}%）時進場，觀察台指期 5 日報酬", ev, pop, -1, "5日", data_range=rng))
    # 選擇權牆
    summ = load(STORE / "txo_summary.json", {})
    taiex = load(STORE / "taiex_daily.json", {})
    by_exp = {}
    for x in sorted(summ):
        s = (summ[x] or {}).get("near")
        if not s or not s.get("call_wall") or not s.get("put_wall") or not s.get("forward"):
            continue
        if 2 <= (s.get("T_days") or 0) <= 8:
            by_exp.setdefault((s["code"], s["exp"]), (x, s))
    ev, base = [], []
    for (code, exp), (x, s) in sorted(by_exp.items()):
        t = taiex.get(exp)
        if not t or t[0] is None:
            continue
        settle = t[0]  # 以到期日加權指數開盤價近似最後結算價（實際為開盤 15 分鐘平均）
        width = s["call_wall"] - s["put_wall"]
        if width <= 0:
            continue
        inside = s["put_wall"] <= settle <= s["call_wall"]
        ev.append((exp, 100.0 if inside else 0.0))
        lo, hi = s["forward"] - width / 2, s["forward"] + width / 2
        base.append(100.0 if lo <= settle <= hi else 0.0)
    if ev:
        out.append(evaluate("opt_wall", "選擇權籌碼", "最大未平倉是壓力與支撐", "結算前幾天，價外最大未平倉的買權/賣權履約價會守住",
                            "到期前 2–8 天的近週契約，以價外最大 OI 賣權～買權為區間，檢查結算時（以到期日加權開盤價近似）是否落在區間內；"
                            "隨機基準＝同寬度、以當時遠期價置中的區間",
                            ev, base, 1, "到期", unit="% 守住率", data_range=f"{ev[0][0]} ～ {ev[-1][0]}",
                            note="基準是同寬度置中區間的守住率；若牆只是剛好落在常態波動範圍，兩者會相近"))


def stock_claims(out):
    snaps = []
    for p in sorted((STORE / "daily").glob("*.json")):
        s = load(p)
        if s and s.get("twse", {}).get("quotes"):
            snaps.append(s)
    if len(snaps) < 40:
        out.append({"id": "stocks_pending", "group": "個股", "title": "個股類說法", "claim": "爆量長紅、創新高、外資連買等",
                    "rule": "", "n": 0, "verdict": f"資料累積中（目前 {len(snaps)} 個交易日，需 ≥ 40）", "verdict_code": "nodata"})
        return
    dates = [s["date"] for s in snaps]
    series: dict[str, list] = {}
    inst: dict[str, dict] = {}
    for i, s in enumerate(snaps):
        for key in ("twse", "tpex"):
            part = s.get(key) or {}
            for code, q in (part.get("quotes") or {}).items():
                if code.startswith("00"):
                    continue
                series.setdefault(code, [None] * len(snaps))[i] = q
            for code, v in (part.get("inst") or {}).items():
                inst.setdefault(code, {})[s["date"]] = v[0]
    rng = f"{dates[0]} ～ {dates[-1]}（{len(dates)} 日）"
    surge_ev, pop1, pop5, nh_ev, pop20, fs_ev = [], [], [], [], [], []
    for code, arr in series.items():
        closes = [q[4] if q and q[4] else None for q in arr]
        for i in range(21, len(arr) - 1):
            q = arr[i]
            if not q or not q[4] or not closes[i - 1] or not closes[i + 1] or (q[6] or 0) < 50:
                continue
            r1 = (closes[i + 1] / q[4] - 1) * 100
            pop1.append(r1)
            vols = [arr[j][5] for j in range(i - 20, i) if arr[j]]
            chg = q[4] / closes[i - 1] - 1
            if len(vols) == 20 and q[5] > 2 * sum(vols) / 20 and chg > 0.05:
                surge_ev.append((dates[i], r1))
            if i + 5 < len(arr) and closes[i + 5]:
                r5 = (closes[i + 5] / q[4] - 1) * 100
                pop5.append(r5)
                fi = inst.get(code, {})
                if all((fi.get(dates[j]) or 0) > 0 for j in range(i - 4, i + 1)) and dates[i - 4] in fi:
                    fs_ev.append((dates[i], r5))
            if i >= 120 and i + 20 < len(arr) and closes[i + 20]:
                r20 = (closes[i + 20] / q[4] - 1) * 100
                pop20.append(r20)
                prior = [arr[j][2] for j in range(i - 120, i) if arr[j] and arr[j][2]]
                if prior and q[2] and q[2] > max(prior):
                    nh_ev.append((dates[i], r20))
    surge_ev.sort()
    nh_ev.sort()
    fs_ev.sort()
    out.append(evaluate("stk_surge", "個股", "爆量長紅隔日續漲", "成交量爆出 2 倍、漲超過 5% 的股票隔天會續漲",
                        "量 > 前 20 日均量 2 倍且漲幅 > 5%（成交金額 > 5,000 萬）收盤進場，持有 1 日；基準＝同條件流動性的所有股票日",
                        surge_ev, pop1, 1, "1日", data_range=rng))
    out.append(evaluate("stk_newhigh", "個股", "創新高的股票續強", "創 120 日新高的股票，接下來一個月表現較好",
                        "最高價突破前 120 日最高的收盤進場，持有 20 日；基準＝所有股票日",
                        nh_ev, pop20, 1, "20日", data_range=rng))
    out.append(evaluate("stk_foreign_streak", "個股", "外資連買 5 天的股票續漲", "外資連續買超的股票會繼續漲",
                        "外資連續 5 日買超的第 5 日收盤進場，持有 5 日；基準＝所有股票日",
                        fs_ev, pop5, 1, "5日", data_range=rng, note="個股法人資料只回補最近 60 個交易日，之後逐日累積"))
    tdcc = load(STORE / "tdcc.json", {})
    if len(tdcc) < 6:
        out.append({"id": "tdcc_bigholder", "group": "個股", "title": "大戶持股增加的股票會漲",
                    "claim": "千張大戶持股比例增加的股票，之後表現較好", "rule": "週資料，需至少 6 週",
                    "n": 0, "verdict": f"資料累積中（目前 {len(tdcc)} 週，集保只開放最新一週）", "verdict_code": "nodata"})


def playbook_tracking(out):
    hist = load(STORE / "playbook_history.json", {})
    tx = load(STORE / "tx_daily.json", {})
    rows = []
    for key in sorted(hist):
        pb = hist[key]
        d = pb["as_of"]
        nxt = [x for x in sorted(tx) if x > d and (tx[x].get("day") or {})]
        if not nxt:
            continue
        nd = nxt[0]
        day = tx[nd]["day"]
        hi, lo = day[2], day[3]
        for sc in pb["scenarios"]:
            if sc.get("trigger_px") is None:
                continue
            if sc["side"] == "多":
                trig = hi >= sc["trigger_px"]
                tgt = hi >= sc["target_px"]
                inv = lo <= sc["invalid_px"]
            else:
                trig = lo <= sc["trigger_px"]
                tgt = lo <= sc["target_px"]
                inv = hi >= sc["invalid_px"]
            rows.append({"date": d, "next": nd, "side": sc["side"], "title": sc["title"], "triggered": trig,
                         "target_hit": tgt, "invalid_hit": inv,
                         "note": "日 K 無法判斷目標與失效先後" if tgt and inv else ""})
    out.append({"id": "playbook", "group": "劇本追蹤", "title": "每日多空劇本命中紀錄",
                "claim": "本站每日產生的劇本", "rule": "次一日盤高低點是否觸及觸發、目標、失效價",
                "n": len(rows), "verdict": "累積中" if len(rows) < 20 else "見明細", "verdict_code": "track",
                "track": rows[-60:]})


def main(generated):
    out = []
    for fn in (taiex_claims,):
        fn(out)
    txmap = tx_claims(out)
    flow_claims(out, txmap)
    stock_claims(out)
    playbook_tracking(out)
    save(OUT / "research.json", {"generated": generated, "ok": True, "n_sim": N_SIM, "seed": SEED,
                                 "method": __doc__, "claims": out})
    log("research", len(out), "claims")
