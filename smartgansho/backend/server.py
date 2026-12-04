import argparse
import calendar
import json
import os
import re
import socket
import sys
import threading
import time
import webbrowser
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

BACKEND_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BACKEND_DIR.parent / "frontend"

if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from ocr_engine import (
    ensure_ollama_running,
    find_ndlocr_command,
    find_ollama_binary,
    get_install_state,
    get_ollama_models,
    run_ndlocr,
    run_ollama,
    start_install_task,
)

IS_LAN_MODE = False
app = FastAPI(title="Smart 願書 ローカルOCRサーバー")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)

if (FRONTEND_DIR / "css").exists():
    app.mount("/css", StaticFiles(directory=str(FRONTEND_DIR / "css")), name="css")
if (FRONTEND_DIR / "js").exists():
    app.mount("/js", StaticFiles(directory=str(FRONTEND_DIR / "js")), name="js")


class InstallRequest(BaseModel):
    target: str
    model: str = ""


class VaultSaveRequest(BaseModel):
    graduationDate: str = ""
    graduationYm: str = ""
    encryptedPayload: dict


def get_safe_vault_dir() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path.home() / ".local" / "share"
    return base / "SmartGansho" / "data"


def get_vault_file_path() -> Path:
    return get_safe_vault_dir() / "vault.sgansho"


def normalize_grad_date(val: str) -> str:
    """YYYY-MM-DD または旧 YYYY-MM 形式を YYYY-MM-DD に正規化する"""
    s = (val or "").strip()
    if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return s
    m = re.match(r"^(\d{4})-(\d{2})$", s)
    if m:
        year, month = int(m.group(1)), int(m.group(2))
        last_day = calendar.monthrange(year, month)[1]
        return f"{year:04d}-{month:02d}-{last_day:02d}"
    return ""


def is_grad_expired(val: str) -> bool:
    """指定された日付の翌日 0:00:00 を過ぎていたら期限超過と判定する"""
    norm = normalize_grad_date(val)
    if not norm:
        return False
    try:
        target_day = datetime.strptime(norm, "%Y-%m-%d")
        exp = target_day + timedelta(days=1)
        return datetime.now() >= exp
    except Exception:
        return False


def check_and_purge_expired_vault() -> tuple[bool, dict]:
    vpath = get_vault_file_path()
    if not vpath.exists():
        return False, {}
    try:
        data = json.loads(vpath.read_text(encoding="utf-8"))
    except Exception:
        return False, {}

    grad_val = str(data.get("graduationDate") or data.get("graduationYm") or "")
    if is_grad_expired(grad_val):
        try:
            vpath.unlink()
        except Exception:
            pass
        return True, {"expiredDate": normalize_grad_date(grad_val)}
    return False, data


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        try:
            return socket.gethostbyname(socket.gethostname())
        except Exception:
            return "127.0.0.1"


@app.get("/")
def serve_index():
    index_path = FRONTEND_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=404, detail="frontend/index.html が見つかりません。")
    return FileResponse(index_path)


@app.get("/api/status")
def api_status():
    ollama_ok, ollama_models = get_ollama_models()
    return {
        "status": "ok",
        "lan_mode": IS_LAN_MODE,
        "ndlocr_available": find_ndlocr_command() is not None,
        "ollama_installed": find_ollama_binary() is not None or ollama_ok,
        "ollama_available": ollama_ok,
        "ollama_models": ollama_models,
        "python_version": f"{sys.version_info.major}.{sys.version_info.minor}",
    }


@app.post("/api/ollama/start")
def api_ollama_start():
    ok, msg = ensure_ollama_running()
    if not ok:
        raise HTTPException(status_code=400, detail=msg)
    return {"ok": True, "message": msg}


@app.post("/api/install")
def api_install(req: InstallRequest):
    start_install_task(req.target, req.model)
    return {"started": True}


@app.get("/api/install/status")
def api_install_status():
    return get_install_state()


@app.get("/api/vault/info")
def api_vault_info():
    expired, data = check_and_purge_expired_vault()
    vpath = get_vault_file_path()
    exists = vpath.exists()
    stat = vpath.stat() if exists else None
    grad_date = normalize_grad_date(str(data.get("graduationDate") or data.get("graduationYm") or "")) if exists else ""
    return {
        "path": str(vpath),
        "exists": exists,
        "sizeBytes": stat.st_size if stat else 0,
        "updatedAt": data.get("updatedAt", "") if exists else "",
        "graduationDate": grad_date,
        "expiredDeleted": expired,
    }


