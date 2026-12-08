"""個股篩選指標、族群強弱、資金排行、個股檔、ETF 配息資料。"""
from __future__ import annotations

import datetime as dt
import math
import shutil
from statistics import median, pstdev

from lib import OUT, STORE, load, log, save


def r2(x, n=2):
    return round(x, n) if isinstance(x, (int, float)) and not (isinstance(x, float) and math.isnan(x)) else None


def load_snaps():
    snaps = []
    for p in sorted((STORE / "daily").glob("*.json")):
        s = load(p)
        if s and s.get("twse", {}).get("quotes"):
            snaps.append(s)
    return snaps


def assemble(snaps):
    """-> {code: {"name","mkt","rows":[[d,o,h,l,c,v,amt]], "inst":[[d,f,t,dl]]}}"""
    st: dict[str, dict] = {}
    for s in snaps:
        d = s["date"]
        for mkt, key in (("上市", "twse"), ("上櫃", "tpex")):
            part = s.get(key) or {}
            for code, q in (part.get("quotes") or {}).items():
                name, o, h, l, c, v, amt = q
                x = st.setdefault(code, {"name": name, "mkt": mkt, "rows": [], "inst": []})
                x["name"], x["mkt"] = name, mkt
                if c is None:  # 無成交：沿用前收、量 0（不產生虛構 OHLC，標為 null）
                    x["rows"].append([d, None, None, None, None, 0, 0])
                else:
                    x["rows"].append([d, o, h, l, c, v, amt])
            for code, iv in (part.get("inst") or {}).items():
                if code in st:
                    st[code]["inst"].append([d] + iv)
    return st


def metrics(code, x, prof, tdcc_hist, tdcc_dates):
    rows = [r for r in x["rows"] if r[4] is not None]
    if len(rows) < 2:
        return None
    c = [r[4] for r in rows]
    v = [r[5] for r in x["rows"]]
    last = rows[-1]
    n = len(c)

    def ma(k):
        return sum(c[-k:]) / k if n >= k else None

    def ret(k):
        return (c[-1] / c[-1 - k] - 1) * 100 if n > k else None

    rets = [math.log(c[i] / c[i - 1]) for i in range(max(1, n - 20), n) if c[i - 1] > 0 and c[i] > 0]
    vol20 = pstdev(rets) * math.sqrt(250) * 100 if len(rets) >= 10 else None
    trs = []
    for i in range(max(1, n - 14), n):
        h, l, pc = rows[i][2], rows[i][3], rows[i - 1][4]
        trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    atr_pct = (sum(trs) / len(trs)) / c[-1] * 100 if trs else None
    span = min(n, 240)
    hi = max(r[2] for r in rows[-span:])
    lo = min(r[3] for r in rows[-span:])
    pos = (c[-1] - lo) / (hi - lo) * 100 if hi > lo else None
    vavg5 = sum(v[-6:-1]) / 5 if len(v) >= 6 else None
    vavg20 = sum(v[-21:-1]) / 20 if len(v) >= 21 else None
    inst = x["inst"]

    def isum(idx, k):
        if len(inst) < 1:
            return None
        return sum(r[idx] for r in inst[-k:])

    streak = 0  # 外資連買(+)/連賣(-)天數
    for r in reversed(inst):
        sg = 1 if r[1] > 0 else (-1 if r[1] < 0 else 0)
        if sg == 0 or (streak and (streak > 0) != (sg > 0)):
            break
        streak += sg
    m5, m10, m20, m60, m120, m240 = (ma(k) for k in (5, 10, 20, 60, 120, 240))
    p = prof.get(code, {})
    td = None
    if tdcc_dates:
        cur = (tdcc_hist.get(tdcc_dates[-1]) or {}).get(code)
        old = (tdcc_hist.get(tdcc_dates[-5]) or {}).get(code) if len(tdcc_dates) >= 5 else None
        prev = (tdcc_hist.get(tdcc_dates[-2]) or {}).get(code) if len(tdcc_dates) >= 2 else None
        if cur:
            td = {"p400": cur[0], "p1000": cur[1], "holders": cur[3],
                  "p400_chg1w": r2(cur[0] - prev[0]) if prev else None,
                  "p400_chg4w": r2(cur[0] - old[0]) if old else None,
                  "holders_chg1w": (cur[3] - prev[3]) if prev else None}
    close = c[-1]
    return {
        "code": code, "name": x["name"], "mkt": x["mkt"], "ind": p.get("ind") or ("ETF" if code.startswith("00") else "其他"),
        "etf": code.startswith("00"), "date": last[0], "close": close,
        "chg": r2((c[-1] / c[-2] - 1) * 100), "vol": last[5], "amt": last[6],
        "vratio5": r2(last[5] / vavg5) if vavg5 else None, "vratio20": r2(last[5] / vavg20) if vavg20 else None,
        "vavg20": round(vavg20) if vavg20 else None,
        "ma5": r2(m5), "ma10": r2(m10), "ma20": r2(m20), "ma60": r2(m60), "ma120": r2(m120), "ma240": r2(m240),
        "bull_align": bool(m5 and m10 and m20 and m60 and m5 > m10 > m20 > m60),
        "bear_align": bool(m5 and m10 and m20 and m60 and m5 < m10 < m20 < m60),
        "r5": r2(ret(5)), "r20": r2(ret(20)), "r60": r2(ret(60)), "r120": r2(ret(120)),
        "vol20": r2(vol20, 1), "atr_pct": r2(atr_pct), "hi": hi, "lo": lo, "pos": r2(pos, 1),
        "from_hi": r2((close / hi - 1) * 100), "span": span,
        "new_hi": bool(n >= 60 and last[2] >= hi), "new_lo": bool(n >= 60 and last[3] <= lo),
        "f1": inst[-1][1] if inst and inst[-1][0] == last[0] else None,
        "f5": isum(1, 5), "f20": isum(1, 20), "t5": isum(2, 5), "t20": isum(2, 20), "d5": isum(3, 5),
        "f_streak": streak,
        "f20_pct": r2(isum(1, 20) * 1000 / p["shares"] * 100, 3) if p.get("shares") and inst else None,
        "tdcc": td,
        "cap": r2(close * p["shares"] / 1e8, 0) if p.get("shares") else None,  # 市值（億）
    }


