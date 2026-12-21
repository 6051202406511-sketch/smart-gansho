import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unicodedata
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

INSTALL_LOCK = threading.Lock()
INSTALL_STATE = {
    "running": False,
    "target": "",
    "detail": "",
    "percent": 0,
    "message": "",
    "done": False,
    "error": "",
}


def get_install_state() -> dict:
    with INSTALL_LOCK:
        return dict(INSTALL_STATE)


def _update_install_state(**kwargs) -> None:
    with INSTALL_LOCK:
        INSTALL_STATE.update(kwargs)


def find_ndlocr_command() -> Optional[list[str]]:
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


def find_ollama_binary() -> Optional[str]:
    cmd = shutil.which("ollama")
    if cmd:
        return cmd

    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA", "")
        candidates = [
            Path(local_app) / "Programs" / "Ollama" / "ollama.exe",
            Path(r"C:\Program Files\Ollama\ollama.exe"),
        ]
        for c in candidates:
            if c.exists():
                return str(c)
    else:
        for p in ("/opt/homebrew/bin/ollama", "/usr/local/bin/ollama", "/Applications/Ollama.app/Contents/Resources/ollama"):
            if Path(p).exists():
                return p
    return None


def get_ollama_models() -> tuple[bool, list[str]]:
    try:
        res = requests.get(f"{OLLAMA_URL}/api/tags", timeout=2)
        if res.status_code == 200:
            models = [m["name"] for m in res.json().get("models", []) if "name" in m]
            return True, models
    except Exception:
        pass
    return False, []


def ensure_ollama_running() -> tuple[bool, str]:
    ok, _ = get_ollama_models()
    if ok:
        return True, "起動済み"

    exe = find_ollama_binary()
    if not exe:
        return False, "Ollama本体がインストールされていません"

    try:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        subprocess.Popen(
            [exe, "serve"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=flags,
        )
        import time

        for _ in range(15):
            time.sleep(0.5)
            ok, _ = get_ollama_models()
            if ok:
                return True, "起動しました"
        return False, "Ollamaの起動に時間がかかっています"
    except Exception as e:
        return False, f"Ollamaの起動に失敗しました: {e}"


def start_install_task(target: str, model: str = "") -> None:
    with INSTALL_LOCK:
        if INSTALL_STATE["running"]:
            raise HTTPException(status_code=409, detail="現在別のインストールを実行中です。")
        INSTALL_STATE.update(
            {
                "running": True,
                "target": target,
                "detail": model,
                "percent": 5,
                "message": "インストールの準備をしています...",
                "done": False,
                "error": "",
            }
        )

    def worker():
        try:
            if target == "ollama_model":
                if not model or not re.match(r"^[A-Za-z0-9._:/-]+$", model):
                    raise ValueError("不正なモデル名が指定されました。")

                _update_install_state(percent=8, message="Ollama の起動状態を確認しています...")
                ok, msg = ensure_ollama_running()
                if not ok:
                    raise RuntimeError(msg)

                _update_install_state(percent=10, message=f"{model} のダウンロードを開始しています...")
                with requests.post(
                    f"{OLLAMA_URL}/api/pull",
                    json={"model": model, "stream": True},
                    stream=True,
                    timeout=(15, 1800),
                ) as res:
                    if res.status_code != 200:
                        raise RuntimeError(f"Ollama ダウンロードエラー ({res.status_code}): {res.text[:200]}")

                    for raw_line in res.iter_lines(decode_unicode=True):
                        if not raw_line:
                            continue
                        try:
                            data = json.loads(raw_line)
                        except Exception:
                            continue

                        if data.get("error"):
                            raise RuntimeError(str(data["error"]))

                        status_text = data.get("status", "")
                        total = data.get("total", 0) or 0
                        completed = data.get("completed", 0) or 0

                        if total > 0:
                            pct = max(10, min(98, int(completed * 100 / total)))
                            mb_done = completed / (1024 * 1024)
                            mb_tot = total / (1024 * 1024)
                            msg_text = f"ダウンロード中... {mb_done:.0f} MB / {mb_tot:.0f} MB（{pct}%）"
                        else:
                            pct = max(get_install_state()["percent"], 15)
                            msg_text = status_text or "展開・検証しています..."

                        _update_install_state(percent=pct, message=msg_text)

                _update_install_state(
                    running=False,
                    percent=100,
                    message=f"{model} のインストールが完了しました！",
                    done=True,
                    error="",
                )

            elif target == "ndlocr":
                _update_install_state(percent=15, message="CPU用OCR（ndlocr-lite）をインストールしています...")
                cmd = [sys.executable, "-m", "pip", "install", "ndlocr-lite"]
                env = os.environ.copy()
                env["PYTHONIOENCODING"] = "utf-8"

                proc = subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    env=env,
                )
                pct = 20
                last_lines = []
                if proc.stdout:
                    for line in proc.stdout:
                        clean = line.strip()
                        if clean:
                            last_lines.append(clean)
                            last_lines = last_lines[-8:]
                            pct = min(92, pct + 3)
                            _update_install_state(percent=pct, message=f"インストール中... {clean[:65]}")
                rc = proc.wait()
                if rc != 0:
                    err_detail = " / ".join(last_lines[-3:]) or "pip install に失敗しました"
                    raise RuntimeError(
                        f"導入に失敗しました（Python 3.11〜3.13 が推奨です）: {err_detail[:250]}"
                    )
                if find_ndlocr_command() is None:
                    raise RuntimeError("インストールは完了しましたが ndlocr-lite コマンドが見つかりません。")

                _update_install_state(
                    running=False,
                    percent=100,
                    message="CPU用OCR（NDLOCR-Lite）のインストールが完了しました！",
                    done=True,
                    error="",
                )
            else:
                raise ValueError(f"未対応のインストール対象です: {target}")

        except Exception as e:
            _update_install_state(running=False, percent=0, message="", done=False, error=str(e))

    threading.Thread(target=worker, daemon=True).start()


