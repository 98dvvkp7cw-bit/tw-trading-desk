"""由 store/ 原始資料產出網站用的 site/data/*.json。

不做任何猜測：資料缺漏時輸出 null 並附上原因，前端顯示「無資料」。
"""
from __future__ import annotations

import datetime as dt
import math
import shutil
from statistics import mean

from lib import OUT, STORE, load, log, now, now_iso, save

TX_POINT = 200       # 大台每點 200 元
MTX_POINT = 50


# ---------------- 基本工具 ----------------

def sma(xs, n):
    out, s = [], 0.0
    for i, x in enumerate(xs):
        s += x
        if i >= n:
            s -= xs[i - n]
        out.append(round(s / n, 2) if i >= n - 1 else None)
    return out


def pct(a, b):
    return round((a / b - 1) * 100, 2) if a is not None and b else None


def r2(x, n=2):
    return round(x, n) if isinstance(x, (int, float)) else None


# ---------------- 市場序列 ----------------

def taiex_series():
    raw = load(STORE / "taiex_daily.json", {})
    rows = [[d] + v for d, v in sorted(raw.items()) if v[3] is not None]
    return rows  # [date,o,h,l,c,amount億]


def tx_series():
    raw = load(STORE / "tx_daily.json", {})
    day, night = [], []
    for d, v in sorted(raw.items()):
        if v.get("day") and v["day"][4] is not None:
            x = v["day"]
            day.append([d, x[1], x[2], x[3], x[4], x[5], x[6], x[7], x[0]])
        if v.get("night") and v["night"][4] is not None:
            x = v["night"]
            night.append([d, x[1], x[2], x[3], x[4], x[5], x[0]])
    return day, night


def tx_last(day, night):
    """最新成交價：比較最新日盤與最新夜盤（夜盤 D 早於日盤 D）。"""
    if not day:
        return None
    ld = day[-1]
    if night and night[-1][0] > ld[0]:
        return {"price": night[-1][4], "session": "night", "date": night[-1][0], "contract": night[-1][6]}
    return {"price": ld[4], "session": "day", "date": ld[0], "contract": ld[8]}


# ---------------- 價位階梯 ----------------

def find_gaps(rows, lookback=250):
    """未回補缺口：rows=[date,o,h,l,c,...]，回傳仍未被後續 K 線觸及的缺口。"""
    gaps = []
    start = max(1, len(rows) - lookback)
    for i in range(start, len(rows)):
        prev_h, prev_l = rows[i - 1][2], rows[i - 1][3]
        h, l = rows[i][2], rows[i][3]
        if l > prev_h:
            lo, hi, kind = prev_h, l, "up"
        elif h < prev_l:
            lo, hi, kind = h, prev_l, "down"
        else:
            continue
        # 追蹤後續是否回補（部分回補則縮小缺口）
        for j in range(i + 1, len(rows)):
            if kind == "up":
                hi = min(hi, rows[j][3]) if rows[j][3] < hi else hi
                if rows[j][3] <= lo:
                    hi = lo
                    break
            else:
                lo = max(lo, rows[j][2]) if rows[j][2] > lo else lo
                if rows[j][2] >= hi:
                    lo = hi
                    break
        if hi - lo > 0:
            gaps.append({"date": rows[i][0], "kind": kind, "lo": r2(lo), "hi": r2(hi)})
    return gaps


def volume_profile(bars, n_bins=40):
    """bars=[(h,l,vol)]：把每根 K 的量平均分配到其高低區間，回傳 (bins, 前三大密集區)。"""
    bars = [b for b in bars if b[2] and b[0] is not None and b[1] is not None]
    if not bars:
        return [], []
    hi = max(b[0] for b in bars)
    lo = min(b[1] for b in bars)
    if hi <= lo:
        return [], []
    step = (hi - lo) / n_bins
    vol = [0.0] * n_bins
    for h, l, v in bars:
        a = int((l - lo) / step)
        b = min(n_bins - 1, int((h - lo) / step))
        share = v / (b - a + 1)
        for k in range(a, b + 1):
            vol[k] += share
    bins = [[r2(lo + step * k), r2(lo + step * (k + 1)), round(vol[k])] for k in range(n_bins)]
    # 找局部峰值
    peaks = []
    for k in range(n_bins):
        left = vol[k - 1] if k > 0 else -1
        right = vol[k + 1] if k < n_bins - 1 else -1
        if vol[k] >= left and vol[k] >= right and vol[k] > 0:
            peaks.append(k)
    peaks.sort(key=lambda k: -vol[k])
    total = sum(vol)
    nodes = [{"lo": bins[k][0], "hi": bins[k][1], "mid": r2((bins[k][0] + bins[k][1]) / 2),
              "share": round(vol[k] / total * 100, 1)} for k in peaks[:3]]
    return bins, nodes


