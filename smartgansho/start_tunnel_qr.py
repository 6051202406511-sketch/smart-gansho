import html
import io
import re
import shutil
import subprocess
import sys
import tempfile
import time
import webbrowser
from pathlib import Path

import qrcode
import qrcode.image.svg

ROOT_DIR = Path(__file__).resolve().parent
SERVER_PY = ROOT_DIR / "backend" / "server.py"
PORT = 8000


def make_svg(url: str) -> str:
    qr = qrcode.QRCode(box_size=8, border=2)
    qr.add_data(url)
    qr.make(fit=True)
    img = qr.make_image(image_factory=qrcode.image.svg.SvgPathImage)
    buf = io.BytesIO()
    img.save(buf)
    return buf.getvalue().decode("utf-8")


def main() -> None:
    if not shutil.which("cloudflared"):
        print("[エラー] cloudflared が見つかりません。先にインストールしてください。")
        sys.exit(1)

    print("1. Smart 願書サーバーを起動しています...")
    server_proc = subprocess.Popen(
        [sys.executable, str(SERVER_PY), "--no-browser", "--port", str(PORT)],
        cwd=str(ROOT_DIR),
    )

    tunnel_proc = None
    try:
        time.sleep(1.5)
        print("2. Cloudflare Tunnel を接続してURLを取得中...")
        tunnel_proc = subprocess.Popen(
            ["cloudflared", "tunnel", "--url", f"http://127.0.0.1:{PORT}"],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
        )

        tunnel_url = ""
        url_pattern = re.compile(r"https://(?!api\.)[a-zA-Z0-9-]+\.trycloudflare\.com")

        assert tunnel_proc.stdout is not None
        for line in tunnel_proc.stdout:
            print(line, end="")
            if not tunnel_url:
                m = url_pattern.search(line)
                if m:
                    tunnel_url = m.group(0)
                    app_url = f"{tunnel_url}/"
                    cam_url = f"{tunnel_url}/cam"

                    html_body = f"""<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <title>Smart 願書｜一時公開URL & QRコード</title>
  <style>
    body {{ font-family: "Yu Gothic UI", sans-serif; padding: 24px; background: #f8fafc; color: #0f172a; }}
    .warn {{ background: #fef3c7; border: 1px solid #f59e0b; padding: 12px 16px; border-radius: 8px; margin-bottom: 20px; }}
    .grid {{ display: flex; flex-wrap: wrap; gap: 24px; }}
    .card {{ background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 20px; width: 340px; text-align: center; }}
    .qr svg {{ width: 220px; height: 220px; }}
    a {{ color: #1d4ed8; word-break: break-all; font-weight: bold; }}
  </style>
</head>
<body>
  <h1>Smart 願書｜テスト共有用 URL & QRコード</h1>
  <div class="warn">
    <strong>注意：</strong>このURLを知っている人は誰でもアクセスできます。<b>テスト用ダミー画像のみ</b>で使用し、終了時は黒い画面で Ctrl+C を押して停止してください。
  </div>
  <div class="grid">
    <div class="card">
      <h2>① アプリ本体に入る</h2>
      <div class="qr">{make_svg(app_url)}</div>
      <p><a href="{html.escape(app_url)}" target="_blank">{html.escape(app_url)}</a></p>
    </div>
    <div class="card">
      <h2>② スマホ撮影専用（/cam）</h2>
      <div class="qr">{make_svg(cam_url)}</div>
      <p><a href="{html.escape(cam_url)}" target="_blank">{html.escape(cam_url)}</a></p>
    </div>
  </div>
</body>
</html>"""
                    qr_html = Path(tempfile.gettempdir()) / "smartgansho_tunnel_qr.html"
                    qr_html.write_text(html_body, encoding="utf-8")

                    print("\n" + "=" * 60)
                    print(f"アプリ入口URL : {app_url}")
                    print(f"スマホ撮影URL : {cam_url}")
                    print(f"QRコード画面  : {qr_html}")
                    print("※ 終了するにはこの画面で Ctrl+C を押してください。")
                    print("=" * 60 + "\n")
                    webbrowser.open(qr_html.as_uri())

    except KeyboardInterrupt:
        print("\n終了処理をしています...")
    finally:
        for p in (tunnel_proc, server_proc):
            if p and p.poll() is None:
                p.terminate()
                try:
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()


if __name__ == "__main__":
    main()