def _to_half_digits(s: str) -> str:
    return s.translate(str.maketrans("０１２３４５６７８９", "0123456789"))


def _to_katakana(s: str) -> str:
    s = unicodedata.normalize("NFKC", (s or "").strip())
    return "".join(chr(ord(c) + 0x60) if "\u3041" <= c <= "\u3096" else c for c in s)


def _normalize_gender_value(val: str) -> str:
    s = (val or "").strip().lower()
    if not s or re.match(r"^(?:未記載|不明|なし|空欄|-|ー|null|none)$", s):
        return "未記載"
    if "男" in s or s in ("m", "male"):
        return "男性"
    if "女" in s or s in ("f", "female"):
        return "女性"
    if "その他" in s or "other" in s:
        return "その他"
    return "未記載"


def _force_single_year_only(structured: dict) -> None:
    """単年度願書の場合に1・2年次の値が入っていれば強制的に空にする"""
    att = structured.get("attendance")
    if isinstance(att, dict):
        for k in ("grade1", "grade2"):
            att[k] = {"attendedDays": 0, "absentDays": 0, "lateCount": 0, "earlyLeaveCount": 0, "reason": ""}

    grades = structured.get("grades")
    if isinstance(grades, list):
        for g in grades:
            if isinstance(g, dict):
                if g.get("grade3") is None:
                    g["grade3"] = g.get("grade1") or g.get("grade2") or g.get("grade")
                g["grade1"] = None
                g["grade2"] = None


