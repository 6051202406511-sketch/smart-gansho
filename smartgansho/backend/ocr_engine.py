import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Optional

import requests
from fastapi import HTTPException

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434")
SUBJECTS = [
    "国語",
    "社会",
    "数学",
    "理科",
    "音楽",
    "美術",
    "保健体育",
    "技術・家庭",
    "外国語(英語)",
]


def find_ndlocr_command() -> Optional[list[str]]:
    """環境内の ndlocr-lite 実行コマンドを探索する"""
    cmd = shutil.which("ndlocr-lite")
    if cmd:
        return [cmd]

    py_dir = Path(sys.executable).parent
    for name in ("ndlocr-lite", "ndlocr-lite.exe"):
        candidate = py_dir / name
        if candidate.exists():
            return [str(candidate)]

    src_env = os.environ.get("NDLOCR_LITE_SRC")
    if src_env:
        ocr_py = Path(src_env) / "ocr.py"
        if ocr_py.exists():
            return [sys.executable, str(ocr_py)]

    return None


def get_ollama_models() -> tuple[bool, list[str]]:
    """Ollamaが起動しているかと導入済みモデル一覧を取得する"""
    try:
        res = requests.get(f"{OLLAMA_URL}/api/tags", timeout=2)
        if res.status_code == 200:
            models = [m["name"] for m in res.json().get("models", []) if "name" in m]
            return True, models
    except Exception:
        pass
    return False, []


def parse_text_to_structured(text: str) -> dict:
    """
    NDLOCR-Lite（CPU）等で読み取った全文テキストから
    Smart願書用の項目データを簡易抽出する（確認画面で人が見直す前提）
    """
    lines = [line.strip() for line in text.splitlines() if line.strip()]

    def find_after(patterns: list[str]) -> str:
        for line in lines:
            for pat in patterns:
                m = re.search(pat, line)
                if m:
                    val = m.group(1).strip(" :：　")
                    if val:
                        return val
        return ""

    exam_no = find_after([r"(?:受検番号|受験番号)[:：\s]+([A-Za-z0-9\-]+)"])
    raw_name = find_after([r"(?:氏\s*名|生徒氏名)[:：\s]+(.+)"])
    kana = find_after([r"(?:ふりがな|フリガナ)[:：\s]+(.+)"])

    # "青葉 陽太（アオバ ヨウタ）" のような表記から氏名とフリガナを分離
    name = raw_name
    m_kana = re.match(r"^(.+?)[（(]([^）)]+)[）)]$", raw_name)
    if m_kana:
        name = m_kana.group(1).strip()
        if not kana:
            kana = m_kana.group(2).strip()

    birth = find_after([r"(?:生年月日)[:：\s]+(.+)"])
    school = find_after([r"(?:出身中学校|出身学校|中学校名|学校名)[:：\s]+(.+)"])
    if not school:
        for line in lines:
            m = re.search(r"([^\s　]+?(?:中学校|義務教育学校|中等教育学校))", line)
            if m:
                school = m.group(1)
                break

    reason = find_after([r"(?:志望理由|推薦理由)[:：\s]+(.+)"])

    attendance = {}
    for g in (1, 2, 3):
        att = {"absentDays": 0, "lateCount": 0, "earlyLeaveCount": 0, "reason": ""}
        for line in lines:
            if re.search(rf"(?:第\s*{g}\s*学年|{g}\s*年)", line):
                m_abs = re.search(r"欠席(?:日数)?[:：\s]*(\d+)", line)
                m_late = re.search(r"遅刻[:：\s]*(\d+)", line)
                m_early = re.search(r"早退[:：\s]*(\d+)", line)
                if m_abs:
                    att["absentDays"] = int(m_abs.group(1))
                if m_late:
                    att["lateCount"] = int(m_late.group(1))
                if m_early:
                    att["earlyLeaveCount"] = int(m_early.group(1))
        attendance[f"grade{g}"] = att

    # 3年評定の簡易抽出（例: "国語4 社会4 ..."）
    grades = []
    aliases = {"保体": "保健体育", "技家": "技術・家庭", "英語": "外国語(英語)"}
    for sub in SUBJECTS:
        pat_name = re.escape(sub)
        for short, full in aliases.items():
            if full == sub:
                pat_name = f"(?:{re.escape(sub)}|{re.escape(short)})"
        m_g = re.search(rf"{pat_name}\s*[:：]?\s*([1-5])", text)
        if m_g:
            grades.append(
                {
                    "subject": sub,
                    "grade1": None,
                    "grade2": None,
                    "grade3": int(m_g.group(1)),
                }
            )

    return {
        "studentInfo": {
            "examNumber": exam_no,
            "name": name,
            "nameKana": kana,
            "gender": "未記載",
            "birthDate": birth,
            "middleSchoolName": school,
        },
        "attendance": attendance,
        "grades": grades,
        "activities": {"clubActivity": "", "studentCouncil": ""},
        "remarks": {"recommendationReason": reason, "comprehensiveNotes": ""},
        "uncertainFields": [],
        "reviewAlerts": [
            "NDLOCR-Lite（CPU）で読み取りました。原本と見比べて内容を確認してください。"
        ],
    }


