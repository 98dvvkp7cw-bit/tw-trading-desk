"""臺指選擇權 (TXO) 每日行情：各履約價未平倉、結算價；計算選擇權牆、預期波動。"""
from __future__ import annotations

import datetime as dt
import math

from lib import STORE, guarded, http_big5_csv, load, log, now, num, save, slash_to_iso

CHAIN_DIR = STORE / "txo"


def _parse(rows):
    """-> {date: {exp_code: {"exp": iso, "k": {strike: [cC,cS,cOI,cV,pC,pS,pOI,pV]}, "night": {...}}}}"""
    out: dict = {}
    for r in rows[1:]:
        if len(r) < 21 or r[1] != "TXO":
            continue
        d = slash_to_iso(r[0])
        code = r[2].strip()
        exp = r[20].strip()
        k = int(float(r[3]))
        is_call = r[4] == "買權"
        night = r[17] != "一般"
        e = out.setdefault(d, {}).setdefault(code, {"exp": None, "k": {}, "n": {}})
        if exp and len(exp) == 8:
            e["exp"] = f"{exp[:4]}-{exp[4:6]}-{exp[6:]}"
        if night:
            close = num(r[8])
            if close is not None:
                n = e["n"].setdefault(k, [None, None])
                n[0 if is_call else 1] = close
            continue
        row = e["k"].setdefault(k, [None] * 8)
        off = 0 if is_call else 4
        row[off:off + 4] = [num(r[8]), num(r[10]), num(r[11], 0), num(r[9], 0)]
    # 清除完全無量無倉的履約價
    for d in out.values():
        for e in d.values():
            e["k"] = {k: v for k, v in e["k"].items() if (v[2] or 0) + (v[6] or 0) + (v[3] or 0) + (v[7] or 0) > 0}
    return out


def _norm_cdf(x):
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def black76(F, K, T, sigma, call=True):
    if T <= 0 or sigma <= 0:
        return max(0.0, (F - K) if call else (K - F))
    d1 = (math.log(F / K) + 0.5 * sigma * sigma * T) / (sigma * math.sqrt(T))
    d2 = d1 - sigma * math.sqrt(T)
    if call:
        return F * _norm_cdf(d1) - K * _norm_cdf(d2)
    return K * _norm_cdf(-d2) - F * _norm_cdf(-d1)


def implied_vol(price, F, K, T, call=True):
    if price is None or price <= 0 or T <= 0:
        return None
    lo, hi = 0.001, 3.0
    intrinsic = max(0.0, (F - K) if call else (K - F))
    if price <= intrinsic:
        return None
    for _ in range(80):
        mid = (lo + hi) / 2
        if black76(F, K, T, mid, call) > price:
            hi = mid
        else:
            lo = mid
    return (lo + hi) / 2


def year_frac(date_iso: str, exp_iso: str) -> float:
    """以交易日 13:45 到到期日 13:30 的日曆時間計"""
    a = dt.datetime.fromisoformat(date_iso + "T13:45")
    b = dt.datetime.fromisoformat(exp_iso + "T13:30")
    return max((b - a).total_seconds(), 0) / (365 * 86400)


def summarize(date: str, chains: dict) -> dict:
    """針對最近到期與最近月選，計算牆、PCR、ATM、跨式與隱含波動。"""
    exps = sorted(((e["exp"], code) for code, e in chains.items() if e["exp"] and e["exp"] >= date))
    res = {}
    picks = {}
    if exps:
        picks["near"] = exps[0][1]
        monthly = [c for _, c in exps if c.isdigit()]
        if monthly:
            picks["month"] = monthly[0]
    for label, code in picks.items():
        e = chains[code]
        ks = e["k"]
        if not ks:
            continue
        call_oi = {k: v[2] or 0 for k, v in ks.items()}
        put_oi = {k: v[6] or 0 for k, v in ks.items()}
        # ATM：買賣權結算價差最小的履約價
        both = [(abs(v[1] - v[5]), k) for k, v in ks.items() if v[1] and v[5]]
        atm = min(both)[1] if both else None
        F0 = (atm + ks[atm][1] - ks[atm][5]) if atm else None
        # 牆只看價外且在遠期價 ±15% 內的履約價（價內未平倉多為避險或歷史部位，不代表壓力/支撐）
        c_cand = {k: v for k, v in call_oi.items() if F0 is None or F0 <= k <= F0 * 1.15}
        p_cand = {k: v for k, v in put_oi.items() if F0 is None or F0 * 0.85 <= k <= F0}
        info = {"code": code, "exp": e["exp"],
                "call_wall": max(c_cand, key=c_cand.get) if c_cand else None,
                "put_wall": max(p_cand, key=p_cand.get) if p_cand else None,
                "call_oi": sum(call_oi.values()), "put_oi": sum(put_oi.values()), "atm": atm}
        top_c = sorted(c_cand, key=c_cand.get, reverse=True)[:3]
        top_p = sorted(p_cand, key=p_cand.get, reverse=True)[:3]
        info["call_top"] = [[k, call_oi[k]] for k in top_c]
        info["put_top"] = [[k, put_oi[k]] for k in top_p]
        if atm:
            c, p = ks[atm][1], ks[atm][5]
            F = atm + c - p
            T = year_frac(date, e["exp"])
            iv = None
            if T > 0:
                ivc = implied_vol(c, F, atm, T, True)
                ivp = implied_vol(p, F, atm, T, False)
                ivs = [x for x in (ivc, ivp) if x]
                iv = sum(ivs) / len(ivs) if ivs else None
            info.update({"straddle": round(c + p, 1), "forward": round(F, 1), "T_days": round(T * 365, 2),
                         "iv": round(iv, 4) if iv else None,
                         "sigma_move": round(F * iv * math.sqrt(T), 1) if iv and T > 0 else None})
        res[label] = info
    return res


@guarded("txo", "臺指選擇權每日行情（各履約價結算價、未平倉）", "臺灣期貨交易所",
         "https://www.taifex.com.tw/cht/3/optDataDown", "每日 15:00 後",
         "選擇權牆＝未平倉量最大的履約價；預期波動由價平跨式結算價與 Black-76 隱含波動推算")
def txo(years: int = 2):
    summ_path = STORE / "txo_summary.json"
    summary = load(summ_path, {})
    today = now().date()
    from fetch_market import month_end, month_starts
    start = today.replace(year=today.year - years)
    months = month_starts(start, today)
    have_m = {k[:7] for k in summary}
    months = [m for m in months if m.strftime("%Y-%m") not in have_m or m >= (today.replace(day=1) - dt.timedelta(days=1)).replace(day=1)]
    last = None
    for m in months:
        e = min(month_end(m), today)
        rows = http_big5_csv("https://www.taifex.com.tw/cht/3/optDataDown", {
            "down_type": "1", "commodity_id": "TXO", "commodity_id2": "",
            "queryStartDate": m.strftime("%Y/%m/%d"), "queryEndDate": e.strftime("%Y/%m/%d")})
        parsed = _parse(rows)
        for d, chains in parsed.items():
            summary[d] = summarize(d, chains)
            if d >= (today - dt.timedelta(days=60)).isoformat():
                save(CHAIN_DIR / f"{d}.json", chains)
            last = max(last or d, d)
        save(summ_path, summary)
        log("txo month", m, len(parsed))
    keep = sorted(p.stem for p in CHAIN_DIR.glob("*.json"))[-40:]
    for p in CHAIN_DIR.glob("*.json"):
        if p.stem not in keep:
            p.unlink()
    return max(summary) if summary else last
