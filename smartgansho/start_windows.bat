@echo off
chcp 65001 > nul
cd /d "%~dp0"

echo ==================================================
echo  スマート願書（Smart 願書・Windows版）を起動中...
echo ==================================================

set "PY_CMD="

:: NDLOCR-Lite が安定する Python 3.11〜3.13 を優先して探す
for %%V in (3.12 3.13 3.11) do (
    if not defined PY_CMD (
        py -%%V -c "import sys" >nul 2>nul && set "PY_CMD=py -%%V"
    )
)

if not defined PY_CMD (
    python -c "import sys; raise SystemExit(0 if (3,11) <= sys.version_info[:2] <= (3,13) else 1)" >nul 2>nul && set "PY_CMD=python"
)

:: 見つからない場合は通常の python / py -3 にフォールバック
if not defined PY_CMD (
    python -c "import sys" >nul 2>nul && set "PY_CMD=python"
)
if not defined PY_CMD (
    py -3 -c "import sys" >nul 2>nul && set "PY_CMD=py -3"
)

if not defined PY_CMD (
    echo.
    echo [案内] このPCには Python が見つかりませんでした。
    echo ・テスト画面や Ollama直接接続 のみ使う場合は frontend\index.html を直接開いてください。
    echo ・CPU用OCRを使う場合は Python 3.12 をインストールしてから再度起動してください。
    echo.
    pause
    exit /b 1
)

echo 使用するPython: %PY_CMD%

if not exist ".venv\.setup_done" (
    echo 初回セットアップを実行しています（数分かかる場合があります）...
    %PY_CMD% -m venv .venv
    if errorlevel 1 (
        echo [エラー] 仮想環境の作成に失敗しました。
        pause
        exit /b 1
    )
    call ".venv\Scripts\activate.bat"
    python -m pip install --upgrade pip >nul 2>nul
    pip install -r requirements.txt
    if errorlevel 1 (
        echo.
        echo [注意] ndlocr-lite 等の導入に一部失敗しました（Python 3.11〜3.13推奨）。
        echo Ollama連携・画面表示用の最小構成のみ導入して続行します...
        pip install fastapi uvicorn python-multipart requests
        if errorlevel 1 (
            echo [エラー] サーバーの準備に失敗しました。ネット接続を確認してください。
            pause
            exit /b 1
        )
    )
    type nul > ".venv\.setup_done"
) else (
    call ".venv\Scripts\activate.bat"
)

python backend/server.py %*
echo.
echo サーバーを終了しました。
pause