def parse_text_to_structured(text: str, doc_type: str = "auto") -> dict:
    norm_text = _to_half_digits(text)
    lines = [line.strip() for line in norm_text.splitlines() if line.strip()]

    def find_after(patterns: list[str]) -> str:
        for line in lines:
            for pat in patterns:
                m = re.search(pat, line)
                if m:
                    val = m.group(1).strip(" :：　")
                    if val:
                        return val
        return ""

    section_stop_re = re.compile(
        r"^(?:受検番号|受験番号|氏名|生徒氏名|ふりがな|フリガナ|性別|生年月日|現住所|住所|"
        r"出身中学校|出身学校|評定|出欠状況|出欠|保護者氏名|保護者|提出日|"
        r"第?[1-3]学年|[1-3]年評定|部活動|部活|クラブ活動|生徒会|取得資格|資格|委員会|"
        r"志望理由|志望動機|志望の動機|推薦理由|出願理由|総合所見|所見|特記事項|行動の記録)"
    )

    def extract_section(label_patterns: list[str]) -> str:
        for idx, line in enumerate(lines):
            for pat in label_patterns:
                m = re.match(rf"^(?:{pat})(?:[:：\s]+(.*))?$", line)
                if m:
                    chunks = []
                    first_val = (m.group(1) or "").strip(" :：　")
                    if first_val:
                        chunks.append(first_val)
                    for next_line in lines[idx + 1 : idx + 6]:
                        if section_stop_re.match(next_line):
                            break
                        chunks.append(next_line)
                    if chunks:
                        return " ".join(chunks).strip()
        return find_after([rf"(?:{p})[:：\s]+(.+)" for p in label_patterns])

    exam_no = find_after([r"(?:受検番号|受験番号)[:：\s]+([A-Za-z0-9\-]+)"])
    raw_name = find_after([r"(?:氏\s*名|生徒氏名)[:：\s]+(.+?)(?:\s+性別|$)"])
    kana = find_after([r"(?:ふりがな|フリガナ)[:：\s]+(.+)"])

    name = raw_name
    m_kana = re.match(r"^(.+?)[（(]([^）)]+)[）)]$", raw_name)
    if m_kana:
        name = m_kana.group(1).strip()
        if not kana:
            kana = m_kana.group(2).strip()
    kana = _to_katakana(kana)

    uncertain_fields = []
    gender_raw = find_after([r"性\s*別[:：\s]*(男性|女性|男子|女子|男|女|その他|未記載)"])
    gender_evidence = f"性別: {gender_raw}" if gender_raw else ""
    gender = _normalize_gender_value(gender_raw)

    if gender == "未記載":
        for line in lines:
            m_circle = re.search(r"[◯○◎●]\s*(男性|女性|男子|女子|男|女)", line)
            if m_circle:
                gender = _normalize_gender_value(m_circle.group(1))
                gender_evidence = m_circle.group(0)
                uncertain_fields.append("studentInfo.gender")
                break

    birth = find_after([r"(?:生年月日)[:：\s]+(.+)"])
    school = find_after([r"(?:出身中学校|出身学校|中学校名|学校名)[:：\s]+(.+)"])
    if not school:
        for line in lines:
            m = re.search(r"([^\s　]+?(?:中学校|義務教育学校|中等教育学校))", line)
            if m:
                school = m.group(1)
                break

    club = extract_section([r"部活動(?:・実績)?", r"部活", r"クラブ活動", r"諸活動"])
    council = extract_section([r"生徒会(?:・資格等?)?", r"取得資格", r"資格・検定", r"委員会"])
    reason = extract_section([r"志望(?:の)?理由", r"志望動機", r"推薦理由", r"出願理由"])
    notes = extract_section([r"総合(?:的な)?所見", r"特記事項", r"所見", r"指導上参考となる諸事項"])

    extra_notes = []
    address = extract_section([r"現住所", r"住所"])
    guardian = find_after([r"(?:保護者氏名|保護者)[:：\s]+(.+)"])
    submit_date = find_after([r"(?:提出日)[:：\s]+(.+)"])
    if address:
        extra_notes.append(f"現住所: {address}")
    if guardian:
        extra_notes.append(f"保護者: {guardian}")
    if submit_date:
        extra_notes.append(f"提出日: {submit_date}")
    if extra_notes:
        notes = (notes + " / " if notes else "") + " / ".join(extra_notes)

    alerts = ["NDLOCR-Lite（CPU）で読み取りました。原本と見比べて内容を確認してください。"]
    if "無遅刻" in norm_text or "無欠席" in norm_text:
        alerts.append("「無遅刻・無欠席」の記載を検出しました（欠席・遅刻は0として反映しています）。")

    attendance = {
        "grade1": {"attendedDays": 0, "absentDays": 0, "lateCount": 0, "earlyLeaveCount": 0, "reason": ""},
        "grade2": {"attendedDays": 0, "absentDays": 0, "lateCount": 0, "earlyLeaveCount": 0, "reason": ""},
        "grade3": {"attendedDays": 0, "absentDays": 0, "lateCount": 0, "earlyLeaveCount": 0, "reason": ""},
    }
    current_att_grade = None
    for line in lines:
        if re.search(r"(?:評定|令和|平成|昭和|年生まれ)", line):
            current_att_grade = None
            continue

        m_grade_line = re.search(r"(?:^|[\s　])(?:第\s*([1-3])\s*学年|([1-3])\s*年(?:次|生)?)(?:[:：\s　]|$)", line)
        if m_grade_line and re.search(r"(?:出席|欠席|遅刻|早退|出欠|理由)", line):
            g_num = m_grade_line.group(1) or m_grade_line.group(2)
            current_att_grade = f"grade{g_num}"
        elif m_grade_line and re.match(r"^(?:第\s*[1-3]\s*学年|[1-3]\s*年(?:次|生)?)\s*$", line):
            g_num = m_grade_line.group(1) or m_grade_line.group(2)
            current_att_grade = f"grade{g_num}"
            continue

        if current_att_grade:
            att = attendance[current_att_grade]
            m_att = re.search(r"出席(?!停止)(?:日数)?[:：\s]*(\d+)", line)
            m_abs = re.search(r"欠席(?:日数)?[:：\s]*(\d+)", line)
            m_late = re.search(r"遅刻[:：\s]*(\d+)", line)
            m_early = re.search(r"早退[:：\s]*(\d+)", line)
            m_rsn = re.search(r"(?:主な理由|欠席理由|理由)[:：\s]+(.+)", line)
            if m_att:
                att["attendedDays"] = int(m_att.group(1))
            if m_abs:
                att["absentDays"] = int(m_abs.group(1))
            if m_late:
                att["lateCount"] = int(m_late.group(1))
            if m_early:
                att["earlyLeaveCount"] = int(m_early.group(1))
            if m_rsn:
                att["reason"] = m_rsn.group(1).strip()

    grade_map = {sub: {"subject": sub, "grade1": None, "grade2": None, "grade3": None} for sub in SUBJECTS}
    aliases = {
        "保健体育": ["保健体育", "保体", "体育"],
        "技術・家庭": ["技術・家庭", "技家", "技術家庭", "技術"],
        "外国語(英語)": ["外国語(英語)", "外国語", "英語"],
    }

    def sub_pattern(sub: str) -> str:
        names = aliases.get(sub, [sub])
        return "(?:" + "|".join(re.escape(n) for n in names) + ")"

    def match_subject_name(token: str) -> Optional[str]:
        t = token.strip()
        for sub in SUBJECTS:
            for nm in aliases.get(sub, [sub]):
                if nm in t or t in nm:
                    if len(t) >= 2:
                        return sub
        return None

    for line in lines:
        for sub in SUBJECTS:
            pat = sub_pattern(sub)
            m3 = re.search(rf"{pat}[^\d\n]{{0,12}}([1-5])[^\d\n]{{1,8}}([1-5])[^\d\n]{{1,8}}([1-5])", line)
            if m3:
                grade_map[sub]["grade1"] = int(m3.group(1))
                grade_map[sub]["grade2"] = int(m3.group(2))
                grade_map[sub]["grade3"] = int(m3.group(3))

    current_grade = None
    for line in lines:
        if re.search(r"(?:令和|平成|昭和|年生まれ|出席|欠席|遅刻|早退)", line):
            continue
        has_sub_or_label = bool(re.search(r"(?:評定|詳定|平定|国語|社会|数学|理科|英語|保体)", line))
        if has_sub_or_label:
            if re.search(r"(?:^|[\s　])(?:第\s*1\s*学年|1\s*年(?:次|生)?)", line):
                current_grade = "grade1"
            elif re.search(r"(?:^|[\s　])(?:第\s*2\s*学年|2\s*年(?:次|生)?)", line):
                current_grade = "grade2"
            elif re.search(r"(?:^|[\s　])(?:第\s*3\s*学年|3\s*年(?:次|生)?)", line):
                current_grade = "grade3"

        if current_grade:
            for sub in SUBJECTS:
                if grade_map[sub][current_grade] is None:
                    pat = sub_pattern(sub)
                    m_single = re.search(rf"{pat}[^\d\n]{{0,4}}([1-5])", line)
                    if m_single:
                        grade_map[sub][current_grade] = int(m_single.group(1))

    has_any_grade = any(any(v[g] is not None for g in ("grade1", "grade2", "grade3")) for v in grade_map.values())
    if not has_any_grade:
        for idx, line in enumerate(lines[:-1]):
            tokens = re.split(r"[\s　|｜]+", line)
            matched_subs = [match_subject_name(tok) for tok in tokens]
            matched_subs = [s for s in matched_subs if s]
            if len(matched_subs) >= 3:
                num_line = lines[idx + 1]
                nums = re.findall(r"\b([1-5])\b", num_line)
                if len(nums) >= 3:
                    for sub, val in zip(matched_subs, nums):
                        if grade_map[sub]["grade3"] is None:
                            grade_map[sub]["grade3"] = int(val)
                    break

    has_any_grade = any(any(v[g] is not None for g in ("grade1", "grade2", "grade3")) for v in grade_map.values())
    if not has_any_grade:
        for sub in SUBJECTS:
            pat = sub_pattern(sub)
            matches = re.findall(rf"{pat}[^\d\n]{{0,4}}([1-5])", norm_text)
            if len(matches) >= 3:
                grade_map[sub]["grade1"] = int(matches[0])
                grade_map[sub]["grade2"] = int(matches[1])
                grade_map[sub]["grade3"] = int(matches[2])
            elif len(matches) == 2:
                grade_map[sub]["grade2"] = int(matches[0])
                grade_map[sub]["grade3"] = int(matches[1])
            elif len(matches) == 1:
                grade_map[sub]["grade3"] = int(matches[0])

    grades = [v for v in grade_map.values() if any(v[g] is not None for g in ("grade1", "grade2", "grade3"))]

    result = {
        "studentInfo": {
            "examNumber": exam_no,
            "name": name,
            "nameKana": kana,
            "gender": gender,
            "genderEvidence": gender_evidence,
            "birthDate": birth,
            "middleSchoolName": school,
        },
        "attendance": attendance,
        "grades": grades,
        "activities": {"clubActivity": club, "studentCouncil": council},
        "remarks": {"recommendationReason": reason, "comprehensiveNotes": notes},
        "uncertainFields": uncertain_fields,
        "reviewAlerts": alerts,
    }
    if doc_type == "application_1year":
        _force_single_year_only(result)
    return result


