"""資料更新總控。

用法：
  python3 scripts/run.py quick    # 盤中：新聞、國際行情、加權 5 分線 → 重新產出
  python3 scripts/run.py daily    # 盤後：全部資料集（自動回補缺漏）→ 重新產出
  python3 scripts/run.py build    # 只用現有 store 重新產出 site/data
"""
from __future__ import annotations

import sys
import time

import fetch_market as fm
import fetch_options as fo
import fetch_stocks as fs
from lib import log


def quick():
    fm.news()
    fm.global_markets()
    fm.taiex_5m()


def _partial_build():
    """先產出一次網頁資料，讓第一次回補時不必等到全部完成才看得到內容。"""
    try:
        import build
        build.main()
    except Exception as e:  # noqa: BLE001
        log("中途產出失敗（最後會再產出一次）", e)


def daily():
    quick()
    fm.taiex_daily()
    fm.taiex_amount()
    fm.tx_daily()
    fm.inst_fut()
    fm.inst_opt()
    fm.pcr()
    fm.large_traders()
    fm.margins()
    fo.txo()
    _partial_build()
    fs.holidays()
    fs.profiles()
    fs.exdiv_upcoming()
    fs.dividends()
    fs.tdcc()
    fs.stocks_daily()
    fm.tx_1m()


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "daily"
    t0 = time.time()
    if mode == "quick":
        quick()
    elif mode == "daily":
        daily()
    elif mode != "build":
        print(__doc__)
        sys.exit(2)
    import build
    build.main()
    log(f"完成 {mode}，耗時 {time.time() - t0:.0f} 秒")


if __name__ == "__main__":
    main()