def build_ladder(name, price, rows, prev_label, extra_levels, vp_nodes):
    """rows: 日線 [date,o,h,l,c,...]；回傳排序後的價位列表（含距離）。"""
    levels = []

    def add(label, p, kind, note=""):
        if p is None:
            return
        levels.append({"label": label, "price": r2(p), "kind": kind, "note": note,
                       "dist": r2(p - price), "dist_pct": r2((p / price - 1) * 100)})

    if len(rows) >= 2:
        last = rows[-1]
        add(f"{prev_label}高", last[2], "prev", last[0])
        add(f"{prev_label}低", last[3], "prev", last[0])
        add(f"{prev_label}收", last[4], "prev", last[0])
    closes = [r[4] for r in rows]
    for n in (5, 10, 20, 60, 120, 240):
        if len(closes) >= n:
            add(f"MA{n}", sum(closes[-n:]) / n, "ma", f"{n} 日均線")
    if len(rows) >= 20:
        add("20日高", max(r[2] for r in rows[-20:]), "range")
        add("20日低", min(r[3] for r in rows[-20:]), "range")
    if len(rows) >= 240:
        add("52週高", max(r[2] for r in rows[-240:]), "range")
        add("52週低", min(r[3] for r in rows[-240:]), "range")
    gaps = find_gaps(rows)
    # 只列最接近現價的上下各 3 個缺口
    above = sorted([g for g in gaps if g["lo"] >= price], key=lambda g: g["lo"])[:3]
    below = sorted([g for g in gaps if g["hi"] <= price], key=lambda g: -g["hi"])[:3]
    inside = [g for g in gaps if g["lo"] < price < g["hi"]]
    for g in above + below + inside:
        edge = g["lo"] if g["lo"] >= price else g["hi"]
        add("缺口" + ("↑" if g["kind"] == "up" else "↓"), edge, "gap", f"{g['date']} 缺口 {g['lo']}–{g['hi']}")
    for i, nd in enumerate(vp_nodes):
        add(f"密集區{i + 1}", nd["mid"], "vp", f"{nd['lo']}–{nd['hi']}，占量 {nd['share']}%")
    for lv in extra_levels:
        add(lv[0], lv[1], lv[2], lv[3] if len(lv) > 3 else "")
    levels.sort(key=lambda x: -x["price"])
    return {"name": name, "price": price, "levels": levels, "gaps": gaps[-30:]}


# ---------------- 劇本 ----------------