def run_ndlocr(image_bytes: bytes, ext: str, doc_type: str = "auto") -> dict:
    cmd_base = find_ndlocr_command()
    if not cmd_base:
        raise HTTPException(status_code=503, detail="ndlocr-lite が未導入です。画面上部の「AI自動インストール」から導入できます。")

    safe_ext = ext if ext in (".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff") else ".png"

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
            raise HTTPException(status_code=500, detail=f"NDLOCR-Lite 実行エラー: {err_msg[:400]}")

        txt_files = sorted(out_dir.rglob("*.txt"))
        raw_text = "\n".join(
            f.read_text(encoding="utf-8", errors="replace") for f in txt_files
        ).strip() if txt_files else ""

    return {
        "engine_used": "ndlocr-lite (CPU)",
        "structured": parse_text_to_structured(raw_text, doc_type=doc_type),
        "raw_text": raw_text,
        "server_image_deleted": True,
    }


def _parse_json_with_repair(raw_text: str) -> dict:
    cleaned = raw_text.strip()
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned)
    if m:
        cleaned = m.group(1).strip()

    try:
        return json.loads(cleaned)
    except Exception:
        pass

    idx = cleaned.find("{")
    if idx < 0:
        raise ValueError("JSON形式が見つかりませんでした")

    t = cleaned[idx:]
    last = t.rfind("}")
    if last > 0:
        tail = t[last + 1 :].strip()
        if tail and not tail.startswith(("}", "]")):
            t = t[: last + 1]

    lines = t.splitlines()
    for i in range(len(lines) - 1):
        c = lines[i].rstrip()
        n = lines[i + 1].lstrip()
        if c and n and re.search(r'("|true|false|null|\d|\}|\])$', c) and re.match(r'^("|{|\[)', n) and not c.endswith(","):
            lines[i] = c + ","
    t = "\n".join(lines)
    t = re.sub(r"\}\s*\{", "},{", t)
    t = re.sub(r"\]\s*\[", "],[", t)
    t = re.sub(r",\s*([}\]])", r"\1", t)

    try:
        return json.loads(t)
    except Exception:
        pass

    rep = re.sub(r",\s*$", "", t)
    stack = []
    in_str = False
    esc = False
    for ch in rep:
        if esc:
            esc = False
            continue
        if ch == "\\":
            esc = True
            continue
        if ch == '"':
            in_str = not in_str
            continue
        if not in_str:
            if ch == "{":
                stack.append("}")
            elif ch == "[":
                stack.append("]")
            elif ch in ("}", "]") and stack:
                stack.pop()

    if in_str:
        rep += '"'
    rep = re.sub(r",\s*$", "", rep)
    while stack:
        rep += stack.pop()
    rep = re.sub(r",\s*([}\]])", r"\1", rep)
    return json.loads(rep)


