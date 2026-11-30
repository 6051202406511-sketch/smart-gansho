window.SmartGansho = window.SmartGansho || {};

window.SmartGansho.Config = {
  SUBJECTS: ['国語', '社会', '数学', '理科', '音楽', '美術', '保健体育', '技術・家庭', '外国語(英語)'],
  KEY_REPORTS: 'smart_gansho_text_reports',
  KEY_GRAD_YM: 'smart_gansho_graduation_ym',
  KEY_SAVE_MODE: 'smart_gansho_save_mode',
  KEY_DARK: 'highschool_ocr_dark_mode',
  KEY_FONT: 'highschool_ocr_font_size',
  API_BASE: window.location.protocol.startsWith('http')
    ? window.location.origin
    : 'http://127.0.0.1:8000',
};

window.SmartGansho.Utils = {
  escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  },
  sanitizeExcelCell(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    const s = String(v ?? '');
    if (s === '') return '';
    return /^[\t\r\n ]*[=+\-@]/.test(s) ? `'${s}` : s;
  },
  extractInt(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, Math.round(v));
    const m = String(v ?? '').match(/\d+/);
    return m ? Math.max(0, Number(m[0])) : 0;
  },
  dataUrlToBlob(dataUrl) {
    const [header, b64] = dataUrl.split(',');
    const mime = (header.match(/:(.*?);/) || [])[1] || 'image/jpeg';
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  },
};
