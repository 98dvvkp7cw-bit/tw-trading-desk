"""個股日行情（上市+上櫃）、個股法人、融資融券、集保股權分散、公司基本資料、除權息。"""
from __future__ import annotations

import csv
import datetime as dt
import io

from lib import (STORE, guarded, http, http_json, iso, load, log, now, num, roc_to_iso,
                 save, weekdays_back, ymd)

TWSE = "臺灣證券交易所"
TPEX = "證券櫃檯買賣中心"

DAILY = STORE / "daily"          # daily/YYYY-MM-DD.json 每日全市場快照
NONTRADING = STORE / "nontrading.json"


def keep_code(code: str) -> bool:
    """保留普通股 (4 碼數字) 與 ETF (00 開頭)；排除權證、牛熊證、特別股等。"""
    return (len(code) == 4 and code.isdigit() and code[0] != "0") or code.startswith("00")


def _twse_day(d: dt.date, with_inst: bool):
    j = http_json(f"https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date={ymd(d)}&type=ALLBUT0999&response=json")
    if j.get("stat") != "OK":
        return None
    out = {"quotes": {}, "indices": {}, "market": {}}
    for t in j.get("tables", []):
        title = t.get("title") or ""
        f = t.get("fields") or []
        if "每日收盤行情" in title:
            for r in t["data"]:
                code = r[0].strip()
                if not keep_code(code):
                    continue
                c = num(r[8])
                vol = num(r[2], 0)
                out["quotes"][code] = [r[1].strip(), num(r[5]), num(r[6]), num(r[7]), c,
                                       round(vol / 1000), round(num(r[4], 0) / 1e6, 1)]
        elif "價格指數(臺灣證券交易所)" in title:
            for r in t["data"]:
                out["indices"][r[0].strip()] = num(r[1])
        elif "大盤統計資訊" in title:
            for r in t["data"]:
                out["market"][r[0].strip()] = [num(x) for x in r[1:4]]
        elif title.startswith("漲跌證券數合計") or (f and f[0] == "類型" and "整體市場" in f):
            out["breadth"] = t["data"]
    if not out["quotes"]:
        return None
    if with_inst:
        try:
            j = http_json(f"https://www.twse.com.tw/rwd/zh/fund/T86?date={ymd(d)}&selectType=ALLBUT0999&response=json")
            if j.get("stat") == "OK":
                inst = {}
                for r in j["data"]:
                    code = r[0].strip()
                    if keep_code(code):
                        inst[code] = [round((num(r[4], 0) + num(r[7], 0)) / 1000),
                                      round(num(r[10], 0) / 1000), round(num(r[11], 0) / 1000)]
                out["inst"] = inst
        except RuntimeError as e:
            log("T86", d, e)
    if not with_inst:
        return out
    try:
        j = http_json(f"https://www.twse.com.tw/rwd/zh/fund/BFI82U?type=day&dayDate={ymd(d)}&response=json")
        if j.get("stat") == "OK":
            out["bfi"] = {r[0]: num(r[3]) for r in j["data"]}
    except RuntimeError as e:
        log("BFI82U", d, e)
    if with_inst:
        try:
            j = http_json(f"https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date={ymd(d)}&selectType=MS&response=json")
            if j.get("stat") == "OK":
                t = j["tables"][0]["data"]
                out["margin"] = {r[0]: [num(r[4]), num(r[5])] for r in t}
        except (RuntimeError, IndexError, KeyError) as e:
            log("MI_MARGN", d, e)
    return out


def _tpex_day(d: dt.date, with_inst: bool):
    ds = d.strftime("%Y%%2F%m%%2F%d")
    j = http_json(f"https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date={ds}&id=&response=json")
    tables = j.get("tables") or []
    if not tables or not tables[0].get("data"):
        return None
    out = {"quotes": {}}
    for r in tables[0]["data"]:
        code = r[0].strip()
        if not keep_code(code):
            continue
        out["quotes"][code] = [r[1].strip(), num(r[4]), num(r[5]), num(r[6]), num(r[2]),
                               round(num(r[8], 0) / 1000), round(num(r[9], 0) / 1e6, 1)]
    if with_inst:
        try:
            j = http_json(f"https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date={ds}&id=&response=json")
            t = (j.get("tables") or [{}])[0].get("data") or []
            out["inst"] = {r[0].strip(): [round(num(r[10], 0) / 1000), round(num(r[13], 0) / 1000),
                                          round(num(r[22], 0) / 1000)] for r in t if keep_code(r[0].strip())}
        except (RuntimeError, IndexError) as e:
            log("TPEx insti", d, e)
    return out


@guarded("stocks_daily", "上市/上櫃個股日行情、類股指數、三大法人買賣超、融資融券",
         f"{TWSE}、{TPEX}",
         "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX ; https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes",
         "每日 15:00 後（法人 16:30 後、融資融券 21:00 後）",
         "系統逐日保存快照；個股法人與融資只回補最近 60 個交易日")