def build_playbook(tx_price, tx_rows, ladder, flows, opt_summary, as_of):
    """規則式多空劇本。所有判斷條件與數字均可在『依據』頁查到。"""
    if not tx_price or len(tx_rows) < 60:
        return {"ok": False, "reason": "台指期日線不足 60 日，無法產生劇本"}
    closes = [r[4] for r in tx_rows]
    ma20 = sum(closes[-20:]) / 20
    ma60 = sum(closes[-60:]) / 60
    ma20_prev = sum(closes[-25:-5]) / 20
    factors = []

    def f(name, score, why):
        factors.append({"name": name, "score": score, "why": why})

    f("趨勢（價 vs 月線）", 1 if tx_price > ma20 else -1, f"現價 {tx_price:.0f} {'在' if tx_price > ma20 else '低於'} MA20 {ma20:.0f}")
    f("趨勢（月線 vs 季線）", 1 if ma20 > ma60 else -1, f"MA20 {ma20:.0f} {'>' if ma20 > ma60 else '<'} MA60 {ma60:.0f}")
    f("月線斜率", 1 if ma20 > ma20_prev else -1, f"MA20 五日前 {ma20_prev:.0f} → 現在 {ma20:.0f}")
    fut = flows.get("fut_inst") or []
    if len(fut) >= 2 and fut[-1].get("foreign") is not None and fut[-2].get("foreign") is not None:
        chg = fut[-1]["foreign"] - fut[-2]["foreign"]
        f("外資台指期淨部位變化", 1 if chg > 0 else (-1 if chg < 0 else 0),
          f"外資淨未平倉 {fut[-2]['foreign']:+,} → {fut[-1]['foreign']:+,} 口（{chg:+,}）")
    retail = flows.get("retail") or []
    if retail and retail[-1].get("ratio") is not None:
        rr = retail[-1]["ratio"]
        f("小台散戶多空比（反指標）", -1 if rr > 10 else (1 if rr < -10 else 0), f"散戶多空比 {rr:+.1f}%（>+10% 視為散戶偏多、反向扣分）")
    pcr = flows.get("pcr") or []
    if pcr and pcr[-1].get("oi_ratio") is not None:
        pr = pcr[-1]["oi_ratio"]
        f("P/C 未平倉比", 1 if pr > 120 else (-1 if pr < 80 else 0), f"P/C OI 比 {pr:.1f}%（>120 偏多、<80 偏空）")
    score = sum(x["score"] for x in factors)
    bias = "偏多" if score >= 2 else ("偏空" if score <= -2 else "中性")

    levels = [l for l in ladder["levels"] if l["kind"] in ("prev", "ma", "gap", "vp", "wall", "range")]
    above = sorted([l for l in levels if l["price"] > tx_price * 1.0005], key=lambda l: l["price"])
    below = sorted([l for l in levels if l["price"] < tx_price * 0.9995], key=lambda l: -l["price"])
    sigma = None
    near = (opt_summary or {}).get("near") or {}
    month = (opt_summary or {}).get("month") or {}
    if near.get("sigma_move") and near.get("T_days"):
        sigma = near["sigma_move"] / math.sqrt(max(near["T_days"], 0.5))  # 換算成約 1 日 1σ
    if sigma is None:
        rets = [abs(closes[i] / closes[i - 1] - 1) for i in range(len(closes) - 20, len(closes))]
        sigma = tx_price * mean(rets) * 1.25
    sigma = round(sigma)

    def pick(lst, min_dist):
        for l in lst:
            if abs(l["price"] - tx_price) >= min_dist:
                return l
        return lst[-1] if lst else None

    res1 = pick(above, sigma * 0.25)
    sup1 = pick(below, sigma * 0.25)
    scen = []
    if res1:
        tgt = next((l for l in above if l["price"] >= res1["price"] + sigma * 0.5), None)
        tgt_p = tgt["price"] if tgt else round(res1["price"] + sigma)
        scen.append({"side": "多", "title": f"突破 {res1['label']} 轉強",
                     "trigger": f"日盤 15 分 K 收盤站上 {res1['price']:.0f}（{res1['label']}）",
                     "target": f"{tgt_p:.0f}" + (f"（{tgt['label']}）" if tgt else "（約 +1 日σ）"),
                     "invalid": f"站上後收回 {res1['price'] - sigma * 0.3:.0f} 以下（突破價 − 0.3σ）",
                     "trigger_px": res1["price"], "target_px": tgt_p, "invalid_px": round(res1["price"] - sigma * 0.3)})
    if sup1:
        tgt = next((l for l in below if l["price"] <= sup1["price"] - sigma * 0.5), None)
        tgt_p = tgt["price"] if tgt else round(sup1["price"] - sigma)
        scen.append({"side": "空", "title": f"跌破 {sup1['label']} 轉弱",
                     "trigger": f"日盤 15 分 K 收盤跌破 {sup1['price']:.0f}（{sup1['label']}）",
                     "target": f"{tgt_p:.0f}" + (f"（{tgt['label']}）" if tgt else "（約 −1 日σ）"),
                     "invalid": f"跌破後收回 {sup1['price'] + sigma * 0.3:.0f} 以上（跌破價 + 0.3σ）",
                     "trigger_px": sup1["price"], "target_px": tgt_p, "invalid_px": round(sup1["price"] + sigma * 0.3)})
    if res1 and sup1:
        scen.append({"side": "盤", "title": f"{sup1['price']:.0f}–{res1['price']:.0f} 區間整理",
                     "trigger": f"開盤後 30 分鐘仍在 {sup1['price']:.0f}–{res1['price']:.0f} 之間",
                     "target": f"區間上下緣來回；中間價 {(sup1['price'] + res1['price']) / 2:.0f}",
                     "invalid": "任一方向 15 分 K 收盤突破區間",
                     "trigger_px": None, "target_px": None, "invalid_px": None})
    order = {"偏多": ["多", "盤", "空"], "偏空": ["空", "盤", "多"], "中性": ["盤", "多", "空"]}[bias]
    scen.sort(key=lambda s: order.index(s["side"]))
    return {"ok": True, "as_of": as_of, "price": tx_price, "bias": bias, "score": score,
            "factors": factors, "sigma_day": sigma, "scenarios": scen,
            "walls": {"near": near, "month": month},
            "method": "多空分數＝各因子 ±1 加總（≥2 偏多、≤−2 偏空）；觸發價取距現價至少 0.25 日σ 的最近價位，"
                      "目標取再往外 ≥0.5σ 的價位，失效為觸發價反向 0.3σ。日σ 取最近到期選擇權隱含波動，"
                      "無則以 20 日平均真實波動估計。此為規則產生，非投資建議。"}