@app.post("/api/vault/save")
def api_vault_save(req: VaultSaveRequest):
    grad_date = normalize_grad_date(req.graduationDate or req.graduationYm)
    vpath = get_vault_file_path()
    if is_grad_expired(grad_date):
        if vpath.exists():
            try:
                vpath.unlink()
            except Exception:
                pass
        return {"saved": False, "expiredDeleted": True, "path": str(vpath)}

    vdir = get_safe_vault_dir()
    vdir.mkdir(parents=True, exist_ok=True)
    payload = {
        "format": "smart_gansho_vault_v1",
        "graduationDate": grad_date,
        "graduationYm": grad_date[:7],
        "updatedAt": datetime.now().isoformat(timespec="seconds"),
        "encryptedPayload": req.encryptedPayload,
    }
    tmp_path = vdir / "vault.sgansho.tmp"
    tmp_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    tmp_path.replace(vpath)
    return {"saved": True, "expiredDeleted": False, "path": str(vpath), "updatedAt": payload["updatedAt"]}


@app.get("/api/vault/load")
def api_vault_load():
    expired, data = check_and_purge_expired_vault()
    if expired:
        return {"exists": False, "expiredDeleted": True}
    vpath = get_vault_file_path()
    if not vpath.exists():
        return {"exists": False, "expiredDeleted": False}
    return {"exists": True, "expiredDeleted": False, "data": data}


@app.delete("/api/vault")
def api_vault_delete():
    vpath = get_vault_file_path()
    deleted = False
    if vpath.exists():
        vpath.unlink()
        deleted = True
    return {"deleted": deleted, "path": str(vpath)}


@app.post("/api/ocr")
def api_ocr(
    file: UploadFile = File(...),
    engine: str = Form("auto"),
    ollama_model: str = Form(""),
):
    started = time.perf_counter()
    image_bytes = file.file.read()
    if not image_bytes:
        raise HTTPException(status_code=400, detail="画像データが空です。")

    ext = Path(file.filename or "image.jpg").suffix.lower()
    selected_engine = engine

    if engine == "auto":
        ollama_ok, ollama_models = get_ollama_models()
        ndlocr_ok = find_ndlocr_command() is not None
        vision_keywords = ("vl", "ocr", "vision", "gemma")
        has_vision = any(any(k in m.lower() for k in vision_keywords) for m in ollama_models)

        if ollama_ok and has_vision:
            selected_engine = "ollama"
        elif ndlocr_ok:
            selected_engine = "ndlocr"
        elif ollama_ok and ollama_models:
            selected_engine = "ollama"
        else:
            del image_bytes
            raise HTTPException(
                status_code=503,
                detail="利用可能なAIがまだ入っていません。画面の案内から自動インストールしてください。",
            )

    try:
        if selected_engine == "ndlocr":
            result = run_ndlocr(image_bytes, ext)
        elif selected_engine == "ollama":
            result = run_ollama(image_bytes, ollama_model)
        else:
            raise HTTPException(status_code=400, detail=f"未対応のエンジン指定です: {engine}")
    finally:
        del image_bytes

    result["elapsed_sec"] = round(time.perf_counter() - started, 2)
    return result


if __name__ == "__main__":
    import uvicorn

    parser = argparse.ArgumentParser(description="Smart 願書 ローカルOCRサーバー")
    parser.add_argument("--lan", action="store_true", help="校内LAN内の他のPCからも開けるようにする")
    parser.add_argument("--port", type=int, default=8000, help="ポート番号（既定: 8000）")
    parser.add_argument("--no-browser", action="store_true", help="起動時にブラウザを自動で開かない")
    args = parser.parse_args()

    IS_LAN_MODE = args.lan
    host = "0.0.0.0" if args.lan else "127.0.0.1"
    local_url = f"http://127.0.0.1:{args.port}"

    print("=" * 60)
    print("【Smart 願書】ローカルOCRサーバーを起動しています")
    print(f"このPCで開くURL : {local_url}")
    if args.lan:
        print(f"他のPCで開くURL : http://{get_lan_ip()}:{args.port}")
    else:
        print("※ セキュリティ保護のため、現在は「このPCのみ」アクセス可能です。")
    print("※ 終了するときはこの黒い画面を閉じてください。")
    print("=" * 60)

    if not args.no_browser:
        threading.Timer(1.2, lambda: webbrowser.open(local_url)).start()

    try:
        uvicorn.run(app, host=host, port=args.port)
    except OSError as e:
        print(f"\n[エラー] ポート {args.port} を開けませんでした: {e}")
