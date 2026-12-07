import argparse
import calendar
import io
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
ROOT_DIR = BACKEND_DIR.parent
FRONTEND_DIR = ROOT_DIR / "frontend"
CERTS_DIR = ROOT_DIR / "certs"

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
IS_HTTPS_ACTIVE = False
ACTIVE_PORT = 8000

# スマホから送られた写真を一時的に受け取るメモリ上のトレイ（ディスクには保存しない）
INBOX_LOCK = threading.Lock()
INBOX_ITEMS: list[dict] = []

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


class InboxUploadRequest(BaseModel):
    fileName: str
    dataUrl: str


def get_safe_vault_dir() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
    return base / "SmartGansho" / "data"


def get_vault_file_path() -> Path:
    return get_safe_vault_dir() / "vault.sgansho"


def normalize_grad_date(val: str) -> str:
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


@app.get("/cam")
def serve_mobile_cam():
    """スマホ専用の『撮ってPCに送るだけ』画面を配信する"""
    cam_path = FRONTEND_DIR / "mobile_cam.html"
    if not cam_path.exists():
        raise HTTPException(status_code=404, detail="frontend/mobile_cam.html が見つかりません。")
    return FileResponse(cam_path)


@app.get("/api/qr")
def api_qr():
    """スマホ接続用URLとQRコード（SVG）を生成して返す"""
    scheme = "https" if IS_HTTPS_ACTIVE else "http"
    host = get_lan_ip() if IS_LAN_MODE else "127.0.0.1"
    cam_url = f"{scheme}://{host}:{ACTIVE_PORT}/cam"

    svg_text = ""
    qr_error = ""
    try:
        import qrcode
        import qrcode.image.svg

        qr = qrcode.QRCode(box_size=8, border=2)
        qr.add_data(cam_url)
        qr.make(fit=True)
        img = qr.make_image(image_factory=qrcode.image.svg.SvgPathImage)
        buf = io.BytesIO()
        img.save(buf)
        svg_text = buf.getvalue().decode("utf-8")
    except Exception as e:
        qr_error = str(e)

    return {
        "camUrl": cam_url,
        "lanMode": IS_LAN_MODE,
        "httpsActive": IS_HTTPS_ACTIVE,
        "svg": svg_text,
        "qrError": qr_error,
    }


@app.post("/api/inbox/upload")
def api_inbox_upload(req: InboxUploadRequest):
    """スマホから撮影画像を受け取り、PCが取り出すまでメモリ上に一時保持する"""
    if not req.dataUrl or not req.dataUrl.startswith("data:image/"):
        raise HTTPException(status_code=400, detail="画像データが不正です。")
    with INBOX_LOCK:
        # 暴走防止のため上限50枚
        if len(INBOX_ITEMS) >= 50:
            INBOX_ITEMS.pop(0)
        item = {
            "id": f"mob-{int(time.time() * 1000)}-{len(INBOX_ITEMS)}",
            "fileName": req.fileName or "スマホ撮影.jpg",
            "dataUrl": req.dataUrl,
        }
        INBOX_ITEMS.append(item)
        queued = len(INBOX_ITEMS)
    return {"ok": True, "queued": queued}


@app.get("/api/inbox/poll")
def api_inbox_poll():
    """親PCがスマホからの写真を取り出し、サーバーメモリからは即削除する"""
    with INBOX_LOCK:
        items = list(INBOX_ITEMS)
        INBOX_ITEMS.clear()
    return {"items": items}


@app.delete("/api/inbox")
def api_inbox_clear():
    with INBOX_LOCK:
        count = len(INBOX_ITEMS)
        INBOX_ITEMS.clear()
    return {"cleared": count}


@app.get("/api/status")
def api_status():
    ollama_ok, ollama_models = get_ollama_models()
    return {
        "status": "ok",
        "lan_mode": IS_LAN_MODE,
        "https_active": IS_HTTPS_ACTIVE,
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
    parser.add_argument("--lan", action="store_true", help="校内LAN内のスマホ・タブレットからも開けるようにする")
    parser.add_argument("--port", type=int, default=8000, help="ポート番号（既定: 8000）")
    parser.add_argument("--no-browser", action="store_true", help="起動時にブラウザを自動で開かない")
    args = parser.parse_args()

    IS_LAN_MODE = args.lan
    ACTIVE_PORT = args.port
    host = "0.0.0.0" if args.lan else "127.0.0.1"

    cert_file = CERTS_DIR / "cert.pem"
    key_file = CERTS_DIR / "key.pem"
    use_ssl = cert_file.exists() and key_file.exists()
    IS_HTTPS_ACTIVE = use_ssl
    scheme = "https" if use_ssl else "http"

    local_url = f"{scheme}://127.0.0.1:{args.port}"

    print("=" * 64)
    print("【Smart 願書】ローカルOCRサーバーを起動しています")
    print(f"このPCで開くURL   : {local_url}")
    if args.lan:
        lan_ip = get_lan_ip()
        print(f"スマホ撮影用URL   : {scheme}://{lan_ip}:{args.port}/cam")
        if use_ssl:
            print("HTTPS 暗号化通信  : 有効（certs/cert.pem 使用）")
        else:
            print("HTTPS 暗号化通信  : 未設定（certs/cert.pem がないため HTTP で起動）")
            print("※ スマホでライブカメラを使うには docs/HTTPS_SETUP.md を参考に証明書を作成してください。")
    else:
        print("※ 現在は「このPCのみ」アクセス可能です（スマホ連携時は start_windows_lan.bat を使用）。")
    print("※ 終了するときはこの黒い画面を閉じてください。")
    print("=" * 64)

    if not args.no_browser:
        threading.Timer(1.2, lambda: webbrowser.open(local_url)).start()

    try:
        uvicorn_kwargs = {"host": host, "port": args.port}
        if use_ssl:
            uvicorn_kwargs["ssl_certfile"] = str(cert_file)
            uvicorn_kwargs["ssl_keyfile"] = str(key_file)
        uvicorn.run(app, **uvicorn_kwargs)
    except OSError as e:
        print(f"\n[エラー] ポート {args.port} を開けませんでした: {e}")
