window.SmartGansho = window.SmartGansho || {};

window.SmartGansho.CryptoVault = (() => {
  function assertCryptoAvailable() {
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error('この画面の開き方では暗号化機能が制限されています。http://127.0.0.1:8000 から開いてください。');
    }
  }

  function bytesToB64(bytes) {
    let bin = '';
    const chunk = 8192;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  async function deriveKey(password, salt, iterations) {
    const enc = new TextEncoder();
    const baseKey = await window.crypto.subtle.importKey(
      'raw',
      enc.encode(password),
      'PBKDF2',
      false,
      ['deriveKey'],
    );
    return window.crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  }

  async function encryptData(obj, password) {
    assertCryptoAvailable();
    if (!password) throw new Error('パスワードを入力してください。');
    const salt = window.crypto.getRandomValues(new Uint8Array(16));
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const iterations = 150000;
    const key = await deriveKey(password, salt, iterations);
    const plain = new TextEncoder().encode(JSON.stringify(obj));
    const cipherBuf = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
    return {
      version: 1,
      alg: 'AES-GCM-256',
      kdf: 'PBKDF2-SHA256',
      iter: iterations,
      salt: bytesToB64(salt),
      iv: bytesToB64(iv),
      ciphertext: bytesToB64(new Uint8Array(cipherBuf)),
    };
  }

  async function decryptData(payload, password) {
    assertCryptoAvailable();
    if (!password) throw new Error('パスワードを入力してください。');
    try {
      const salt = b64ToBytes(payload.salt);
      const iv = b64ToBytes(payload.iv);
      const cipherBytes = b64ToBytes(payload.ciphertext);
      const key = await deriveKey(password, salt, payload.iter || 150000);
      const plainBuf = await window.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipherBytes);
      return JSON.parse(new TextDecoder().decode(plainBuf));
    } catch {
      throw new Error('パスワードが違うか、ファイルが破損しています。');
    }
  }

  return { encryptData, decryptData };
})();

window.SmartGansho.Storage = (() => {
  const { Config } = window.SmartGansho;
  const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

  function toYmd(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function parseYmdLocal(dateStr) {
    const norm = normalizeGradDate(dateStr);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(norm);
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0);
  }

  function getDefaultGradDate() {
    const d = new Date();
    const y = d.getMonth() >= 3 ? d.getFullYear() + 1 : d.getFullYear();
    return `${y}-03-31`;
  }

  function normalizeGradDate(val) {
    const s = String(val || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const m = /^(\d{4})-(\d{2})$/.exec(s);
    if (m) {
      const lastDay = new Date(Number(m[1]), Number(m[2]), 0).getDate();
      return `${m[1]}-${m[2]}-${String(lastDay).padStart(2, '0')}`;
    }
    return '';
  }

  function getWeekdayIndex(dateStr) {
    const d = parseYmdLocal(dateStr);
    return d ? d.getDay() : null;
  }

  function formatDateWithWeekday(dateStr) {
    const d = parseYmdLocal(dateStr);
    if (!d) return '';
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS[d.getDay()]}曜日）`;
  }

  function shiftDateToWeekdayInSameWeek(baseDateStr, targetWeekdayIdx) {
    const d = parseYmdLocal(baseDateStr) || new Date();
    const curIdx = d.getDay();
    const diff = Number(targetWeekdayIdx) - curIdx;
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + diff);
    return toYmd(next);
  }

  function isGradExpired(dateStr) {
    const d = parseYmdLocal(dateStr);
    if (!d) return false;
    const expiry = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0).getTime();
    return Date.now() >= expiry;
  }

  function loadInitialSettings() {
    if (localStorage.getItem(Config.KEY_DARK) === 'true') document.documentElement.classList.add('dark');
    if (localStorage.getItem(Config.KEY_FONT) === 'large') document.documentElement.classList.add('text-large');
    const rawSaved = localStorage.getItem(Config.KEY_GRAD_YM);
    const graduationDate = normalizeGradDate(rawSaved) || getDefaultGradDate();
    return {
      graduationDate,
      saveMode: localStorage.getItem(Config.KEY_SAVE_MODE) || 'mode1',
    };
  }

  function setSaveMode(mode) {
    localStorage.setItem(Config.KEY_SAVE_MODE, mode);
  }

  function loadReports(graduationDate) {
    if (isGradExpired(graduationDate)) {
      localStorage.removeItem(Config.KEY_REPORTS);
      return { reports: [], expiredDeleted: true };
    }
    try {
      const raw = localStorage.getItem(Config.KEY_REPORTS);
      return { reports: raw ? JSON.parse(raw) : [], expiredDeleted: false };
    } catch {
      return { reports: [], expiredDeleted: false };
    }
  }

  function saveTextReports(reports, graduationDate) {
    const normDate = normalizeGradDate(graduationDate) || getDefaultGradDate();
    localStorage.setItem(Config.KEY_GRAD_YM, normDate);
    if (isGradExpired(normDate)) {
      localStorage.removeItem(Config.KEY_REPORTS);
      return { expiredDeleted: reports.length > 0 };
    }
    if (reports.length === 0) {
      localStorage.removeItem(Config.KEY_REPORTS);
      return { expiredDeleted: false };
    }
    try {
      const textOnly = reports.map((r) => ({ ...r, imageDataUrl: '' }));
      localStorage.setItem(Config.KEY_REPORTS, JSON.stringify(textOnly));
    } catch {}
    return { expiredDeleted: false };
  }

  function clearAllReports() {
    localStorage.removeItem(Config.KEY_REPORTS);
  }

  function recalcReport(r) {
    let t1 = 0, t2 = 0, t3 = 0;
    r.grades.forEach((g) => {
      t1 += Number(g.grade1) || 0;
      t2 += Number(g.grade2) || 0;
      t3 += Number(g.grade3) || 0;
    });
    r.totals = { totalGrade1: t1, totalGrade2: t2, totalGrade3: t3, grandTotal: t1 + t2 + t3 };
    const a1 = Number(r.attendance.grade1.absentDays) || 0;
    const a2 = Number(r.attendance.grade2.absentDays) || 0;
    const a3 = Number(r.attendance.grade3.absentDays) || 0;
    r.attendance.totalAbsentDays = a1 + a2 + a3;
    r.attendance.hasAttendanceAlert = r.attendance.totalAbsentDays >= 30 || a3 >= 15;
    return r;
  }

  function detectUncertain(r) {
    const set = new Set(r.uncertainFields || []);
    if (!r.studentInfo.name) set.add('studentInfo.name');
    if (!r.studentInfo.nameKana) set.add('studentInfo.nameKana');
    if (!r.studentInfo.birthDate) set.add('stud