def stocks_daily(days: int = 260, inst_days: int = 60, force_recent: int = 1):
    nontrading = set(load(NONTRADING, []))
    dates = weekdays_back(days)
    today = now().date()
    inst_cut = dates[-inst_days] if len(dates) >= inst_days else dates[0]
    last_ok = None
    for i, d in enumerate(dates):
        key = iso(d)
        path = DAILY / f"{key}.json"
        existing = load(path)
        recent = i >= len(dates) - force_recent
        with_inst = d >= inst_cut
        # 法人/融資缺漏：回補期間全部補一次（existing 無 inst），之後只對最近 5 天重試，避免每次重抓
        missing = with_inst and ("inst" not in existing.get("twse", {}) if existing else True)
        late = with_inst and existing and i >= len(dates) - 5 and "margin" not in existing.get("twse", {})
        need = existing is None or recent or missing or late
        if key in nontrading and not recent:
            continue
        if not need:
            last_ok = key
            continue
        if d == today and now().hour < 14:
            continue  # 當日收盤資料尚未公布
        tw = _twse_day(d, with_inst)
        if tw is None:
            if d < today - dt.timedelta(days=3):
                nontrading.add(key)
                save(NONTRADING, sorted(nontrading))
            continue
        try:
            tp = _tpex_day(d, with_inst)
        except RuntimeError as e:
            log("TPEx", d, e)
            tp = (existing or {}).get("tpex")
        snap = {"date": key, "twse": tw, "tpex": tp or {}, "fetched": now().isoformat(timespec="seconds")}
        save(path, snap)
        last_ok = key
        log("day", key, len(tw["quotes"]), len((tp or {}).get("quotes", {})), "inst" in tw)
    # 清除過舊快照（保留 days+30 個平日）
    keep = {iso(x) for x in weekdays_back(days + 30)}
    for p in DAILY.glob("*.json"):
        if p.stem not in keep:
            p.unlink()
    return last_ok


@guarded("tdcc", "集保戶股權分散表（大戶持股）", "臺灣集中保管結算所",
         "https://opendata.tdcc.com.tw/getOD.ashx?id=1-5", "每週五晚間（資料日為週五）",
         "公開資料只提供最新一週，系統逐週累積")
def tdcc():
    txt = http("https://opendata.tdcc.com.tw/getOD.ashx?id=1-5", timeout=120)
    rd = csv.reader(io.StringIO(txt.lstrip("﻿")))
    next(rd)
    snap: dict[str, dict] = {}
    date = None
    for r in rd:
        if len(r) < 6:
            continue
        date, code, lvl = r[0], r[1].strip(), int(r[2])
        if not keep_code(code):
            continue
        s = snap.setdefault(code, {"p400": 0.0, "p1000": 0.0, "n400": 0, "holders": 0})
        pct, people = float(r[5] or 0), int(r[3] or 0)
        if 12 <= lvl <= 15:
            s["p400"] += pct
            s["n400"] += people
        if lvl == 15:
            s["p1000"] = pct
        if lvl == 17:
            s["holders"] = people
    if not date:
        raise RuntimeError("集保資料為空")
    key = f"{date[:4]}-{date[4:6]}-{date[6:]}"
    compact = {c: [round(v["p400"], 2), round(v["p1000"], 2), v["n400"], v["holders"]] for c, v in snap.items()}
    hist = load(STORE / "tdcc.json", {})
    hist[key] = compact
    # 保留 60 週
    for k in sorted(hist)[:-60]:
        del hist[k]
    save(STORE / "tdcc.json", hist)
    return key


INDUSTRY = {"01": "水泥", "02": "食品", "03": "塑膠", "04": "紡織纖維", "05": "電機機械", "06": "電器電纜",
            "08": "玻璃陶瓷", "09": "造紙", "10": "鋼鐵", "11": "橡膠", "12": "汽車", "14": "建材營造",
            "15": "航運", "16": "觀光餐旅", "17": "金融保險", "18": "貿易百貨", "19": "綜合", "20": "其他",
            "21": "化學", "22": "生技醫療", "23": "油電燃氣", "24": "半導體", "25": "電腦及週邊",
            "26": "光電", "27": "通信網路", "28": "電子零組件", "29": "電子通路", "30": "資訊服務",
            "31": "其他電子", "32": "文化創意", "33": "農業科技", "34": "電子商務", "35": "綠能環保",
            "36": "數位雲端", "37": "運動休閒", "38": "居家生活", "80": "管理股票", "91": "存託憑證"}


@guarded("profiles", "上市/上櫃公司基本資料（產業別、股本）與 ETF 基本資料", f"{TWSE}、{TPEX}",
         "https://openapi.twse.com.tw/v1/opendata/t187ap03_L ; https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O",
         "每日")
