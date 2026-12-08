"""共用工具：HTTP、日期、數字解析、資料儲存與來源標註。

原則：抓不到就記錄錯誤，不產生任何替代數字。
"""
from __future__ import annotations

import datetime as dt
import gzip
import io
import http.client as httpclient
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STORE = Path(os.environ.get("TWD_STORE", ROOT / "store"))
OUT = Path(os.environ.get("TWD_OUT", ROOT / "site" / "data"))
TZ = dt.timezone(dt.timedelta(hours=8))

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")

# 各網域最短請求間隔（秒），避免被官方網站封鎖
_MIN_GAP = {"www.twse.com.tw": 5.0, "www.tpex.org.tw": 1.5, "www.taifex.com.tw": 1.2}
_last_hit: dict[str, float] = {}


def now() -> dt.datetime:
    return dt.datetime.now(TZ)


def now_iso() -> str:
    return now().isoformat(timespec="seconds")


_progress = {"step": "", "last_log": 0.0, "n": 0}


def log(*a):
    _progress["last_log"] = time.time()
    print(f"[{now().strftime('%H:%M:%S')}]", *a, flush=True)


def heartbeat(extra: str = ""):
    """長時間沒有輸出時，每 20 秒印一行進度，讓使用者知道程式還在動。"""
    if time.time() - _progress["last_log"] >= 20:
        log(f"  …{_progress['step'] or '抓資料'} 進行中，已下載 {_progress['n']} 次{extra}")


def http(url: str, data: dict | None = None, timeout: int = 60, retries: int = 4,
         encoding: str | None = "utf-8") -> str | bytes:
    host = urllib.parse.urlparse(url).netloc
    gap = _MIN_GAP.get(host, 0.3)
    last_err = None
    heartbeat()
    _progress["n"] += 1
    for attempt in range(retries):
        wait = _last_hit.get(host, 0) + gap - time.time()
        if wait > 0:
            time.sleep(wait)
        body = urllib.parse.urlencode(data).encode() if data is not None else None
        req = urllib.request.Request(url, data=body, headers={
            "User-Agent": UA, "Accept-Encoding": "gzip", "Accept-Language": "zh-TW,zh;q=0.9"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
            _last_hit[host] = time.time()
            if encoding is None:
                return raw
            return raw.decode(encoding, errors="replace")
        except urllib.error.HTTPError as e:
            _last_hit[host] = time.time()
            last_err = e
            if e.code in (307, 403, 429, 503):  # 證交所流量管制：轉址到阻擋頁，需等待
                log(f"{host} 流量管制 {e.code}，等待 {120 * (attempt + 1)} 秒")
                time.sleep(120 * (attempt + 1))
            else:
                time.sleep(3 * (attempt + 1))
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError, httpclient.HTTPException) as e:
            _last_hit[host] = time.time()
            last_err = e
            time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"HTTP 失敗 {url}: {last_err}")


def http_json(url: str, data: dict | None = None, **kw):
    txt = http(url, data, **kw)
    try:
        return json.loads(txt)
    except json.JSONDecodeError:
        snippet = txt[:120].replace("\n", " ")
        raise RuntimeError(f"非 JSON 回應（可能被擋或無資料）：{snippet}")


def http_big5_csv(url: str, data: dict) -> list[list[str]]:
    """期交所 CSV。查詢迄日晚於期交所最新資料日（週末、假日、盤後尚未公布）會被拒絕，
    此時把迄日往前移一天重試，最多 6 天；起日晚於迄日則回傳空表。"""
    for _ in range(7):
        try:
            return _big5_csv_once(url, data)
        except RuntimeError as e:
            end = (data or {}).get("queryEndDate")
            if "DateTime error" not in str(e) or not end:
                raise
            e_d = dt.datetime.strptime(end, "%Y/%m/%d").date() - dt.timedelta(days=1)
            s_d = dt.datetime.strptime(data.get("queryStartDate", end), "%Y/%m/%d").date()
            if e_d < s_d:
                return []
            data = {**data, "queryEndDate": e_d.strftime("%Y/%m/%d")}
    return []


