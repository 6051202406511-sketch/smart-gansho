import argparse
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

BACKEND_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BACKEND_DIR.parent / "frontend"

if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from ocr_engine import find_ndlocr_command, get_ollama_models, run_ndlocr, run_ollama

IS_LAN_MODE = False
app = FastAPI(title="Smart 願書 ローカルOCRサーバー")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

if (FRONTEND_DIR / "css").exists():
    app.mount("/css", StaticFiles(directory=str(FRONTEND_DIR / "css")), name="css")
if (FRONTEND_DIR / "js").exists():
    app.mount("/js", StaticFiles(directory=str(FRONTEND_DIR / "js")), name="js")


def get_lan_ip() -> str:
    """他のPCから接続するための自PCのIPアドレスを取得する"""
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
    """トップ画面（frontend/index.html）を配信する"""
    index_path = FRONTEND_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=404, detail="frontend/index.html が見つかりません。")
    return FileResponse(index_path)


@app.get("/api/status")
def api_status():
    """利用可能なOCRエンジン（NDLOCR-Lite / Ollama）の状態を返す"""
    ollama_ok, ollama_models = get_ollama_models()
    return {
        "status": "ok",
        "lan_mode": IS_LAN_MODE,
        "ndlocr_available": find_ndlocr_command() is not None,
        "ollama_available": ollama_ok,
        "ollama_models": ollama_models,
    }


@app.post("/api/ocr")
def api_ocr(
    file: UploadFile = File(...),
    engine: str = Form("auto"),
    ollama_model: str = Form(""),
):
    """画像を受け取りローカルAIでOCRを実行したあと、画像メモリを即時破棄する"""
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
                detail="利用可能なOCRエンジンがありません。ndlocr-lite または Ollama を導入してください。",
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
        print("※ 他のPCから開くときは、同じ校内LANに接続してください。")
    else:
        print("※ セキュリティ保護のため、現在は「このPCのみ」アクセス可能です。")
    print("※ アプリを終了するときは、この黒い画面を閉じてください。")
    print("=" * 60)

    if not args.no_browser:
        threading.Timer(1.2, lambda: webbrowser.open(local_url)).start()

    try:
        uvicorn.run(app, host=host, port=args.port)
    except OSError as e:
        print(f"\n[エラー] ポート {args.port} を開けませんでした: {e}")
        print("すでにアプリが起動している可能性があります。開いている黒い画面があれば閉じてからやり直してください。")