def run_ndlocr(image_bytes: bytes, ext: str) -> dict:
    """NDLOCR-Lite（CPU対応）を実行し、処理終了と同時に一時画像を自動削除する"""
    cmd_base = find_ndlocr_command()
    if not cmd_base:
        raise HTTPException(
            status_code=503,
            detail="ndlocr-lite が見つかりません。'pip install ndlocr-lite' を実行してください。",
        )

    safe_ext = ext if ext in (".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff") else ".png"

    # with ブロックを抜けた瞬間に画像も出力テキストもOSから消滅する
    with tempfile.TemporaryDirectory(prefix="smartgansho_ocr_") as tmpdir:
        tmp_path = Path(tmpdir)
        img_path = tmp_path / f"input{safe_ext}"
        out_dir = tmp_path / "output"
        out_dir.mkdir(parents=True, exist_ok=True)
        img_path.write_bytes(image_bytes)

        cmd = cmd_base + ["--sourceimg", str(img_path), "--output", str(out_dir)]
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"

        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
            timeout=180,
        )

        if proc.returncode != 0:
            err_msg = (proc.stderr or proc.stdout or "不明なエラー").strip()
            raise HTTPException(
                status_code=500,
                detail=f"NDLOCR-Lite 実行エラー: {err_msg[:400]}",
            )

        txt_files = sorted(out_dir.rglob("*.txt"))
        raw_text = (
            "\n".join(
                f.read_text(encoding="utf-8", errors="replace") for f in txt_files
            ).strip()
            if txt_files
            else ""
        )

    structured = parse_text_to_structured(raw_text)
    return {
        "engine_used": "ndlocr-lite (CPU)",
        "structured": structured,
        "raw_text": raw_text,
        "server_image_deleted": True,
    }


def _parse_json_with_repair(raw_text: str) -> dict:
    """AIが出力したJSON文字列の前後の余計な文字や末尾カンマを修復してパースする"""
    cleaned = raw_text.strip()
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned)
    if m:
        cleaned = m.group(1).strip()

    try:
        return json.loads(cleaned)
    except Exception:
        pass

    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start >= 0 and end > start:
        candidate = cleaned[start : end + 1]
        candidate = re.sub(r",\s*([}\]])", r"\1", candidate)
        return json.loads(candidate)

    raise ValueError("JSON形式を解釈できませんでした")


