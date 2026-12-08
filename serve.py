"""本機使用：啟動網站，並可在背景定時更新資料。

  python3 serve.py                 # 只開網站 http://localhost:8000
  python3 serve.py --auto          # 開網站＋自動更新（盤中每 10 分鐘 quick，收盤後與夜盤後跑 daily）
  python3 serve.py --port 9000
"""
from __future__ import annotations

import argparse
import datetime as dt
import functools
import http.server
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TZ = dt.timezone(dt.timedelta(hours=8))


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        if self.path.startswith("/data/"):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass


def run(mode: str):
    print(f"[{dt.datetime.now(TZ):%H:%M}] 更新資料：{mode}", flush=True)
    r = subprocess.run([sys.executable, str(ROOT / "scripts" / "run.py"), mode], cwd=ROOT / "scripts")
    if mode == "daily" and r.returncode == 0:
        STAMP.parent.mkdir(exist_ok=True)
        STAMP.write_text(dt.datetime.now(TZ).isoformat())
    print(f"[{dt.datetime.now(TZ):%H:%M}] 完成：{mode}", flush=True)


STAMP = ROOT / "store" / "last_daily.txt"


def daily_stale() -> bool:
    """上次完整更新距今超過 18 小時（例如電腦關機或休眠錯過排程）就要補跑。"""
    try:
        last = dt.datetime.fromisoformat(STAMP.read_text().strip())
    except (OSError, ValueError):
        return True
    return (dt.datetime.now(TZ) - last).total_seconds() > 18 * 3600


def scheduler():
    done_daily: set[str] = set()
    last_quick = 0.0
    if daily_stale():
        run("daily")
        last_quick = time.time()
    while True:
        now = dt.datetime.now(TZ)
        key_pm = f"{now:%Y-%m-%d}-pm"
        key_am = f"{now:%Y-%m-%d}-am"
        if now.weekday() < 5 and now.hour >= 17 and key_pm not in done_daily:
            run("daily"); done_daily.add(key_pm)
        elif now.hour == 6 and key_am not in done_daily:
            run("daily"); done_daily.add(key_am)
        elif time.time() - last_quick > 600 and (now.weekday() < 5 and 8 <= now.hour < 14 or now.hour >= 15 or now.hour < 5):
            run("quick"); last_quick = time.time()
        time.sleep(30)


def lan_ip() -> str | None:
    """這台電腦在區域網路的 IP（不會真的送出封包）。"""
    import socket
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as so:
            so.connect(("10.255.255.255", 1))
            ip = so.getsockname()[0]
        return None if ip.startswith("127.") else ip
    except OSError:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--auto", action="store_true")
    ap.add_argument("--lan", action="store_true", help="讓同一個網路的手機也能連（預設只有本機）")
    ap.add_argument("--open", action="store_true", help="啟動後自動打開瀏覽器")
    a = ap.parse_args()
    if not (ROOT / "site" / "data" / "market.json").exists():
        if a.auto:
            print("尚未有資料：正在第一次抓資料並回補歷史（約 40–90 分鐘），網頁會隨進度陸續出現內容。")
        else:
            print("尚未有資料，先執行：python3 scripts/run.py daily（首次會回補歷史，約 40–90 分鐘）")
    h = functools.partial(Handler, directory=str(ROOT / "site"))
    url = f"http://localhost:{a.port}"
    try:
        srv = http.server.ThreadingHTTPServer(("0.0.0.0" if a.lan else "127.0.0.1", a.port), h)
    except OSError:
        print(f"連接埠 {a.port} 已被使用：台股交易台可能已經在另一個視窗執行。直接打開 {url}")
        if a.open:
            import webbrowser
            webbrowser.open(url)
        sys.exit(1)
    print(f"台股交易台：{url}", flush=True)
    if a.lan:
        ip = lan_ip()
        if ip:
            print(f"手機（同一個 Wi-Fi）請開：http://{ip}:{a.port}", flush=True)
        else:
            print("找不到這台電腦的區網 IP，請確認已連上 Wi-Fi。", flush=True)
    if a.auto:
        threading.Thread(target=scheduler, daemon=True).start()
    if a.open:
        import webbrowser
        threading.Timer(1.0, webbrowser.open, args=(url,)).start()
    srv.serve_forever()


if __name__ == "__main__":
    main()