def build_sectors(st, scr, snaps):
    by: dict[str, list] = {}
    for m in scr:
        if m["etf"] or m["ind"] in ("管理股票",):
            continue
        by.setdefault(m["ind"], []).append(m)
    out = []
    for ind, ms in by.items():
        if len(ms) < 3:
            continue
        amt = sum(m["amt"] or 0 for m in ms)
        amt5 = []
        for m in ms:
            rows = st[m["code"]]["rows"]
            if len(rows) >= 6:
                amt5.append(sum(r[6] or 0 for r in rows[-6:-1]) / 5)
        f5_val = sum((m["f5"] or 0) * m["close"] / 1e5 for m in ms)  # 張 × 價 → 億元
        t5_val = sum((m["t5"] or 0) * m["close"] / 1e5 for m in ms)
        out.append({"ind": ind, "n": len(ms),
                    "chg": r2(median([m["chg"] for m in ms if m["chg"] is not None])),
                    "r5": r2(median([m["r5"] for m in ms if m["r5"] is not None] or [0])),
                    "r20": r2(median([m["r20"] for m in ms if m["r20"] is not None] or [0])),
                    "up_pct": r2(sum(1 for m in ms if (m["chg"] or 0) > 0) / len(ms) * 100, 0),
                    "above_ma20_pct": r2(sum(1 for m in ms if m["ma20"] and m["close"] > m["ma20"]) / len(ms) * 100, 0),
                    "amt": round(amt), "amt_ratio": r2(amt / sum(amt5)) if amt5 and sum(amt5) else None,
                    "f5_yi": r2(f5_val, 1), "t5_yi": r2(t5_val, 1),
                    "leaders": [[m["code"], m["name"], m["chg"]] for m in sorted(ms, key=lambda m: -(m["amt"] or 0))[:5]]})
    total = sum(s["amt"] for s in out) or 1
    for s in out:
        s["amt_share"] = r2(s["amt"] / total * 100, 1)
    out.sort(key=lambda s: -(s["r5"] or 0))
    # 官方類股指數
    idx_hist = [(s["date"], s["twse"].get("indices") or {}) for s in snaps]
    official = []
    if idx_hist:
        last_d, last = idx_hist[-1]
        for name, val in last.items():
            if not val or not name.endswith("類指數"):
                continue
            def back(k):
                if len(idx_hist) > k:
                    v = idx_hist[-1 - k][1].get(name)
                    return r2((val / v - 1) * 100) if v else None
                return None
            official.append({"name": name.replace("類指數", ""), "close": val, "chg": back(1), "r5": back(5),
                             "r20": back(20), "r60": back(60)})
    return out, official


def build_rank(scr):
    stk = [m for m in scr if m["amt"]]
    val = lambda m, k: (m[k] or 0) * m["close"] / 1e5  # noqa: E731  張→億元
    pick = lambda m: {k: m[k] for k in ("code", "name", "ind", "close", "chg", "amt", "vratio20", "f1", "f5", "t5")}  # noqa: E731
    return {
        "amount": [pick(m) for m in sorted(stk, key=lambda m: -m["amt"])[:40]],
        "foreign_buy": [dict(pick(m), val=r2(val(m, "f5"), 2)) for m in sorted(stk, key=lambda m: -val(m, "f5"))[:30]],
        "foreign_sell": [dict(pick(m), val=r2(val(m, "f5"), 2)) for m in sorted(stk, key=lambda m: val(m, "f5"))[:30]],
        "trust_buy": [dict(pick(m), val=r2(val(m, "t5"), 2)) for m in sorted(stk, key=lambda m: -val(m, "t5"))[:30]],
        "volume_surge": [pick(m) for m in sorted([m for m in stk if m["vratio20"] and m["amt"] > 50],
                                                 key=lambda m: -m["vratio20"])[:30]],
    }