# ---------------- 資金與籌碼 ----------------

def build_flows():
    out = {}
    inst = load(STORE / "inst_fut.json", {})
    mtx_oi = load(STORE / "mtx_oi.json", {})
    fut, retail = [], []
    for d in sorted(inst)[-260:]:
        x = inst[d]
        row = {"date": d}
        for code, key in (("TXF", ""), ("MXF", "mxf_"), ("TMF", "tmf_")):
            for who in ("foreign", "trust", "dealer"):
                v = (x.get(code) or {}).get(who)
                row[key + who] = v["oi_net"] if v else None
                if code == "TXF" and v:
                    row[who + "_trade"] = v["trade_net"]
        fut.append(row)
        m = x.get("MXF")
        if m and d in mtx_oi and mtx_oi[d]:
            inst_net = sum((m.get(w) or {}).get("oi_net") or 0 for w in ("foreign", "trust", "dealer"))
            retail.append({"date": d, "ratio": round(-inst_net / mtx_oi[d] * 100, 2),
                           "retail_net": -inst_net, "oi": mtx_oi[d]})
    out["fut_inst"] = fut
    out["retail"] = retail
    opt = load(STORE / "inst_opt.json", {})
    out["opt_inst"] = [{"date": d,
                        "foreign_call_amt": ((opt[d].get("CALL") or {}).get("foreign") or {}).get("oi_net_amt"),
                        "foreign_put_amt": ((opt[d].get("PUT") or {}).get("foreign") or {}).get("oi_net_amt"),
                        "foreign_call_oi": ((opt[d].get("CALL") or {}).get("foreign") or {}).get("oi_net"),
                        "foreign_put_oi": ((opt[d].get("PUT") or {}).get("foreign") or {}).get("oi_net"),
                        "dealer_call_amt": ((opt[d].get("CALL") or {}).get("dealer") or {}).get("oi_net_amt"),
                        "dealer_put_amt": ((opt[d].get("PUT") or {}).get("dealer") or {}).get("oi_net_amt")}
                       for d in sorted(opt)[-260:]]
    pcr = load(STORE / "pcr.json", {})
    out["pcr"] = [{"date": d, **pcr[d]} for d in sorted(pcr)[-260:]]
    lt = load(STORE / "large_traders.json", {})
    out["large"] = []
    for d in sorted(lt):
        a = lt[d].get("tx_all")
        i = lt[d].get("tx_inst")
        if a:
            out["large"].append({"date": d, "top5_net": a["Top5Buy"] - a["Top5Sell"],
                                 "top10_net": a["Top10Buy"] - a["Top10Sell"],
                                 "inst_top10_net": (i["Top10Buy"] - i["Top10Sell"]) if i else None,
                                 "oi": a["OIOfMarket"]})
    # 現貨法人、融資：來自每日快照
    spot, margin = [], []
    for p in sorted((STORE / "daily").glob("*.json"))[-260:]:
        snap = load(p, {})
        tw = snap.get("twse", {})
        b = tw.get("bfi")
        if b:
            dealer = (b.get("自營商(自行買賣)") or 0) + (b.get("自營商(避險)") or 0)
            foreign = (b.get("外資及陸資(不含外資自營商)") or 0) + (b.get("外資自營商") or 0)
            spot.append({"date": snap["date"], "foreign": round(foreign / 1e8, 2),
                         "trust": round((b.get("投信") or 0) / 1e8, 2), "dealer": round(dealer / 1e8, 2),
                         "total": round((b.get("合計") or 0) / 1e8, 2)})
        m = tw.get("margin")
        if m:
            fin = m.get("融資金額(仟元)")
            short = m.get("融券(交易單位)")
            margin.append({"date": snap["date"],
                           "fin_amt": round(fin[1] / 1e5, 2) if fin and fin[1] else None,  # 億元
                           "fin_chg": round((fin[1] - fin[0]) / 1e5, 2) if fin and fin[0] and fin[1] else None,
                           "short": short[1] if short else None,
                           "short_chg": (short[1] - short[0]) if short and short[0] is not None and short[1] is not None else None})
    out["spot_inst"] = spot
    out["margin"] = margin
    return out


