"""大盤、台指期、法人、籌碼、全球市場抓取。"""
from __future__ import annotations

import datetime as dt
import json
import urllib.request

from lib import (STORE, UA, guarded, heartbeat, http_big5_csv, http_json, load, log, now,
                 num, roc_to_iso, save, slash_to_iso)

TWSE = "臺灣證券交易所"
TAIFEX = "臺灣期貨交易所"


def month_starts(start: dt.date, end: dt.date) -> list[dt.date]:
    out, d = [], start.replace(day=1)
    while d <= end:
        out.append(d)
        d = (d.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
    return out


def month_end(d: dt.date) -> dt.date:
    return (d.replace(day=28) + dt.timedelta(days=4)).replace(day=1) - dt.timedelta(days=1)


def _months_to_fetch(have: dict, years: int) -> list[dt.date]:
    """已有資料的月份跳過，最近兩個月一律重抓。"""
    today = now().date()
    months = month_starts(today.replace(year=today.year - years), today)
    have_m = {k[:7] for k in have}
    recent = {m.strftime("%Y-%m") for m in months[-2:]}
    return [m for m in months if m.strftime("%Y-%m") not in have_m or m.strftime("%Y-%m") in recent]


# ---------------- 加權指數 ----------------

@guarded("taiex_daily", "加權指數日線 (開高低收)", TWSE,
         "https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST", "每日收盤後")
def taiex_daily(years: int = 10):
    path = STORE / "taiex_daily.json"
    data = load(path, {})
    for m in _months_to_fetch(data, years):
        j = http_json(f"https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST?date={m:%Y%m}01&response=json")
        if j.get("stat") != "OK":
            continue
        for r in j.get("data", []):
            d = roc_to_iso(r[0])
            row = data.get(d, [None] * 5)
            row[:4] = [num(r[1]), num(r[2]), num(r[3]), num(r[4])]
            data[d] = row
        save(path, data)
    return max(data) if data else None


@guarded("taiex_amount", "集中市場成交金額", TWSE,
         "https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK", "每日收盤後")
def taiex_amount(years: int = 10):
    path = STORE / "taiex_daily.json"
    data = load(path, {})
    have = {k: v for k, v in data.items() if v[4] is not None}
    for m in _months_to_fetch(have, years):
        j = http_json(f"https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date={m:%Y%m}01&response=json")
        if j.get("stat") != "OK":
            continue
        for r in j.get("data", []):
            d = roc_to_iso(r[0])
            row = data.get(d, [None] * 5)
            row[4] = round(num(r[2]) / 1e8, 2)  # 億元
            data[d] = row
        save(path, data)
    return max(k for k, v in data.items() if v[4] is not None)


@guarded("taiex_5m", "加權指數 5 分鐘線（近 60 日）", "Yahoo Finance (^TWII)",
         "https://query1.finance.yahoo.com/v8/finance/chart/%5ETWII", "盤中每 10 分鐘",
         "非官方來源；官方盤中逐 5 秒資料僅供當日查詢")
def taiex_5m():
    j = http_json("https://query1.finance.yahoo.com/v8/finance/chart/%5ETWII?range=60d&interval=5m")
    res = j["chart"]["result"][0]
    q = res["indicators"]["quote"][0]
    bars = []
    for i, ts in enumerate(res.get("timestamp") or []):
        o, h, l, c = q["open"][i], q["high"][i], q["low"][i], q["close"][i]
        if None in (o, h, l, c):
            continue
        bars.append([ts, round(o, 2), round(h, 2), round(l, 2), round(c, 2)])
    if not bars:
        raise RuntimeError("Yahoo 回傳無資料")
    meta = res["meta"]
    save(STORE / "taiex_5m.json", {"bars": bars, "last": meta.get("regularMarketPrice"),
                                   "prev_close": meta.get("previousClose"),
                                   "time": meta.get("regularMarketTime")})
    return dt.datetime.fromtimestamp(bars[-1][0], dt.timezone(dt.timedelta(hours=8))).isoformat()


# ---------------- 台指期 ----------------

def _near_month_rows(rows: list[list[str]]):
    """futDataDown CSV -> {date: {session: row}}，取最近月份（排除週契約與價差）。"""
    out: dict[str, dict[str, list]] = {}
    for r in rows[1:]:
        if len(r) < 18:
            continue
        cm = r[2]
        if "/" in cm or not cm.isdigit() or len(cm) != 6:
            continue
        d = slash_to_iso(r[0])
        sess = "day" if r[17] == "一般" else "night"
        cur = out.setdefault(d, {}).get(sess)
        if cur is None or cm < cur[0]:
            out[d][sess] = [cm, num(r[3]), num(r[4]), num(r[5]), num(r[6]), num(r[9]),
                            num(r[10]), num(r[11])]
    return out


def _total_oi(rows):
    tot: dict[str, int] = {}
    for r in rows[1:]:
        if len(r) < 18 or "/" in r[2] or r[17] != "一般":
            continue
        oi = num(r[11])
        if isinstance(oi, (int, float)):
            d = slash_to_iso(r[0])
            tot[d] = tot.get(d, 0) + oi
    return tot


@guarded("tx_daily", "台指期 (TX) 近月日盤/夜盤日線", TAIFEX,
         "https://www.taifex.com.tw/cht/3/futDataDown", "每日 15:00 後與夜盤收盤後",
         "夜盤資料歸屬於次一交易日（期交所規定），即日期 D 的夜盤為 D-1 15:00 至 D 05:00")
def tx_daily(years: int = 6):
    path = STORE / "tx_daily.json"
    data = load(path, {})
    mtx = load(STORE / "mtx_oi.json", {})
    for m in _months_to_fetch(data, years):
        end = min(month_end(m), now().date())
        for code in ("TX", "MTX"):
            if code == "MTX" and m < now().date().replace(day=1) - dt.timedelta(days=1100):
                continue
            rows = http_big5_csv("https://www.taifex.com.tw/cht/3/futDataDown", {
                "down_type": "1", "commodity_id": code, "commodity_id2": "",
                "queryStartDate": m.strftime("%Y/%m/%d"), "queryEndDate": end.strftime("%Y/%m/%d")})
            if code == "TX":
                for d, sess in _near_month_rows(rows).items():
                    data.setdefault(d, {}).update(sess)
            else:
                mtx.update(_total_oi(rows))
        save(path, data)
        save(STORE / "mtx_oi.json", mtx)
    return max(data) if data else None


def _session_of(hhmmss: str) -> str:
    t = int(hhmmss)
    return "day" if 84500 <= t <= 134500 else "night"


@guarded("tx_1m", "台指期 (TX) 近月 1 分鐘線（由逐筆成交彙整）", TAIFEX,
         "https://openapi.taifex.com.tw/v1/TimeAndSalesData", "每日盤後（期交所次日公布前一交易日逐筆）",
         "期交所 OpenAPI 逐筆資料僅提供最近一個交易日，系統逐日累積保存近 30 個交易時段")
def tx_1m():
    """串流解析 300MB+ 的逐筆資料，只保留 TX 近月。"""
    req = urllib.request.Request("https://openapi.taifex.com.tw/v1/TimeAndSalesData",
                                 headers={"User-Agent": UA})
    bars: dict[tuple, list] = {}
    months: set[str] = set()
    tz = dt.timezone(dt.timedelta(hours=8))
    pending: list[tuple] = []
    with urllib.request.urlopen(req, timeout=600) as r:
        got = 0
        for raw in r:
            got += len(raw)
            if got % (8 << 20) < len(raw):
                heartbeat(f"，逐筆檔已讀 {got >> 20} MB")
            if b'"ProductCode":"TX"' not in raw:
                continue
            line = raw.decode("utf-8").strip().rstrip(",").lstrip("[").rstrip("]")
            if not line.startswith("{"):
                continue
            x = json.loads(line)
            cm = x["ContractMonth(Week)"].strip()
            if not (cm.isdigit() and len(cm) == 6):
                continue
            months.add(cm)
            pending.append((x["Date"], x["TimeOfTrades"].zfill(6), cm, num(x["TradePrice"]),
                            num(x["Volume(Buy+Sell)"]) or 0))
    if not pending:
        prev = load(STORE / "tx_1m.json", {}).get("contract") or {}
        if prev:  # 假日或尚未公布：檔案內沒有新成交，沿用既有資料
            d = max(prev)
            return f"{d[:4]}-{d[4:6]}-{d[6:]}"
        raise RuntimeError("逐筆資料中找不到 TX")
    near = min(months)
    for d, t, cm, p, v in pending:
        if cm != near or p is None:
            continue
        ts = int(dt.datetime(int(d[:4]), int(d[4:6]), int(d[6:]), int(t[:2]), int(t[2:4]),
                             tzinfo=tz).timestamp())
        sess = _session_of(t)
        b = bars.get((ts, sess))
        if b is None:
            bars[(ts, sess)] = [ts, p, p, p, p, v // 2]  # 成交量為買+賣，除以 2 為口數
        else:
            b[2] = max(b[2], p); b[3] = min(b[3], p); b[4] = p; b[5] += v // 2
    path = STORE / "tx_1m.json"
    store = load(path, {"day": [], "night": [], "contract": {}})
    for (ts, sess), b in sorted(bars.items()):
        store[sess].append(b)
    for sess in ("day", "night"):
        uniq = {b[0]: b for b in store[sess]}
        rows = [uniq[k] for k in sorted(uniq)]
        # 保留最近 30 個時段（以 6 小時以上間隔切段）
        cut, segs = 0, 0
        for i in range(len(rows) - 1, 0, -1):
            if rows[i][0] - rows[i - 1][0] > 6 * 3600:
                segs += 1
                if segs >= 30:
                    cut = i
                    break
        store[sess] = rows[cut:]
    store["contract"][max(d for d, *_ in pending)] = near
    save(path, store)
    last = max(b[0] for b in bars.values())
    return dt.datetime.fromtimestamp(last, tz).isoformat()


# ---------------- 期貨法人 ----------------

def _inst_key(name: str) -> str:
    return {"自營商": "dealer", "投信": "trust", "外資及陸資": "foreign", "外資": "foreign"}.get(name, name)


@guarded("inst_fut", "期貨三大法人（台指期/小台/微台）", TAIFEX,
         "https://www.taifex.com.tw/cht/3/futContractsDateDown", "每日 15:00 後")
def inst_fut(years: int = 3):
    path = STORE / "inst_fut.json"
    data = load(path, {})
    today = now().date()
    want = today.replace(year=today.year - years) + dt.timedelta(days=2)
    start = (today - dt.timedelta(days=30)) if data and min(data) <= (want + dt.timedelta(days=10)).isoformat() else want
    for code in ("TXF", "MXF", "TMF"):
        s = start
        while s <= today:
            e = min(s + dt.timedelta(days=360), today)
            try:
                rows = http_big5_csv("https://www.taifex.com.tw/cht/3/futContractsDateDown", {
                    "queryStartDate": s.strftime("%Y/%m/%d"), "queryEndDate": e.strftime("%Y/%m/%d"),
                    "commodityId": code})
            except RuntimeError as ex:
                if code == "TMF":  # 微台上市較晚
                    log("TMF", ex)
                    break
                raise
            for r in rows[1:]:
                if len(r) < 15:
                    continue
                d = slash_to_iso(r[0])
                data.setdefault(d, {}).setdefault(code, {})[_inst_key(r[2])] = {
                    "trade_net": num(r[7]), "oi_long": num(r[9]), "oi_short": num(r[11]),
                    "oi_net": num(r[13]), "oi_net_amt": num(r[14])}
            s = e + dt.timedelta(days=1)
    save(path, data)
    return max(data)


@guarded("inst_opt", "臺指選擇權三大法人買賣權分計", TAIFEX,
         "https://www.taifex.com.tw/cht/3/callsAndPutsDateDown", "每日 15:00 後")
def inst_opt(years: int = 3):
    path = STORE / "inst_opt.json"
    data = load(path, {})
    today = now().date()
    want = today.replace(year=today.year - years) + dt.timedelta(days=2)
    start = (today - dt.timedelta(days=30)) if data and min(data) <= (want + dt.timedelta(days=10)).isoformat() else want
    s = start
    while s <= today:
        e = min(s + dt.timedelta(days=360), today)
        rows = http_big5_csv("https://www.taifex.com.tw/cht/3/callsAndPutsDateDown", {
            "queryStartDate": s.strftime("%Y/%m/%d"), "queryEndDate": e.strftime("%Y/%m/%d"),
            "commodityId": "TXO"})
        for r in rows[1:]:
            if len(r) < 16:
                continue
            d = slash_to_iso(r[0])
            data.setdefault(d, {}).setdefault(r[2].upper(), {})[_inst_key(r[3])] = {
                "oi_long": num(r[10]), "oi_short": num(r[12]), "oi_net": num(r[14]),
                "oi_net_amt": num(r[15])}
        s = e + dt.timedelta(days=1)
    save(path, data)
    return max(data)


@guarded("pcr", "臺指選擇權 Put/Call 比", TAIFEX,
         "https://www.taifex.com.tw/cht/3/pcRatioDown", "每日 15:00 後")
def pcr(years: int = 3):
    path = STORE / "pcr.json"
    data = load(path, {})
    for m in _months_to_fetch(data, years):
        end = min(month_end(m), now().date())
        rows = http_big5_csv("https://www.taifex.com.tw/cht/3/pcRatioDown", {
            "queryStartDate": m.strftime("%Y/%m/%d"), "queryEndDate": end.strftime("%Y/%m/%d")})
        for r in rows[1:]:
            if len(r) >= 7:
                data[slash_to_iso(r[0])] = {"put_vol": num(r[1]), "call_vol": num(r[2]),
                                            "vol_ratio": num(r[3]), "put_oi": num(r[4]),
                                            "call_oi": num(r[5]), "oi_ratio": num(r[6])}
        save(path, data)
    return max(data)


@guarded("large_traders", "大額交易人未沖銷部位（台指期 TX+MTX/4、臺指選擇權）", TAIFEX,
         "https://openapi.taifex.com.tw/v1/OpenInterestOfLargeTradersFutures", "每日 15:00 後",
         "OpenAPI 只提供最新一日，系統逐日累積")
def large_traders():
    path = STORE / "large_traders.json"
    data = load(path, {})
    fut = http_json("https://openapi.taifex.com.tw/v1/OpenInterestOfLargeTradersFutures")
    opt = http_json("https://openapi.taifex.com.tw/v1/OpenInterestOfLargeTradersOptions")
    last = None
    for x in fut:
        if x["Contract"] != "TX" or x["SettlementMonth"] not in ("999912",):
            continue
        d = f"{x['Date'][:4]}-{x['Date'][4:6]}-{x['Date'][6:]}"
        kind = "all" if x["TypeOfTraders"] == "0" else "inst"
        data.setdefault(d, {})["tx_" + kind] = {k: num(x[k]) for k in
                                                ("Top5Buy", "Top5Sell", "Top10Buy", "Top10Sell", "OIOfMarket")}
        last = d
    for x in opt:
        if x["Contract"] != "TXO" or x["SettlementMonth"] != "999912":
            continue
        d = f"{x['Date'][:4]}-{x['Date'][4:6]}-{x['Date'][6:]}"
        cp = "call" if x["CallPut"] == "買權" else "put"
        kind = "all" if x["TypeOfTraders"] == "0" else "inst"
        data.setdefault(d, {})[f"txo_{cp}_{kind}"] = {k: num(x[k]) for k in
                                                     ("Top5Buy", "Top5Sell", "Top10Buy", "Top10Sell", "OIOfMarket")}
    save(path, data)
    return last


@guarded("margins", "期貨/選擇權保證金（股價指數類）", TAIFEX,
         "https://openapi.taifex.com.tw/v1/IndexFuturesAndOptionsMargining", "每日")
def margins():
    j = http_json("https://openapi.taifex.com.tw/v1/IndexFuturesAndOptionsMargining")
    out = {x["Contract"]: {"clearing": num(x["ClearingMargin"]), "maintenance": num(x["MaintenanceMargin"]),
                           "initial": num(x["InitialMargin"]), "date": x["Date"]} for x in j}
    if "臺股期貨" not in out:
        raise RuntimeError("找不到臺股期貨保證金")
    save(STORE / "margins.json", out)
    d = out["臺股期貨"]["date"]
    return f"{d[:4]}-{d[4:6]}-{d[6:]}"


# ---------------- 全球市場（隔夜消息面） ----------------

GLOBAL = [("^GSPC", "S&P 500"), ("^IXIC", "那斯達克"), ("^SOX", "費城半導體"),
          ("TSM", "台積電 ADR"), ("^N225", "日經 225"), ("^KS11", "韓國綜合"),
          ("TWD=X", "美元/台幣"), ("^TNX", "美 10 年債殖利率"), ("^VIX", "VIX")]


@guarded("global", "國際市場收盤（美股、亞股、匯率）", "Yahoo Finance",
         "https://query1.finance.yahoo.com/v8/finance/chart/", "每 30 分鐘", "非官方來源")
def global_markets():
    out = []
    for sym, name in GLOBAL:
        try:
            j = http_json(f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?range=1mo&interval=1d")
            res = j["chart"]["result"][0]
            closes = [c for c in res["indicators"]["quote"][0]["close"] if c is not None]
            ts = res["timestamp"]
            m = res["meta"]
            last = m.get("regularMarketPrice")
            prev = closes[-2] if len(closes) >= 2 else None
            if m.get("regularMarketTime") and ts and m["regularMarketTime"] - ts[-1] > 20 * 3600:
                prev = closes[-1]
            out.append({"symbol": sym, "name": name, "last": last, "prev": prev,
                        "chg_pct": round((last / prev - 1) * 100, 2) if last and prev else None,
                        "time": m.get("regularMarketTime"), "spark": [round(c, 2) for c in closes[-20:]]})
        except Exception as e:  # noqa: BLE001
            out.append({"symbol": sym, "name": name, "error": str(e)[:100]})
    if all("error" in x for x in out):
        raise RuntimeError("全部國際行情抓取失敗")
    save(STORE / "global.json", out)
    return now().isoformat(timespec="minutes")


# ---------------- 新聞 ----------------

@guarded("news", "台股新聞（鉅亨網）", "鉅亨網 cnyes",
         "https://news.cnyes.com/api/v3/news/category/tw_stock", "每 10 分鐘",
         "僅列標題與連結，內容版權屬原媒體")
def news():
    out = []
    for cat in ("headline", "tw_stock", "tw_quo", "wd_stock"):
        try:
            j = http_json(f"https://news.cnyes.com/api/v3/news/category/{cat}?limit=30")
        except Exception as e:  # noqa: BLE001
            log("news", cat, e)
            continue
        for x in j["items"]["data"]:
            out.append({"id": x["newsId"], "t": x["publishAt"], "title": x["title"], "cat": cat,
                        "tags": (x.get("keyword") or [])[:5],
                        "stocks": [{"code": s["code"], "name": s["name"]} for s in (x.get("market") or [])
                                   if s.get("code")][:6],
                        "url": f"https://news.cnyes.com/news/id/{x['newsId']}"})
    if not out:
        raise RuntimeError("鉅亨網無回應")
    uniq = {x["id"]: x for x in out}
    items = sorted(uniq.values(), key=lambda x: -x["t"])[:120]
    save(STORE / "news.json", items)
    return dt.datetime.fromtimestamp(items[0]["t"], dt.timezone(dt.timedelta(hours=8))).isoformat()