def build_etf(st, scr, prof_etf):
    dj = load(STORE / "dividends.json", {"rows": {}, "done_months": []})
    divs = dj["rows"]
    months = sorted(dj.get("done_months") or [])
    # 檢查除權息資料是否連續涵蓋最近 12 個月，否則殖利率與頻率標為資料不足
    need = {(dt.date.today().replace(day=1) - dt.timedelta(days=31 * i)).strftime("%Y-%m") for i in range(1, 13)}
    covered = need.issubset(set(months))
    by: dict[str, list] = {}
    for code, d, cash, pre_close, name in divs.values():
        if code.startswith("00") and cash:
            by.setdefault(code, []).append([d, cash, pre_close])
    out = []
    smap = {m["code"]: m for m in scr}
    for code in sorted(set(by) | {m["code"] for m in scr if m["etf"]}):
        m = smap.get(code)
        dv = sorted(by.get(code, []))
        last_d = dv[-1][0] if dv else None
        cutoff = (dt.date.fromisoformat(m["date"]) - dt.timedelta(days=365)).isoformat() if m else None
        ttm = sum(x[1] for x in dv if cutoff and x[0] > cutoff)
        n_ttm = sum(1 for x in dv if cutoff and x[0] > cutoff)
        freq = {12: "月配", 4: "季配", 2: "半年配", 1: "年配"}.get(n_ttm, f"{n_ttm} 次/年" if n_ttm else "近一年無配息")
        if not covered:
            freq, ttm, n_ttm = "配息資料不足", None, 0
        info = prof_etf.get(code, {})
        out.append({"code": code, "name": (m or {}).get("name") or info.get("name") or (dv[-1] and code),
                    "close": (m or {}).get("close"), "date": (m or {}).get("date"), "mkt": (m or {}).get("mkt"),
                    "type": info.get("type"), "index": info.get("index"), "divs": dv,
                    "ttm_cash": r2(ttm, 4) if ttm is not None else None, "ttm_yield": r2(ttm / m["close"] * 100) if m and m["close"] and ttm else None,
                    "freq": freq, "last_ex": last_d, "months": sorted({int(x[0][5:7]) for x in dv if cutoff and x[0] > cutoff})})
    return out


def main(generated):
    snaps = load_snaps()
    if not snaps:
        log("無每日快照，略過個股")
        save(OUT / "screener.json", {"generated": generated, "ok": False, "reason": "尚無個股日資料", "rows": []})
        return
    st = assemble(snaps)
    profiles = load(STORE / "profiles.json", {"stocks": {}, "etf": {}})
    tdcc_hist = load(STORE / "tdcc.json", {})
    tdcc_dates = sorted(tdcc_hist)
    scr = [m for m in (metrics(c, x, profiles["stocks"], tdcc_hist, tdcc_dates) for c, x in st.items()) if m]
    last_date = snaps[-1]["date"]
    scr = [m for m in scr if m["date"] >= (dt.date.fromisoformat(last_date) - dt.timedelta(days=14)).isoformat()]
    save(OUT / "screener.json", {"generated": generated, "ok": True, "date": last_date, "days": len(snaps),
                                 "first_date": snaps[0]["date"], "tdcc_date": tdcc_dates[-1] if tdcc_dates else None,
                                 "tdcc_weeks": len(tdcc_dates), "rows": scr})
    sectors, official = build_sectors(st, scr, snaps)
    save(OUT / "sectors.json", {"generated": generated, "date": last_date, "groups": sectors, "official": official})
    save(OUT / "rank.json", {"generated": generated, "date": last_date, **build_rank(scr)})
    dj = load(STORE / "dividends.json", {"done_months": []})
    dm = sorted(dj.get("done_months") or [])
    # 只回報從最新月份往回「連續」完整的區間
    for i in range(len(dm) - 1, 0, -1):
        y, m = map(int, dm[i].split("-"))
        prev = f"{y - 1}-12" if m == 1 else f"{y}-{m - 1:02d}"
        if dm[i - 1] != prev:
            dm = dm[i:]
            break
    save(OUT / "etf.json", {"generated": generated, "date": last_date, "div_from": dm[0] if dm else None,
                            "div_to": dm[-1] if dm else None, "rows": build_etf(st, scr, profiles["etf"])})

    sd = OUT / "stocks"
    if sd.exists():
        shutil.rmtree(sd)
    sd.mkdir(parents=True)
    # 個股檔依代號前兩碼分組（約 90 個檔），避免產生上千個小檔
    buckets: dict[str, dict] = {}
    for code, x in st.items():
        td = [[d, (tdcc_hist[d].get(code) or [None])[0], (tdcc_hist[d].get(code) or [None, None])[1],
               (tdcc_hist[d].get(code) or [None, None, None, None])[3]] for d in tdcc_dates if code in tdcc_hist[d]]
        buckets.setdefault(code[:2], {})[code] = {
            "code": code, "name": x["name"], "mkt": x["mkt"], "ind": profiles["stocks"].get(code, {}).get("ind"),
            "rows": x["rows"], "inst": x["inst"], "tdcc": td}
    for k, v in buckets.items():
        save(sd / f"{k}.json", v)
    log("stocks", len(st), "screener", len(scr))