# ---------------- 選擇權 ----------------

def build_options(tx_price):
    import fetch_options as fo
    files = sorted((STORE / "txo").glob("*.json"))
    summary = load(STORE / "txo_summary.json", {})
    margins = load(STORE / "margins.json", {})
    if not files:
        return {"ok": False, "reason": "尚無選擇權資料"}
    date = files[-1].stem
    chains = load(files[-1], {})
    exps = sorted(((e["exp"], code) for code, e in chains.items() if e["exp"] and e["exp"] >= date))[:6]
    out_ch = []
    for exp, code in exps:
        e = chains[code]
        T = fo.year_frac(date, exp)
        ks = sorted(int(k) for k in e["k"])
        rows = []
        both = [(abs(e["k"][str(k)][1] - e["k"][str(k)][5]), k) for k in ks
                if e["k"][str(k)][1] and e["k"][str(k)][5]]
        atm = min(both)[1] if both else None
        F = (atm + e["k"][str(atm)][1] - e["k"][str(atm)][5]) if atm else tx_price
        for k in ks:
            v = e["k"][str(k)]
            n = (e.get("n") or {}).get(str(k)) or [None, None]
            civ = fo.implied_vol(v[1], F, k, T, True) if v[1] and T > 0 and k >= F else None
            piv = fo.implied_vol(v[5], F, k, T, False) if v[5] and T > 0 and k <= F else None
            rows.append([k, v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], n[0], n[1],
                         r2(civ, 4), r2(piv, 4)])
        out_ch.append({"code": code, "exp": exp, "T_days": round(T * 365, 2), "atm": atm,
                       "forward": r2(F, 1), "rows": rows})
    hist = [{"date": d, **{k: summary[d].get(k) for k in ("near", "month")}} for d in sorted(summary)[-120:]]
    pick = {k: v for k, v in margins.items() if any(s in k for s in ("臺股期貨", "小型臺指", "微型臺指", "臺指選擇權"))}
    return {"ok": True, "date": date, "tx_price": tx_price, "chains": out_ch,
            "summary": summary.get(date), "history": hist, "margins": pick,
            "fields": ["履約價", "買權收盤", "買權結算", "買權OI", "買權量", "賣權收盤", "賣權結算", "賣權OI", "賣權量",
                       "買權夜盤收", "賣權夜盤收", "買權IV", "賣權IV"]}


# ---------------- 事件日曆 ----------------

FOMC_2026 = [("2026-01-27", "2026-01-28"), ("2026-03-17", "2026-03-18"), ("2026-04-28", "2026-04-29"),
             ("2026-06-16", "2026-06-17"), ("2026-07-28", "2026-07-29"), ("2026-09-15", "2026-09-16"),
             ("2026-10-27", "2026-10-28"), ("2026-12-08", "2026-12-09")]


def third_wednesday(y, m):
    d = dt.date(y, m, 1)
    d += dt.timedelta(days=(2 - d.weekday()) % 7)
    return d + dt.timedelta(days=14)


