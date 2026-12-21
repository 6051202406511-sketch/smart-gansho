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

// 60枚以上の大量書類でもメモリがパンクしないよう原本写真をIndexedDBへ退避する
window.SmartGansho.PhotoStore = (() => {
  const DB_NAME = 'SmartGanshoPhotoVault_v1';
  const STORE = 'photos';

  function openDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('IndexedDB非対応')); return; }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function savePhoto(id, dataUrl) {
    if (!id || !dataUrl) return;
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put({ id, dataUrl, savedAt: Date.now() });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      });
    } catch {}
  }

  async function loadPhoto(id) {
    if (!id) return '';
    try {
      const db = await openDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(id);
        req.onsuccess = () => { db.close(); resolve(req.result?.dataUrl || ''); };
        req.onerror = () => { db.close(); resolve(''); };
      });
    } catch {
      return '';
    }
  }

  async function deletePhoto(id) {
    if (!id) return;
    try {
      const db = await openDb();
      await new Promise((resolve) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(id);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); resolve(); };
      });
    } catch {}
  }

  async function clearAllPhotos() {
    try {
      const db = await openDb();
      await new Promise((resolve) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).clear();
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); resolve(); };
      });
    } catch {}
  }

  return { savePhoto, loadPhoto, deletePhoto, clearAllPhotos };
})();

window.SmartGansho.Storage = (() => {
  const { Config, PhotoStore } = window.SmartGansho;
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
      PhotoStore.clearAllPhotos();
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
      PhotoStore.clearAllPhotos();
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
    PhotoStore.clearAllPhotos();
  }

  function recalcReport(r) {
    let t1 = 0, t2 = 0, t3 = 0;
    r.grades.forEach((g) => {
      t1 += Number(g.grade1) || 0;
      t2 += Number(g.grade2) || 0;
      t3 += Number(g.grade3) || 0;
    });
    r.totals = { totalGrade1: t1, totalGrade2: t2, totalGrade3: t3, grandTotal: t1 + t2 + t3 };

    const g1 = r.attendance.grade1 || {};
    const g2 = r.attendance.grade2 || {};
    const g3 = r.attendance.grade3 || {};
    g1.attendedDays = Number(g1.attendedDays) || 0;
    g2.attendedDays = Number(g2.attendedDays) || 0;
    g3.attendedDays = Number(g3.attendedDays) || 0;

    const a1 = Number(g1.absentDays) || 0;
    const a2 = Number(g2.absentDays) || 0;
    const a3 = Number(g3.absentDays) || 0;
    r.attendance.totalAttendedDays = g1.attendedDays + g2.attendedDays + g3.attendedDays;
    r.attendance.totalAbsentDays = a1 + a2 + a3;
    r.attendance.hasAttendanceAlert = r.attendance.totalAbsentDays >= 30 || a3 >= 15;
    return r;
  }

  function detectUncertain(r) {
    const set = new Set(r.uncertainFields || []);
    if (!r.studentInfo.name) set.add('studentInfo.name');
    if (!r.studentInfo.nameKana) set.add('studentInfo.nameKana');
    if (!r.studentInfo.birthDate) set.add('studentInfo.birthDate');
    if (!r.studentInfo.middleSchoolName) set.add('studentInfo.middleSchoolName');
    return set;
  }

  return {
    toYmd,
    getDefaultGradDate,
    normalizeGradDate,
    getWeekdayIndex,
    formatDateWithWeekday,
    shiftDateToWeekdayInSameWeek,
    isGradExpired,
    loadInitialSettings,
    setSaveMode,
    loadReports,
    saveTextReports,
    clearAllReports,
    recalcReport,
    detectUncertain,
  };
})();