def _build_ollama_prompt(doc_type: str) -> str:
    if doc_type == "report_3years":
        grade_rule = (
            "2. 【1・2・3年すべて読み取る！】この書類は3学年分が記載された調査書です。"
            "第1学年→grade1、第2学年→grade2、第3学年→grade3 に、評定（1〜5）と出欠をすべて漏れなく読み取って入れてください。\n"
        )
        grade_example = '{"subject":"国語","grade1":3,"grade2":4,"grade3":4},{"subject":"数学","grade1":4,"grade2":4,"grade3":5}'
        has_g12_field = '"hasGrade1And2":true,'
    elif doc_type == "application_1year":
        grade_rule = (
            "2. 【3年のみ（単年度）】この書類は入学願書（3年のみ）です。"
            "評定の数字はすべて grade3 に入れ、grade1 と grade2 は必ず null にしてください（出欠も grade1, grade2 は 0）。\n"
        )
        grade_example = '{"subject":"国語","grade1":null,"grade2":null,"grade3":4},{"subject":"数学","grade1":null,"grade2":null,"grade3":3}'
        has_g12_field = '"hasGrade1And2":false,'
    else:
        grade_rule = (
            "2. 【1・2年があるか自動判定！】最初に書類を見て、「1年評定・2年評定・3年評定（または第1学年〜第3学年）」のように"
            "1・2年の欄も存在するなら hasGrade1And2 を true にして 1・2・3年すべて読み取ってください。"
            "逆に「入学願書」のように学年区分がない1行の評定・出欠しか無ければ、必ず hasGrade1And2 を false にして、"
            "評定は grade3 のみに入れ grade1 と grade2 は null にしてください（3年次の値を1・2年にコピー厳禁！）。\n"
        )
        grade_example = '{"subject":"国語","grade1":3,"grade2":4,"grade3":4},{"subject":"数学","grade1":4,"grade2":4,"grade3":5}'
        has_g12_field = '"hasGrade1And2":true,'

    return (
        "日本の高校入試書類（入学願書・調査書・生徒報告書）から文字を正確に読み取り、"
        "JSON形式のみで出力してください。\n\n"
        "【最重要ルール】\n"
        "1. 「志望理由」「推薦理由」欄に文字が書かれている場合は、どんなに字が汚くても薄くても絶対に空欄 \"\" にせず、"
        "読める範囲で一番近い文字を必ずすべて remarks.recommendationReason に書いてください。"
        "自信がなければ uncertainFields に \"remarks.recommendationReason\" を入れてください。\n"
        + grade_rule
        + "3. 【出席日数と欠席日数を取り違えない】出席日数（180〜200日前後）は attendedDays、休んだ「欠席日数」だけを absentDays に入れてください。\n"
        "4. 【出欠理由のコピー禁止】書かれている学年の reason だけに入れ、他の学年の reason は \"\" にしてください。\n"
        "5. フリガナ（nameKana）は記載がある場合のみ【全角カタカナ】、無ければ \"\"。\n"
        "6. 【性別（gender）】絶対に氏名や写真から推測しないでください！明確な根拠があれば genderEvidence に書き、無ければ \"未記載\" にしてください。\n\n"
        "【出力JSON形式】\n"
        "{"
        + has_g12_field
        + '"studentInfo":{"examNumber":"","name":"","nameKana":"","gender":"未記載","genderEvidence":"","birthDate":"","middleSchoolName":""},'
        '"remarks":{"recommendationReason":"","comprehensiveNotes":""},'
        '"activities":{"clubActivity":"","studentCouncil":""},'
        '"attendance":{"grade1":{"attendedDays":0,"absentDays":0,"lateCount":0,"earlyLeaveCount":0,"reason":""},'
        '"grade2":{"attendedDays":0,"absentDays":0,"lateCount":0,"earlyLeaveCount":0,"reason":""},'
        '"grade3":{"attendedDays":0,"absentDays":0,"lateCount":0,"earlyLeaveCount":0,"reason":""}},'
        f'"grades":[{grade_example}],'
        '"uncertainFields":[],"reviewAlerts":[]}\n'
        f"※gradesのsubjectは「{'」「'.join(SUBJECTS)}」から記載のある全教科（最大9教科すべて）を出力してください。"
    )