def build_events(opt):
    today = now().date()
    ev = []
    hol = load(STORE / "holidays.json", [])
    for h in hol:
        if h["date"] >= (today - dt.timedelta(days=7)).isoformat():
            ev.append({"date": h["date"], "type": "休市/開市", "title": h["name"], "detail": h["desc"],
                       "src": "holidays"})
    seen = set()
    for c in (opt.get("chains") or []):
        if c["exp"] not in seen:
            seen.add(c["exp"])
            kind = "月選結算" if c["code"].isdigit() else ("週三選擇權結算" if "W" in c["code"] else "週五選擇權結算")
            ev.append({"date": c["exp"], "type": "結算", "title": f"臺指選擇權 {c['code']} 到期",
                       "detail": "期交所掛牌契約之到期日", "src": "txo"})
    for i in range(0, 4):
        y, m = today.year + (today.month - 1 + i) // 12, (today.month - 1 + i) % 12 + 1
        d = third_wednesday(y, m).isoformat()
        if d not in seen and d >= today.isoformat():
            ev.append({"date": d, "type": "結算", "title": f"台指期 {y}{m:02d} 月契約到期（規則推算）",
                       "detail": "依期交所規則：到期月份第三個星期三；遇假日順延，以期交所公告為準", "src": "rule"})
    for a, b in FOMC_2026:
        if b >= today.isoformat():
            ev.append({"date": b, "type": "國際", "title": "FOMC 利率決策（台灣時間次日凌晨公布）",
                       "detail": f"會期 {a}～{b}；來源：Federal Reserve 2026 年會議時程", "src": "fomc"})
    for x in load(STORE / "exdiv_upcoming.json", []):
        if x.get("date") and x["date"] >= today.isoformat():
            cash = f"，現金 {x['cash']} 元" if x.get("cash") else ""
            ev.append({"date": x["date"], "type": "除權息", "title": f"{x['code']} {x['name']} 除{x['kind'].replace('除', '')}",
                       "detail": f"{x['mkt']}{cash}", "src": "exdiv_upcoming", "code": x["code"]})
    for i in range(0, 3):
        y, m = today.year + (today.month - 1 + i) // 12, (today.month - 1 + i) % 12 + 1
        d = dt.date(y, m, 10).isoformat()
        if d >= today.isoformat():
            ev.append({"date": d, "type": "公告", "title": "上市櫃公司月營收公布期限",
                       "detail": "依證交法施行細則，每月 10 日前公告上月營收", "src": "rule"})
    d = today
    for _ in range(3):
        d += dt.timedelta(days=(4 - d.weekday()) % 7 or 7)
        ev.append({"date": d.isoformat(), "type": "公告", "title": "集保股權分散表更新（資料日為當週五）",
                   "detail": "臺灣集中保管結算所開放資料", "src": "tdcc"})
    ev.sort(key=lambda e: (e["date"], e["type"]))
    return ev


