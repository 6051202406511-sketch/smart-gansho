@echo off
chcp 65001 > nul
cd /d "%~dp0"

echo ==================================================
echo  スマート願書（Smart 願書・Windows版）を起動中...
echo ==================================================

set "PY_CMD="
for %%V in (3.12 3.13 3.11) do (
    if not defined PY_CMD (
        py -%%V -c "import sys" >nul 2>nul && set "PY_CMD=py -%%V"
    )
)
if not defined PY_CMD (
    python -c "import sys; raise SystemExit(0 if (3,11) <= sys.version_info[:2] <= (3,13) else 1)" >nul 2>nul && set "PY_CMD=python"
)
if not defined PY_CMD (
    python -c "import sys" >nul 2>nul && set "PY_CMD=python"
)
if not defined PY_CMD (
    py -3 -c "import sys" >nul 2>nul && set "PY_CMD=py -3"
)
if not defined PY_CMD (
    echo [案内] Python が見つかりません。
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo 仮想環境を作成しています...
    %PY_CMD% -m venv .venv
    if errorlevel 1 (
        echo [エラー] 仮想環境の作成に失敗しました。
        pause
        exit /b 1
    )
)

".venv\Scripts\python.exe" -c "import fastapi, uvicorn, multipart, requests, qrcode" >nul 2>nul
if errorlevel 1 (
    echo 必要なライブラリをインストールしています...
    ".venv\Scripts\python.exe" -m pip install --upgrade pip >nul 2>nul
    ".venv\Scripts\python.exe" -m pip install fastapi uvicorn python-multipart requests qrcode
    if errorlevel 1 (
        echo [エラー] ライブラリのインストールに失敗しました。
        pause
        exit /b 1
    )
)

".venv\Scripts\python.exe" backend/server.py %*
echo.
echo サーバーを終了しました。
pause
