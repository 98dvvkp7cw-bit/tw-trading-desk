#!/bin/bash
# 台股交易台（Mac，手機也能看）：點兩下啟動，同一個 Wi-Fi 的 iPhone 可連線。開著這個視窗，網站就會自動更新；關掉視窗即停止。
cd "$(dirname "$0")" || exit 1
clear
echo "＝＝＝ 台股交易台 ＝＝＝"

PY=""
for c in /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3; do
  if [ -x "$c" ] && "$c" -c 'import sys; sys.exit(sys.version_info < (3, 9))' 2>/dev/null; then
    PY="$c"; break
  fi
done
if [ -z "$PY" ]; then
  echo
  echo "找不到可用的 Python 3。"
  echo "請擇一安裝後，再點兩下這個檔案："
  echo "  1. 到 https://www.python.org/downloads/ 下載 macOS 版安裝（建議）"
  echo "  2. 或在「終端機」輸入：xcode-select --install"
  open "https://www.python.org/downloads/macos/"
  read -n 1 -s -r -p "按任意鍵關閉…"
  exit 1
fi

echo "Python：$("$PY" --version 2>&1)"
echo "網址：http://localhost:8000 （會自動打開瀏覽器）"
echo "iPhone：連同一個 Wi-Fi，用 Safari 開下方顯示的「手機」網址。"
echo "若 Mac 跳出「是否允許接受連入連線」，請按「允許」。"
echo "這個視窗開著時，Mac 不會進入睡眠，資料會自動更新；要停止請關掉視窗。"
echo

# caffeinate：執行期間防止 Mac 睡眠（螢幕仍可關閉）
exec caffeinate -i "$PY" serve.py --auto --open --lan