def _big5_csv_once(url: str, data: dict) -> list[list[str]]:
    raw = http(url, data, encoding=None)
    try:
        txt = raw.decode("cp950")
    except UnicodeDecodeError:
        txt = raw.decode("utf-8", errors="replace")
    if "alert(" in txt[:2000] or "<html" in txt[:200].lower():
        import re
        m = re.search(r'alert\("([^"]*)', txt)
        raise RuntimeError(f"期交所回應錯誤：{m.group(1) if m else '非 CSV'}")
    import csv
    rows = list(csv.reader(io.StringIO(txt)))
    return [[c.strip() for c in r] for r in rows if r]


# ---------- 解析 ----------

def num(s, default=None):
    """'1,234.5' -> 1234.5；'-'、''、'--' 等 -> default"""
    if s is None:
        return default
    if isinstance(s, (int, float)):
        return s
    s = str(s).strip().replace(",", "").replace("+", "")
    if "<" in s:  # TWSE 漲跌符號 HTML
        import re
        s = re.sub(r"<[^>]+>", "", s)
    if s in ("", "-", "--", "---", "X", "除權息", "N/A"):
        return default
    try:
        v = float(s)
    except ValueError:
        return default
    return int(v) if v.is_integer() and "." not in s else v


def roc_to_iso(s: str) -> str:
    """'115/11/02' 或 '115年11月02日' 或 '1151208' -> '2026-11-02'"""
    s = s.strip()
    import re
    m = re.match(r"(\d{2,3})\D(\d{1,2})\D(\d{1,2})", s)
    if m:
        y, mo, d = map(int, m.groups())
    elif re.fullmatch(r"\d{7}", s):
        y, mo, d = int(s[:3]), int(s[3:5]), int(s[5:])
    else:
        raise ValueError(s)
    return f"{y + 1911:04d}-{mo:02d}-{d:02d}"


def slash_to_iso(s: str) -> str:
    return s.strip().replace("/", "-")


def ymd(d: dt.date) -> str:
    return d.strftime("%Y%m%d")


def iso(d: dt.date) -> str:
    return d.isoformat()


def parse_iso(s: str) -> dt.date:
    return dt.date.fromisoformat(s)


def weekdays_back(n_days: int, end: dt.date | None = None) -> list[dt.date]:
    end = end or now().date()
    out, d = [], end
    while len(out) < n_days:
        if d.weekday() < 5:
            out.append(d)
        d -= dt.timedelta(days=1)
    return sorted(out)


# ---------- 儲存 ----------

def load(path: Path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def save(path: Path, obj, compact=True):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        if compact:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


# ---------- 來源登錄 ----------
# 每個資料集記錄：名稱、來源單位、網址、最後成功時間、資料日期、狀態、錯誤訊息

SOURCES_FILE = STORE / "sources.json"


def record(key: str, *, name: str, provider: str, url: str, ok: bool,
           as_of: str | None = None, error: str | None = None, note: str | None = None,
           schedule: str | None = None):
    reg = load(SOURCES_FILE, {})
    cur = reg.get(key, {})
    cur.update({"name": name, "provider": provider, "url": url,
                "last_attempt": now_iso()})
    if schedule:
        cur["schedule"] = schedule
    if note:
        cur["note"] = note
    if ok:
        cur.update({"status": "ok", "last_success": now_iso(), "error": None})
        if as_of:
            cur["as_of"] = as_of
    else:
        cur.update({"status": "error", "error": (error or "未知錯誤")[:300]})
    reg[key] = cur
    save(SOURCES_FILE, reg, compact=False)


def guarded(key: str, name: str, provider: str, url: str, schedule: str = "", note: str = ""):
    """裝飾器：執行抓取函式，成功/失敗都寫入來源登錄；失敗不中斷整體流程。"""
    def deco(fn):
        def wrap(*a, **kw):
            _progress.update(step=name, n=0)
            log(f"開始：{name}")
            try:
                as_of = fn(*a, **kw)
                record(key, name=name, provider=provider, url=url, ok=True, as_of=as_of,
                       schedule=schedule, note=note)
                log("OK ", key, as_of or "")
                return True
            except Exception as e:  # noqa: BLE001
                record(key, name=name, provider=provider, url=url, ok=False, error=str(e),
                       schedule=schedule, note=note)
                log("ERR", key, e)
                return False
        wrap.__name__ = fn.__name__
        wrap.key = key
        return wrap
    return deco