window.SmartGansho.Exporter = (() => {
  const { Config, Utils, CryptoVault, Storage } = window.SmartGansho;

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  function crc32(b) {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function escXml(s) {
    return String(s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/&/g, '&amp;')
      .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }
  function colName(idx) {
    let s = '', n = idx + 1;
    while (n > 0) {
      const r = (n - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function measureTextWidth(val) {
    const lines = String(val ?? '').split(/\r?\n/);
    let maxW = 0;
    for (const line of lines) {
      let w = 0;
      for (const ch of line) w += /[\x00-\x7F]/.test(ch) ? 1.1 : 2.15;
      if (w > maxW) maxW = w;
    }
    return maxW;
  }

  function buildStylesXml() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2">' +
        '<font><sz val="11"/><name val="Yu Gothic UI"/></font>' +
        '<font><b/><sz val="11"/><name val="Yu Gothic UI"/></font>' +
      '</fonts>' +
      '<fills count="3">' +
        '<fill><patternFill patternType="none"/></fill>' +
        '<fill><patternFill patternType="gray125"/></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/><bgColor indexed="64"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="2">' +
        '<border><left/><right/><top/><bottom/><diagonal/></border>' +
        '<border>' +
          '<left style="thin"><color rgb="FFCBD5E1"/></left>' +
          '<right style="thin"><color rgb="FFCBD5E1"/></right>' +
          '<top style="thin"><color rgb="FFCBD5E1"/></top>' +
          '<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>' +
          '<diagonal/>' +
        '</border>' +
      '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="4">' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
      '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>';
  }

  function buildSheetXml(rows) {
    const colCount = rows[0] ? rows[0].length : 0;
    const colWidths = [];
    for (let ci = 0; ci < colCount; ci++) {
      let maxW = 8;
      for (let ri = 0; ri < rows.length; ri++) {
        const w = measureTextWidth(rows[ri][ci]);
        if (w > maxW) maxW = w;
      }
      colWidths.push(Math.min(44, Math.max(10, Math.ceil(maxW) + 3)));
    }

    const colsXml = colWidths.length > 0
      ? '<cols>' + colWidths.map((w, ci) => `<col min="${ci + 1}" max="${ci + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>'
      : '';

    const rXml = rows.map((row, ri) => {
      const isHeader = ri === 0;
      let maxLinesInRow = 1;

      const cells = row.map((val, ci) => {
        const ref = colName(ci) + (ri + 1);
        const colW = colWidths[ci] || 14;
        const w = measureTextWidth(val);
        const lineBreaks = String(val ?? '').split(/\r?\n/).length;
        const estLines = Math.max(lineBreaks, Math.ceil(w / Math.max(8, colW - 2)));
        if (estLines > maxLinesInRow) maxLinesInRow = estLines;

        if (!isHeader && typeof val === 'number' && Number.isFinite(val)) {
          return `<c r="${ref}" s="3" t="n"><v>${val}</v></c>`;
        }
        const safe = Utils.sanitizeExcelCell(val);
        const styleIdx = isHeader ? 1 : 2;
        return `<c r="${ref}" s="${styleIdx}" t="inlineStr"><is><t xml:space="preserve">${escXml(safe)}</t></is></c>`;
      }).join('');

      const rowHeight = isHeader
        ? Math.max(28, maxLinesInRow * 18 + 8)
        : Math.min(180, Math.max(22, maxLinesInRow * 18 + 6));
      return `<row r="${ri + 1}" ht="${rowHeight}" customHeight="1">${cells}</row>`;
    }).join('');

    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="22"/>' +
      colsXml +
      `<sheetData>${rXml}</sheetData>` +
      '</worksheet>';
  }

  function buildZipBlob(entries) {
    const enc = new TextEncoder();
    const parts = [], centrals = [];
    let offset = 0;
    entries.forEach(({ name, content }) => {
      const nb = enc.encode(name), db = enc.encode(content), crc = crc32(db);
      const lh = new ArrayBuffer(30 + nb.length), lv = new DataView(lh);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true); lv.setUint16(10, 0, true); lv.setUint16(12, 0x5421, true);
      lv.setUint32(14, crc, true); lv.setUint32(18, db.length, true); lv.setUint32(22, db.length, true);
      lv.setUint16(26, nb.length, true); lv.setUint16(28, 0, true);
      new Uint8Array(lh, 30).set(nb);
      parts.push(new Uint8Array(lh), db);

      const ch = new ArrayBuffer(46 + nb.length), cv = new DataView(ch);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true); cv.setUint16(12, 0, true); cv.setUint16(14, 0x5421, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, db.length, true); cv.setUint32(24, db.length, true);
      cv.setUint16(28, nb.length, true); cv.setUint32(42, offset, true);
      new Uint8Array(ch, 46).set(nb);
      centrals.push(new Uint8Array(ch));
      offset += 30 + nb.length + db.length;
    });
    const cdSize = centrals.reduce((a, b) => a + b.length, 0);
    const eocd = new ArrayBuffer(22), ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
    return new Blob([...parts, ...centrals, new Uint8Array(eocd)], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function exportXlsx(reports) {
    const headers = [
      '確認状態', '受検番号', '氏名', 'フリガナ', '生年月日', '性別', '出身中学校名', '3年内申計', '3年間総合計',
      ...Config.SUBJECTS.flatMap((s) => [`${s}(1年)`, `${s}(2年)`, `${s}(3年)`]),
      '1年出席', '2年出席', '3年出席', '出席合計',
      '1年欠席', '2年欠席', '3年欠席', '欠席合計',
      '部活動', '生徒会', '志望理由', '総合所見',
    ];
    const rows1 = [headers, ...reports.map((r) => [
      r.isConfirmed ? '確認完了' : '未確認', r.studentInfo.examNumber, r.studentInfo.name, r.studentInfo.nameKana,
      r.studentInfo.birthDate, r.studentInfo.gender, r.studentInfo.middleSchoolName, r.totals.totalGrade3, r.totals.grandTotal,
      ...Config.SUBJECTS.flatMap((s) => {
        const g = r.grades.find((x) => x.subject === s);
        return [g?.grade1 ?? '', g?.grade2 ?? '', g?.grade3 ?? ''];
      }),
      r.attendance.grade1.attendedDays || 0, r.attendance.grade2.attendedDays || 0, r.attendance.grade3.attendedDays || 0, r.attendance.totalAttendedDays || 0,
      r.attendance.grade1.absentDays, r.attendance.grade2.absentDays, r.attendance.grade3.absentDays, r.attendance.totalAbsentDays,
      r.activities.clubActivity, r.activities.studentCouncil, r.remarks.recommendationReason, r.remarks.comprehensiveNotes,
    ])];
    const blob = buildZipBlob([
      { name: '[Content_Types].xml', content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
      { name: '_rels/.rels', content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="調査書_名簿一覧" sheetId="1" r:id="rId1"/></sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', content: buildStylesXml() },
      { name: 'xl/worksheets/sheet1.xml', content: buildSheetXml(rows1) },
    ]);
    downloadBlob(blob, `高校入試_調査書名簿_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  function exportCsv(reports) {
    const rows = [
      ['確認状態', '受検番号', '氏名', 'フリガナ', '生年月日', '出身中学校', '3年内申計', '出席計', '欠席計', '志望理由', '総合所見'],
      ...reports.map((r) => [
        r.isConfirmed ? '確認完了' : '未確認', r.studentInfo.examNumber, r.studentInfo.name, r.studentInfo.nameKana,
        r.studentInfo.birthDate, r.studentInfo.middleSchoolName, r.totals.totalGrade3, r.attendance.totalAttendedDays || 0, r.attendance.totalAbsentDays,
        r.remarks.recommendationReason, r.remarks.comprehensiveNotes,
      ]),
    ];
    const csv = '\uFEFF' + rows.map((r) => r.map((c) => `"${String(Utils.sanitizeExcelCell(c)).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `高校入試_調査書名簿_${new Date().toISOString().slice(0, 10)}.csv`);
  }

  function exportJson(reports, graduationDate) {
    const data = {
      exportedAt: new Date().toISOString(),
      graduationDate,
      graduationLabel: Storage.formatDateWithWeekday(graduationDate),
      records: reports.map((r) => ({ ...r, imageDataUrl: undefined })),
    };
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' }), `高校入試_調査書データ_${new Date().toISOString().slice(0, 10)}.json`);
  }

  async function exportEncryptedFile(reports, graduationDate, password) {
    const textOnly = reports.map((r) => ({ ...r, imageDataUrl: '' }));
    const encryptedPayload = await CryptoVault.encryptData({ records: textOnly }, password);
    const wrapper = {
      format: 'smart_gansho_vault_v1',
      graduationDate,
      graduationYm: String(graduationDate || '').slice(0, 7),
      exportedAt: new Date().toISOString(),
      encryptedPayload,
    };
    downloadBlob(
      new Blob([JSON.stringify(wrapper, null, 2)], { type: 'application/json;charset=utf-8' }),
      `スマート願書_暗号化名簿_${new Date().toISOString().slice(0, 10)}.sgansho`,
    );
  }

  return { exportXlsx, exportCsv, exportJson, exportEncryptedFile };
})();