def run_ollama(image_bytes: bytes, model: str) -> dict:
    """Ollama Visionモデルを実行（画像はメモリ上のみで処理し、ディスク保存しない）"""
    ok, models = get_ollama_models()
    if not ok:
        raise HTTPException(
            status_code=503,
            detail="Ollama に接続できません。Ollama が起動しているか確認してください。",
        )

    if not model:
        preferred = (
            "qwen3-vl:2b-instruct",
            "qwen2.5vl:3b",
            "qwen3-vl",
            "qwen2.5vl",
            "glm-ocr",
            "gemma",
        )
        for pref in preferred:
            matched = [m for m in models if pref in m.lower()]
            if matched:
                model = matched[0]
                break
        if not model and models:
            model = models[0]

    if not model:
        raise HTTPException(
            status_code=400,
            detail="Ollama にモデルが入っていません（例: ollama pull qwen3-vl:2b-instruct）。",
        )

    img_b64 = base64.b64encode(image_bytes).decode("ascii")
    prompt = (
        "日本の高校入試書類（調査書・生徒報告書・入学願書）から文字を正確に読み取り、"
        "JSON形式のみで出力してください。推測・捏造・順位付け・ランク分け・合否予測は絶対に行わないでください。\n\n"
        "【重要な読み取りルール】\n"
        "1. 出欠の記録（第1学年・第2学年・第3学年）の欠席日数・遅刻・早退・理由を1学年ずつ正確に読み取り、"
        "attendance.grade1 / grade2 / grade3 に入れてください。\n"
        "2. 各教科の評定は記載のある学年に1〜5の整数を入れてください（記載がない学年は null）。\n"
        "3. 黒塗り（マスキング）された箇所や読めない箇所は空文字 \"\" にしてください。\n\n"
        "【出力JSON】\n"
        '{"studentInfo":{"examNumber":"","name":"","nameKana":"","gender":"未記載","birthDate":"","middleSchoolName":""},'
        '"attendance":{"grade1":{"absentDays":0,"lateCount":0,"earlyLeaveCount":0,"reason":""},'
        '"grade2":{"absentDays":0,"lateCount":0,"earlyLeaveCount":0,"reason":""},'
        '"grade3":{"absentDays":0,"lateCount":0,"earlyLeaveCount":0,"reason":""}},'
        '"grades":[{"subject":"国語","grade1":null,"grade2":null,"grade3":4}],'
        '"activities":{"clubActivity":"","studentCouncil":""},'
        '"remarks":{"recommendationReason":"","comprehensiveNotes":""},'
        '"uncertainFields":[],"reviewAlerts":[]}\n'
        f"※gradesのsubjectは「{'」「'.join(SUBJECTS)}」から記載のあるもののみ出力してください。"
    )

    def post_chat(use_think_false: bool) -> requests.Response:
        payload = {
            "model": model,
            "stream": False,
            "keep_alive": "30m",
            "options": {"temperature": 0.0, "num_ctx": 4096, "num_predict": 2048},
            "messages": [{"role": "user", "content": prompt, "images": [img_b64]}],
        }
        if use_think_false:
            payload["think"] = False
        return requests.post(f"{OLLAMA_URL}/api/chat", json=payload, timeout=180)

    try:
        try_think_false = ("instruct" not in model.lower()) and (
            model.lower().startswith("gemma4") or model.lower().startswith("qwen3")
        )
        res = post_chat(try_think_false)
        if res.status_code == 400 and try_think_false and "thinking" in res.text.lower():
            res = post_chat(False)
    except requests.RequestException as e:
        del img_b64
        raise HTTPException(status_code=502, detail=f"Ollama 通信エラー: {e}")

    del img_b64

    if res.status_code != 200:
        raise HTTPException(status_code=500, detail=f"Ollama エラー: {res.text[:300]}")

    msg = res.json().get("message", {})
    content = (msg.get("content") or "").strip() or (msg.get("thinking") or "").strip()
    if not content:
        raise HTTPException(status_code=500, detail="Ollama から空の応答が返されました。")

    try:
        structured = _parse_json_with_repair(content)
    except Exception:
        structured = parse_text_to_structured(content)

    return {
        "engine_used": f"ollama ({model})",
        "structured": structured,
        "raw_text": content,
        "server_image_deleted": True,
    }