# ---------------- 主程序 ----------------

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    generated = now_iso()
    taiex = taiex_series()
    tx_day, tx_night = tx_series()
    t5 = load(STORE / "taiex_5m.json", {})
    t1 = load(STORE / "tx_1m.json", {"day": [], "night": []})

    # 加權現價：盤中 Yahoo 較新則用之
    taiex_price = taiex[-1][4] if taiex else None
    taiex_price_src = {"src": "taiex_daily", "date": taiex[-1][0] if taiex else None}
    if t5.get("last") and t5.get("time"):
        t5d = dt.datetime.fromtimestamp(t5["time"], dt.timezone(dt.timedelta(hours=8))).date().isoformat()
        if not taiex or t5d >= taiex[-1][0]:
            taiex_price = t5["last"]
            taiex_price_src = {"src": "taiex_5m", "date": t5d}
    txl = tx_last(tx_day, tx_night)

    save(OUT / "market.json", {
        "generated": generated,
        "taiex": {"fields": ["date", "o", "h", "l", "c", "amount_yi"], "rows": [r[:6] for r in taiex]},
        "tx_day": {"fields": ["date", "o", "h", "l", "c", "vol", "settle", "oi", "contract"], "rows": tx_day},
        "tx_night": {"fields": ["date", "o", "h", "l", "c", "vol", "contract"], "rows": tx_night},
        "taiex_last": {"price": taiex_price, **taiex_price_src, "prev_close": t5.get("prev_close")},
        "tx_last": txl,
    })
    save(OUT / "intraday.json", {"generated": generated, "taiex_5m": t5.get("bars", []),
                                 "tx_1m_day": t1.get("day", []), "tx_1m_night": t1.get("night", []),
                                 "tx_contracts": t1.get("contract", {})})

    flows = build_flows()
    opt = build_options(txl["price"] if txl else None)
    summ = opt.get("summary") or {}

    def wall_levels():
        lv = []
        for key, lab in (("near", "近週"), ("month", "月選")):
            s = summ.get(key) or {}
            if s.get("call_wall"):
                lv.append((f"{lab}買權牆", s["call_wall"], "wall", f"{s['code']} 未平倉最大價外買權"))
            if s.get("put_wall"):
                lv.append((f"{lab}賣權牆", s["put_wall"], "wall", f"{s['code']} 未平倉最大價外賣權"))
            if s.get("sigma_move") and s.get("forward"):
                lv.append((f"{lab}+1σ", s["forward"] + s["sigma_move"], "sigma", f"到期 {s['exp']} 隱含波動 {s['iv'] * 100:.1f}%"))
                lv.append((f"{lab}−1σ", s["forward"] - s["sigma_move"], "sigma", f"到期 {s['exp']} 隱含波動 {s['iv'] * 100:.1f}%"))
        return lv

    ladders = {}
    if txl:
        # 成交密集區：有 1 分線用近 5 個日盤，否則用 60 日日線
        day1 = t1.get("day") or []
        if len(day1) > 600:
            vp_bins, vp_nodes = volume_profile([(b[2], b[3], b[5]) for b in day1[-1500:]], 50)
            vp_src = "近 5 日盤 1 分 K"
        else:
            vp_bins, vp_nodes = volume_profile([(r[2], r[3], r[5]) for r in tx_day[-60:]], 40)
            vp_src = "近 60 日日 K（量平均分配於高低區間）"
        lad = build_ladder("台指期近月", txl["price"], [r[:5] for r in tx_day], "前日盤",
                           wall_levels(), vp_nodes)
        if tx_night:
            n = tx_night[-1]
            for lab, p in (("夜盤高", n[2]), ("夜盤低", n[3])):
                lad["levels"].append({"label": lab, "price": p, "kind": "prev", "note": n[0],
                                      "dist": r2(p - txl["price"]), "dist_pct": r2((p / txl["price"] - 1) * 100)})
            lad["levels"].sort(key=lambda x: -x["price"])
        lad.update({"vp_bins": vp_bins, "vp_src": vp_src, "session": txl["session"], "date": txl["date"]})
        ladders["tx"] = lad
    if taiex_price:
        vp_bins, vp_nodes = volume_profile([(r[2], r[3], r[5]) for r in taiex[-60:]], 40)
        # 收盤後最新一根日 K 即為「前一完整交易日」；盤中則為昨日
        lad = build_ladder("加權指數", taiex_price, taiex, "前日", [], vp_nodes)
        lad.update({"vp_bins": vp_bins, "vp_src": "近 60 日日 K 成交金額", "date": taiex_price_src["date"]})
        ladders["taiex"] = lad
    save(OUT / "ladder.json", {"generated": generated, **ladders})

    pb = build_playbook(txl["price"] if txl else None, [r[:5] for r in tx_day], ladders.get("tx", {"levels": []}),
                        flows, summ, txl["date"] if txl else None)
    pb["generated"] = generated
    save(OUT / "playbook.json", pb)
    if pb.get("ok"):
        hist = load(STORE / "playbook_history.json", {})
        hist[pb["as_of"] + "|" + (txl["session"] if txl else "")] = {k: pb[k] for k in ("as_of", "price", "bias", "score", "scenarios", "sigma_day")}
        save(STORE / "playbook_history.json", hist)
        save(OUT / "playbook_history.json", hist)

    save(OUT / "flows.json", {"generated": generated, **flows})
    save(OUT / "options.json", {"generated": generated, **opt})
    save(OUT / "news.json", {"generated": generated, "items": load(STORE / "news.json", []),
                             "global": load(STORE / "global.json", [])})
    save(OUT / "events.json", {"generated": generated, "events": build_events(opt)})

    import build_stocks
    build_stocks.main(generated)
    try:
        import research
        research.main(generated)
    except Exception as e:  # noqa: BLE001
        log("research 失敗", e)
        save(OUT / "research.json", {"generated": generated, "ok": False, "reason": str(e)})

    reg = load(STORE / "sources.json", {})
    save(OUT / "sources.json", {"generated": generated, "sources": reg})
    log("build 完成 →", OUT)


if __name__ == "__main__":
    main()