def run_ollama(image_bytes: bytes, model: str, doc_type: str = "auto") -> dict:
    ok, models = get_ollama_models()
    if not ok:
        ok_start, msg = ensure_ollama_running()
        if not ok_start:
            raise HTTPException(status_code=503, detail=msg)
        ok, models = get_ollama_models()

    if not model:
        preferred = ("qwen3-vl:2b-instruct", "qwen2.5vl:3b", "qwen3-vl", "qwen2.5vl", "glm-ocr", "gemma")
        for pref in preferred:
            matched = [m for m in models if pref in m.lower()]
            if matched:
                model = matched[0]
                break
        if not model and models:
            model = models[0]

    if not model:
        raise HTTPException(status_code=400, detail="Ollama にモデルが入っていません。画面から自動インストールしてください。")

    img_b64 = base64.b64encode(image_bytes).decode("ascii")
    prompt = _build_ollama_prompt(doc_type)

    def post_chat(use_think_false: bool) -> requests.Response:
        payload = {
            "model": model,
            "stream": False,
            "keep_alive": "30m",
            "options": {"temperature": 0.0, "num_ctx": 4096, "num_predict": 2560},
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

    if res.status_code == 404:
        raise HTTPException(status_code=404, detail=f"モデル「{model}」が未導入です。画面上部の「AI自動インストール」から導入してください。")
    if res.status_code != 200:
        raise HTTPException(status_code=500, detail=f"Ollama エラー: {res.text[:300]}")

    msg = res.json().get("message", {})
    content = (msg.get("content") or "").strip() or (msg.get("thinking") or "").strip()
    if not content:
        raise HTTPException(status_code=500, detail="Ollama から空の応答が返されました。")

    try:
        structured = _parse_json_with_repair(content)
    except Exception:
        structured = parse_text_to_structured(content, doc_type=doc_type)

    # 願書（3年のみ）指定、または AI が「1・2年なし」と判定した場合は 1・2年を確実に空にする
    if doc_type == "application_1year" or (doc_type == "auto" and structured.get("hasGrade1And2") is False):
        _force_single_year_only(structured)

    s_info = structured.get("studentInfo")
    if isinstance(s_info, dict):
        if "nameKana" in s_info:
            s_info["nameKana"] = _to_katakana(str(s_info.get("nameKana", "")))

        g_val = _normalize_gender_value(str(s_info.get("gender", "")))
        g_ev = str(s_info.get("genderEvidence", "")).strip()
        if g_val != "未記載":
            valid_ev = bool(g_ev and re.search(r"(?:男|女|その他|M|F|male|female)", g_ev, re.I) and not re.search(r"(?:名前|氏名|推測)", g_ev))
            if not valid_ev:
                s_info["gender"] = "未記載"
                u_list = structured.setdefault("uncertainFields", [])
                if isinstance(u_list, list) and "studentInfo.gender" not in u_list:
                    u_list.append("studentInfo.gender")
            else:
                s_info["gender"] = g_val
        else:
            s_info["gender"] = "未記載"

    return {
        "engine_used": f"ollama ({model})",
        "structured": structured,
        "raw_text": content,
        "server_image_deleted": True,
    }