def profiles():
    out = {}
    for x in http_json("https://openapi.twse.com.tw/v1/opendata/t187ap03_L"):
        out[x["公司代號"].strip()] = {"name": x["公司簡稱"].strip(), "mkt": "上市",
                                   "ind": INDUSTRY.get(x["產業別"].strip(), x["產業別"].strip()),
                                   "shares": num(x.get("已發行普通股數或TDR原股發行股數"))}
    for x in http_json("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O"):
        code = x["SecuritiesCompanyCode"].strip()
        out[code] = {"name": x["CompanyAbbreviation"].strip(), "mkt": "上櫃",
                     "ind": INDUSTRY.get(x["SecuritiesIndustryCode"].strip(), x["SecuritiesIndustryCode"].strip()),
                     "shares": num(x.get("IssueShares"))}
    etf = {}
    for x in http_json("https://openapi.twse.com.tw/v1/opendata/t187ap47_L"):
        etf[x["基金代號"].strip()] = {"name": x["基金簡稱"].strip(), "type": x["基金類型"],
                                    "index": x.get("標的指數/追蹤指數名稱"), "listed": x.get("上市日期"),
                                    "foreign": x.get("是否包含國外成分股")}
    save(STORE / "profiles.json", {"stocks": out, "etf": etf})
    return now().date().isoformat()


@guarded("dividends", "除權息計算結果（上市+上櫃，含 ETF 配息）", f"{TWSE}、{TPEX}",
         "https://www.twse.com.tw/rwd/zh/exRight/TWT49U ; https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ",
         "每日", "以除息日計；實際入帳日通常於除息後約 3–5 週，各基金公告為準")
def dividends(years: int = 2):
    path = STORE / "dividends.json"
    data = load(path, {"done_months": [], "rows": {}})
    today = now().date()
    from fetch_market import month_end, month_starts
    months = month_starts(today.replace(year=today.year - years), today)
    for m in months:
        mk = m.strftime("%Y-%m")
        if mk in data["done_months"] and m < (today.replace(day=1) - dt.timedelta(days=40)):
            continue
        e = min(month_end(m), today)
        j = http_json(f"https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate={ymd(m)}&endDate={ymd(e)}&response=json")
        for r in j.get("data", []) if j.get("stat") == "OK" else []:
            # 權值+息值；權/息；若為「息」則現金股利 = 權值+息值
            code = r[1].strip()
            if r[6].strip() not in ("息", "權息"):
                continue
            cash = num(r[5])
            if r[6].strip() == "權息":
                cash = None  # 權息合併時無法單獨拆出現金部分，保留空值
            key = f"{code}|{roc_to_iso(r[0])}"
            data["rows"][key] = [code, roc_to_iso(r[0]), cash, num(r[3]), r[2].strip()]
        ds, de = m.strftime("%Y%%2F%m%%2F%d"), e.strftime("%Y%%2F%m%%2F%d")
        j = http_json(f"https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate={ds}&endDate={de}&response=json")
        for t in j.get("tables", []):
            for r in t.get("data", []):
                code = r[1].strip()
                cash = num(r[13]) if len(r) > 13 else None
                if cash is None:
                    cash = num(r[6])
                if not cash:
                    continue
                key = f"{code}|{roc_to_iso(r[0])}"
                data["rows"][key] = [code, roc_to_iso(r[0]), cash, num(r[3]), r[2].strip()]
        if mk not in data["done_months"]:
            data["done_months"].append(mk)
        save(path, data)
    return max(v[1] for v in data["rows"].values())


@guarded("exdiv_upcoming", "除權除息預告表（上市+上櫃）", f"{TWSE}、{TPEX}",
         "https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL ; https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost",
         "每日")
def exdiv_upcoming():
    out = []
    for x in http_json("https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL"):
        out.append({"code": x["Code"].strip(), "name": x["Name"].strip(), "date": roc_to_iso(x["Date"]),
                    "kind": x["Exdividend"], "cash": num(x.get("CashDividend")), "mkt": "上市"})
    try:
        for x in http_json("https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost"):
            date = x.get("ExRrightsExDividendDate")
            out.append({"code": x["SecuritiesCompanyCode"].strip(), "name": x["CompanyName"].strip(),
                        "date": roc_to_iso(date) if date else None,
                        "kind": x.get("ExRrightsExDividend") or "", "cash": num(x.get("CashDividend")),
                        "mkt": "上櫃"})
    except Exception as e:  # noqa: BLE001
        log("tpex prepost", e)
    save(STORE / "exdiv_upcoming.json", out)
    return now().date().isoformat()


@guarded("holidays", "證券市場開休市日期", TWSE,
         "https://openapi.twse.com.tw/v1/holidaySchedule/holidaySchedule", "每週")
def holidays():
    j = http_json("https://openapi.twse.com.tw/v1/holidaySchedule/holidaySchedule")
    out = [{"date": roc_to_iso(x["Date"]), "name": x["Name"], "desc": x["Description"].replace("<br>", " ")}
           for x in j]
    save(STORE / "holidays.json", out)
    return now().date().isoformat()
