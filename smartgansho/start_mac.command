#!/bin/bash
cd "$(dirname "$0")" || exit 1

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

echo "=================================================="
echo " スマート願書（Smart 願書・Mac版）を起動中..."
echo "=================================================="

PY_CMD=""
for cmd in python3.12 python3.13 python3.11 python3; do
  if command -v "$cmd" >/dev/null 2>&1; then
    VER=$("$cmd" -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>/dev/null)
    case "$VER" in
      3.11|3.12|3.13)
        PY_CMD="$cmd"
        break
        ;;
    esac
  fi
done

if [ -z "$PY_CMD" ]; then
  if command -v python3 >/dev/null 2>&1; then
    CUR_VER=$(python3 -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>/dev/null)
    echo "[注意] 推奨の Python (3.11〜3.13) が見つかりませんでした（現在: $CUR_VER）。"
    echo "そのまま続行します..."
    PY_CMD="python3"
  else
    echo "[エラー] python3 が見つかりません。"
    echo "Python 3.12 等をインストールするか、frontend/index.html を直接開いてください。"
    read -p "Enterキーを押すと閉じます..."
    exit 1
  fi
fi

echo "使用するPython: $PY_CMD"

if [ ! -f ".venv/.setup_done" ]; then
  echo "初回セットアップを実行しています（数分かかる場合があります）..."
  "$PY_CMD" -m venv .venv || {
    echo "[エラー] 仮想環境の作成に失敗しました。"
    read -p "Enterキーを押すと閉じます..."
    exit 1
  }
  source .venv/bin/activate
  pip install --upgrade pip >/dev/null 2>&1
  if pip install -r requirements.txt; then
    touch .venv/.setup_done
  else
    echo ""
    echo "[注意] ndlocr-lite 等の導入に一部失敗しました（Python 3.11〜3.13推奨）。"
    echo "Ollama連携・画面表示用の最小構成のみ導入して続行します..."
    if pip install fastapi uvicorn python-multipart requests; then
      touch .venv/.setup_done
    else
      echo "[エラー] サーバーの準備に失敗しました。ネット接続を確認してください。"
      read -p "Enterキーを押すと閉じます..."
      exit 1
    fi
  fi
else
  source .venv/bin/activate
fi

python backend/server.py "$@"
echo ""
read -p "サーバーを終了しました。Enterキーを押すと閉じます..."
