(() => {
  const SG = window.SmartGansho || {};
  const { Config, Utils, CryptoVault, PhotoStore, Storage, Exporter, MaskEditor, HallucinationGuard } = SG;

  const missingModules = [];
  if (!Config) missingModules.push('config.js');
  if (!Utils) missingModules.push('config.js (Utils)');
  if (!Storage) missingModules.push('storage.js');
  if (!PhotoStore) missingModules.push('storage.js (PhotoStore)');
  if (!Exporter) missingModules.push('storage.js (Exporter)');
  if (!MaskEditor) missingModules.push('mask_editor.js');

  if (missingModules.length > 0) {
    const banner = document.getElementById('step1Banner');
    if (banner) {
      banner.textContent = `【設定エラー】次のファイルが正しく読み込めていません: ${missingModules.join(', ')}。`;
      banner.classList.remove('hidden');
    }
    alert(`JSファイルが読み込めていません:\n${missingModules.join(', ')}`);
    return;
  }

  const missingIds = [];
  function byId(id) {
    const el = document.getElementById(id);
    if (!el && !missingIds.includes(id)) missingIds.push(id);
    return el;
  }
  function onId(id, prop, fn) {
    const el = byId(id);
    if (el) el[prop] = fn;
    return el;
  }

  const initSet = Storage.loadInitialSettings();
  const state = {
    step: 1,
    stagedDocs: [],
    selectedStagedId: null,
    reports: [],
    selectedReportId: null,
    isMaskMode: true,
    zoom: 1,
    filterMode: 'all',
    searchTerm: '',
    graduationDate: initSet.graduationDate || Storage.getDefaultGradDate(),
    saveMode: initSet.saveMode || 'mode1',
    fontScale: localStorage.getItem(Config.KEY_FONT) || 'standard',
    sessionVaultPassword: '',
    vaultInfo: null,
    timerId: null,
    elapsed: 0,
    ocrAbortRequested: false,
    installPollId: null,
    inboxPollId: null,
    qrReceivedCount: 0,
    serverInfo: null,
    cameraStream: null,
    cameraFacing: 'environment',
    cameraDevices: [],
    cameraDeviceIdx: 0,
    cameraRotation: 0,
    cameraShotIds: [],
  };

  function applyFontScale(scale) {
    document.documentElement.classList.remove('text-large', 'text-xlarge');
    if (scale === 'large') document.documentElement.classList.add('text-large');
    if (scale === 'xlarge') document.documentElement.classList.add('text-xlarge');
    localStorage.setItem(Config.KEY_FONT, scale);
  }

  function showToast(msg) {
    const el = byId('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    setTimeout(() => el.classList.remove('show'), 4500);
  }

  function inspectReportSafe(rep) {
    if (HallucinationGuard && typeof HallucinationGuard.inspectReport === 'function') {
      return HallucinationGuard.inspectReport(rep);
    }
    return { uncertainFields: Storage.detectUncertain(rep), fieldKinds: {}, warnings: [] };
  }

  function renderGraduationControls() {
    const dateInput = document.getElementById('graduationDate');
    const wkSelect = document.getElementById('graduationWeekdaySelect');
    const wkLabel = document.getElementById('graduationWeekdayLabel');
    if (dateInput) dateInput.value = state.graduationDate;

    const wkIdx = Storage.getWeekdayIndex ? Storage.getWeekdayIndex(state.graduationDate) : null;
    if (wkSelect && wkIdx !== null) wkSelect.value = String(wkIdx);
    const formatted = Storage.formatDateWithWeekday ? Storage.formatDateWithWeekday(state.graduationDate) : state.graduationDate;
    const expired = Storage.isGradExpired(state.graduationDate);

    if (wkLabel) {
      wkLabel.textContent = formatted
        ? `選択中：${formatted} まで保持${expired ? '（期限超過：自動削除対象）' : ''}`
        : '';
      wkLabel.style.color = expired ? 'var(--danger)' : 'var(--primary)';
    }

    // Step 1 にも「基準日が過去になっている」安全警告を出す
    const gradWarn = document.getElementById('step1GradWarn');
    if (gradWarn) {
      if (expired) {
        gradWarn.textContent =
          `⚠ 【重要】現在「削除基準日」が過去（${formatted}）になっているため、読み取っても即自動削除されます！` +
          `「③ 名簿保存して終了」タブで基準日を未来の日付に戻してから読み取りを行ってください。`;
        gradWarn.classList.remove('hidden');
      } else {
        gradWarn.classList.add('hidden');
      }
    }
  }

  function renderHeader() {
    const darkBtn = byId('btnDarkMode');
    if (darkBtn) darkBtn.textContent = document.documentElement.classList.contains('dark') ? 'ライトモード' : 'ダークモード';
    const fontLabels = { standard: '標準', large: '大きめ', xlarge: '特大' };
    const fontBtn = byId('btnFontSize');
    if (fontBtn) fontBtn.textContent = `文字サイズ: ${fontLabels[state.fontScale] || '標準'}`;

    const total = state.reports.length;
    const confirmed = state.reports.filter((r) => r.isConfirmed).length;
    const pct = total === 0 ? 0 : Math.round((confirmed / total) * 100);

    [1, 2, 3].forEach((n) => {
      const btn = byId('stepBtn' + n);
      if (!btn) return;
      btn.classList.remove('active', 'done');
      if (state.step === n) btn.classList.add('active');
      else if (n === 1 && total > 0) btn.classList.add('done');
      else if (n === 2 && total > 0 && confirmed === total) btn.classList.add('done');
    });

    const b1 = byId('stepBadge1');
    if (b1) b1.textContent = state.stagedDocs.length > 0 ? `${state.stagedDocs.length}件待機` : (total > 0 ? '✓ 完了' : '準備');
    const b2 = byId('stepBadge2');
    if (b2) b2.textContent = `${confirmed}/${total}名`;
    const bar = byId('overallBar');
    if (bar) bar.style.width = `${pct}%`;
    const pctEl = byId('overallPercent');
    if (pctEl) pctEl.textContent = `達成率 ${pct}%`;
    const txtEl = byId('overallText');
    if (txtEl) {
      txtEl.textContent = total === 0
        ? `現在の状態：書類待ち（待機 ${state.stagedDocs.length}件）`
        : `全体の確認進捗： ${total}名中 ${confirmed}名 確認完了（残り ${total - confirmed}名）`;
    }

    const v1 = byId('viewStep1');
    const v2 = byId('viewStep2');
    const v3 = byId('viewStep3');
    if (v1) v1.classList.toggle('hidden', state.step !== 1);
    if (v2) v2.classList.toggle('hidden', state.step !== 2);
    if (v3) v3.classList.toggle('hidden', state.step !== 3);
  }

  function updateApprovalState() {
    const chks = Array.from(document.querySelectorAll('.approval-chk'));
    const ok = chks.every((c) => c.checked);
    const btn = byId('btnStartOcr');
    if (btn) btn.disabled = !ok || state.stagedDocs.length === 0;
  }

  function renderStep1() {
    renderGraduationControls();
    const go2 = byId('btnGoStep2From1');
    if (go2) {
      go2.classList.toggle('hidden', state.reports.length === 0);
      go2.textContent = `確認画面へ進む（${state.reports.length}名） →`;
    }

    const resumeVault1 = document.getElementById('btnResumeVaultFrom1');
    if (resumeVault1) resumeVault1.classList.toggle('hidden', !(state.vaultInfo && state.vaultInfo.exists));

    const area = byId('stagingArea');
    if (!area) return;
    area.classList.toggle('hidden', state.stagedDocs.length === 0);
    if (state.stagedDocs.length === 0) return;

    const stTitle = byId('stagedTitle');
    if (stTitle) stTitle.textContent = `読み取り前の準備・黒塗りマスキング（${state.stagedDocs.length}件）`;
    const btnOcr = byId('btnStartOcr');
    if (btnOcr) btnOcr.textContent = `読み取り開始（${state.stagedDocs.length}件）`;
    updateApprovalState();

    const listEl = byId('stagedList');
    if (listEl) {
      listEl.innerHTML = '';
      state.stagedDocs.forEach((doc, idx) => {
        const div = document.createElement('div');
        div.className = 'list-item' + (doc.id === state.selectedStagedId ? ' selected' : '');
        div.innerHTML = `<div style="min-width:0; flex:1;"><strong>${idx + 1}. ${Utils.escapeHtml(doc.fileName)}</strong><div style="font-size:0.84rem; color:var(--muted);">黒塗り: ${doc.redactions.length}か所</div></div>`;
        const del = document.createElement('button');
        del.type = 'button'; del.className = 'btn'; del.textContent = '削除';
        del.onclick = (e) => {
          e.stopPropagation();
          state.stagedDocs = state.stagedDocs.filter((d) => d.id !== doc.id);
          if (state.selectedStagedId === doc.id) state.selectedStagedId = state.stagedDocs[0]?.id || null;
          renderAll();
        };
        div.onclick = () => { state.selectedStagedId = doc.id; renderStep1(); };
        div.appendChild(del);
        listEl.appendChild(div);
      });
    }

    const cur = state.stagedDocs.find((d) => d.id === state.selectedStagedId) || state.stagedDocs[0];
    const previewImg = byId('maskPreviewImg');
    if (previewImg) previewImg.src = cur.rawDataUrl;
    const layer = byId('maskBoxesLayer');
    if (layer) {
      layer.innerHTML = '';
      cur.redactions.forEach((rect) => {
        const b = document.createElement('div');
        b.className = 'mask-rect';
        b.style.left = `${rect.x * 100}%`;
        b.style.top = `${rect.y * 100}%`;
        b.style.width = `${rect.width * 100}%`;
        b.style.height = `${rect.height * 100}%`;
        layer.appendChild(b);
      });
    }
    const togBtn = byId('btnToggleMask');
    if (togBtn) togBtn.textContent = `黒塗りで隠す ${state.isMaskMode ? '（入）' : '（切）'}`;
    const surface = byId('maskSurface');
    if (surface) surface.style.cursor = state.isMaskMode ? 'crosshair' : 'default';
  }

  function applyVerifyZoomStyle() {
    const vImg = document.getElementById('verifyImage');
    const lbl = document.getElementById('zoomPercentLabel');
    const pct = Math.round(state.zoom * 100);
    if (lbl) lbl.textContent = `${pct}%`;
    if (!vImg) return;

    if (state.zoom === 1) {
      vImg.style.width = '100%';
      vImg.style.maxWidth = '100%';
    } else {
      vImg.style.maxWidth = 'none';
      vImg.style.width = `${pct}%`;
    }
  }

  function rotateDataUrl90(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const cv = document.createElement('canvas');
        cv.width = img.height;
        cv.height = img.width;
        const ctx = cv.getContext('2d');
        ctx.translate(cv.width / 2, cv.height / 2);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(img, -img.width / 2, -img.height / 2);
        resolve(cv.toDataURL('image/jpeg', 0.92));
      };
      img.onerror = () => reject(new Error('回転に失敗しました'));
      img.src = dataUrl;
    });
  }

  function refreshStep2Warnings(rep) {
    const { uncertainFields, fieldKinds, warnings } = inspectReportSafe(rep);
    const alertBox = byId('reviewAlertBox');
    const aiAlerts = [...(rep.reviewAlerts || [])];

    const warnCount = warnings.filter((w) => w.kind === 'warn').length;
    const uncertainCount = warnings.filter((w) => w.kind === 'uncertain').length;
    const emptyCount = warnings.filter((w) => w.kind === 'empty').length;

    if (alertBox) {
      if (warnings.length > 0 || uncertainFields.size > 0 || aiAlerts.length > 0) {
        alertBox.classList.remove('hidden');
        const itemsHtml = warnings.map((w) => {
          const suspectBadges = (w.suspects || []).map((ch) => (
            `<span style="display:inline-block; margin-left:6px; padding:0 8px; background:#fff; color:#dc2626; border:2px solid #dc2626; border-radius:6px; font-size:1.25rem; font-weight:900; vertical-align:middle;">${Utils.escapeHtml(ch)}</span>`
          )).join('');
          const prefix = w.kind === 'empty' ? '[未記入] ' : (w.kind === 'uncertain' ? '[不安です] ' : '[要注意] ');
          return `<li style="margin-bottom:4px;"><strong>${prefix}</strong>${Utils.escapeHtml(w.message)}${suspectBadges}</li>`;
        });
        aiAlerts.forEach((a) => itemsHtml.push(`<li>${Utils.escapeHtml(a)}</li>`));

        alertBox.innerHTML =
          `<strong>⚠ 確認が必要な項目があります（要注意 ${warnCount}件 / 不安 ${uncertainCount}件 / 未記入 ${emptyCount}件）</strong>` +
          `<div style="font-size:0.88rem; margin-top:2px;">黄色く表示された項目は、左側の原本画像と見比べて確認してください。</div>` +
          (itemsHtml.length ? `<ul style="margin:6px 0 0 18px; padding:0;">${itemsHtml.join('')}</ul>` : '');
      } else {
        alertBox.classList.add('hidden');
      }
    }

    document.querySelectorAll('#viewStep2 .field[data-f]').forEach((el) => {
      const key = el.getAttribute('data-f');
      const isW = uncertainFields.has(key);
      el.classList.toggle('warn', isW);
      const lbl = el.querySelector('label');
      if (!lbl) return;
      const oldTag = lbl.querySelector('.warn-tag');
      if (oldTag) oldTag.remove();
      if (isW) {
        const sp = document.createElement('span');
        sp.className = 'warn-tag';
        const matchWarn = warnings.find((w) => w.field === key && w.suspects && w.suspects.length > 0);
        if (matchWarn) sp.textContent = `⚠ 要注意（怪しい文字: ${matchWarn.suspects.join(' ')}）`;
        else if (fieldKinds[key] === 'empty') sp.textContent = '⚠ 未記入（原本確認）';
        else if (fieldKinds[key] === 'uncertain') sp.textContent = '⚠ 不安です（原本確認）';
        else sp.textContent = '⚠ 要注意（おかしな言葉・誤読確認）';
        lbl.appendChild(sp);
      }
    });

    document.querySelectorAll('#attendanceBody tr[data-att-grade]').forEach((tr) => {
      const gk = tr.getAttribute('data-att-grade');
      const isAttWarn = uncertainFields.has(`attendance.${gk}`) || uncertainFields.has('attendance');
      tr.style.background = isAttWarn ? 'var(--warn-bg)' : '';
      const rsnInput = tr.querySelector('input[type="text"]');
      if (rsnInput) {
        rsnInput.style.background = isAttWarn ? 'var(--warn-bg)' : '';
        rsnInput.style.borderColor = isAttWarn ? 'var(--warn-border)' : '';
      }
    });

    const grBody = document.getElementById('gradesBody');
    const grWrap = grBody && grBody.closest('div');
    const isGradeWarn = uncertainFields.has('grades');
    if (grWrap) {
      grWrap.style.border = isGradeWarn ? '2px solid var(--warn-border)' : '';
      grWrap.style.background = isGradeWarn ? 'var(--warn-bg)' : '';
      grWrap.style.borderRadius = isGradeWarn ? '8px' : '';
      grWrap.style.padding = isGradeWarn ? '4px' : '';
    }
    const grBadge = document.getElementById('gradeTotalBadge');
    if (grBadge) {
      const baseText = `3年計: ${rep.totals.totalGrade3}/45 ・ 総合計: ${rep.totals.grandTotal}/135`;
      if (isGradeWarn) {
        const gLabel = fieldKinds.grades === 'empty' ? '⚠ 未記入' : (fieldKinds.grades === 'uncertain' ? '⚠ 不安・抜けあり' : '⚠ 要注意');
        grBadge.innerHTML = `${Utils.escapeHtml(baseText)} <span class="warn-tag">${gLabel}</span>`;
      } else {
        grBadge.textContent = baseText;
      }
    }
  }

  function updateAttendanceBadge(rep) {
    const absentBadge = byId('absentTotalBadge');
    if (absentBadge) {
      absentBadge.textContent = `出席計: ${rep.attendance.totalAttendedDays || 0}日 / 欠席計: ${rep.attendance.totalAbsentDays}日`;
    }
  }

  async function showVerifyPhotoForReport(rep) {
    const vImg = byId('verifyImage');
    const noImg = byId('verifyNoImage');
    if (!vImg || !noImg) return;

    const targetId = rep.id;
    let photoUrl = rep.imageDataUrl || '';
    if (!photoUrl) {
      photoUrl = await PhotoStore.loadPhoto(targetId);
    }
    if (state.selectedReportId !== targetId) return;

    if (photoUrl) {
      vImg.src = photoUrl;
      vImg.classList.remove('hidden');
      noImg.classList.add('hidden');
      applyVerifyZoomStyle();
    } else {
      vImg.src = '';
      vImg.classList.add('hidden');
      noImg.classList.remove('hidden');
    }
  }

  function renderStep2() {
    const empty = state.reports.length === 0;
    const s2e = byId('step2Empty');
    const s2c = byId('step2Content');
    if (s2e) s2e.classList.toggle('hidden', !empty);
    if (s2c) s2c.classList.toggle('hidden', empty);
    if (empty) return;

    const tabsEl = byId('reportTabs');
    if (tabsEl) {
      tabsEl.innerHTML = '';
      state.reports.forEach((r, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn' + (r.id === state.selectedReportId ? ' btn-primary' : '');
        b.textContent = `${i + 1}. ${r.studentInfo.name || r.fileName} ${r.isConfirmed ? '✓' : '⚠'}`;
        b.onclick = () => { state.selectedReportId = r.id; state.zoom = 1; renderStep2(); };
        tabsEl.appendChild(b);
      });
    }

    const rep = state.reports.find((r) => r.id === state.selectedReportId) || state.reports[0];
    state.selectedReportId = rep.id;

    const vTitle = byId('verifyTitle');
    if (vTitle) vTitle.textContent = `読み取り内容の確認・修正（${rep.isConfirmed ? '確認完了' : '未確認'}）`;

    showVerifyPhotoForReport(rep);

    const emptyHint = '未記入（読み取れなかった場合は原本を見て入力）';
    ['f_name', 'f_nameKana', 'f_birthDate', 'f_middleSchoolName', 'f_examNumber', 'f_club', 'f_council', 'f_reason', 'f_notes']
      .forEach((id) => {
        const el = byId(id);
        if (el) el.placeholder = emptyHint;
      });

    const setVal = (id, v) => { const el = byId(id); if (el) el.value = v; };
    setVal('f_name', rep.studentInfo.name || '');
    setVal('f_nameKana', rep.studentInfo.nameKana || '');
    setVal('f_birthDate', rep.studentInfo.birthDate || '');
    setVal('f_middleSchoolName', rep.studentInfo.middleSchoolName || '');
    setVal('f_examNumber', rep.studentInfo.examNumber || '');
    setVal('f_gender', normalizeGender(rep.studentInfo.gender));
    setVal('f_club', rep.activities.clubActivity || '');
    setVal('f_council', rep.activities.studentCouncil || '');
    setVal('f_reason', rep.remarks.recommendationReason || '');
    setVal('f_notes', rep.remarks.comprehensiveNotes || '');

    const rawDetails = document.getElementById('rawOcrDetails');
    const rawPre = document.getElementById('rawOcrPre');
    if (rawDetails && rawPre) {
      if (rep.rawOcrText) {
        rawDetails.classList.remove('hidden');
        rawPre.textContent = rep.rawOcrText;
      } else {
        rawDetails.classList.add('hidden');
      }
    }

    const attBody = byId('attendanceBody');
    if (attBody) {
      attBody.innerHTML = '';
      const gradeKeys = ['grade1', 'grade2', 'grade3'];
      [['grade1', '1年'], ['grade2', '2年'], ['grade3', '3年']].forEach(([gk, label], idx) => {
        const g = rep.attendance[gk];
        const tr = document.createElement('tr');
        tr.setAttribute('data-att-grade', gk);
        tr.innerHTML = `<td><strong>${label}</strong></td>
          <td><input type="number" min="0" class="num-in" value="${g.attendedDays || 0}"></td>
          <td><input type="number" min="0" class="num-in" value="${g.absentDays}"></td>
          <td><input type="number" min="0" class="num-in" value="${g.lateCount}"></td>
          <td><input type="number" min="0" class="num-in" value="${g.earlyLeaveCount}"></td>
          <td><div style="display:flex; gap:4px; align-items:center;"><input type="text" style="flex:1; min-width:100px;" value="${Utils.escapeHtml(g.reason)}"></div></td>`;
        const ins = tr.querySelectorAll('input');
        ins[0].oninput = () => {
          g.attendedDays = Number(ins[0].value) || 0;
          Storage.recalcReport(rep);
          updateAttendanceBadge(rep);
          refreshStep2Warnings(rep);
          persistReports();
        };
        ins[1].oninput = () => {
          g.absentDays = Number(ins[1].value) || 0;
          Storage.recalcReport(rep);
          updateAttendanceBadge(rep);
          refreshStep2Warnings(rep);
          persistReports();
        };
        ins[2].oninput = () => { g.lateCount = Number(ins[2].value) || 0; refreshStep2Warnings(rep); persistReports(); };
        ins[3].oninput = () => { g.earlyLeaveCount = Number(ins[3].value) || 0; refreshStep2Warnings(rep); persistReports(); };
        ins[4].oninput = () => { g.reason = ins[4].value; refreshStep2Warnings(rep); persistReports(); };

        const reasonBox = ins[4].parentElement;
        const btnSwapAtt = document.createElement('button');
        btnSwapAtt.type = 'button'; btnSwapAtt.className = 'btn'; btnSwapAtt.style.padding = '4px 8px';
        btnSwapAtt.title = `${label}の出席日数と欠席日数を入れ替え`; btnSwapAtt.textContent = '⇄';
        btnSwapAtt.onclick = () => {
          const tmp = Number(g.attendedDays) || 0;
          g.attendedDays = Number(g.absentDays) || 0;
          g.absentDays = tmp;
          Storage.recalcReport(rep);
          persistReports();
          renderStep2();
          showToast(`${label}の出席日数と欠席日数を入れ替えました。`);
        };
        reasonBox.appendChild(btnSwapAtt);

        if (idx > 0) {
          const btnUp = document.createElement('button');
          btnUp.type = 'button'; btnUp.className = 'btn'; btnUp.style.padding = '4px 8px';
          btnUp.title = `${idx}年次の理由と入れ替え`; btnUp.textContent = '↑';
          btnUp.onclick = () => {
            const prevKey = gradeKeys[idx - 1];
            const tmp = rep.attendance[prevKey].reason;
            rep.attendance[prevKey].reason = rep.attendance[gk].reason;
            rep.attendance[gk].reason = tmp;
            persistReports();
            renderStep2();
            showToast(`${label} と ${idx}年 の理由を入れ替えました。`);
          };
          reasonBox.appendChild(btnUp);
        }
        if (idx < 2) {
          const btnDown = document.createElement('button');
          btnDown.type = 'button'; btnDown.className = 'btn'; btnDown.style.padding = '4px 8px';
          btnDown.title = `${idx + 2}年次の理由と入れ替え`; btnDown.textContent = '↓';
          btnDown.onclick = () => {
            const nextKey = gradeKeys[idx + 1];
            const tmp = rep.attendance[nextKey].reason;
            rep.attendance[nextKey].reason = rep.attendance[gk].reason;
            rep.attendance[gk].reason = tmp;
            persistReports();
            renderStep2();
            showToast(`${label} と ${idx + 2}年 の理由を入れ替えました。`);
          };
          reasonBox.appendChild(btnDown);
        }

        const btnClearRsn = document.createElement('button');
        btnClearRsn.type = 'button'; btnClearRsn.className = 'btn'; btnClearRsn.style.padding = '4px 8px';
        btnClearRsn.title = `${label}の理由を消す`; btnClearRsn.textContent = '×';
        btnClearRsn.onclick = () => {
          rep.attendance[gk].reason = '';
          persistReports();
          renderStep2();
          showToast(`${label}の欠席理由を消去しました。`);
        };
        reasonBox.appendChild(btnClearRsn);

        attBody.appendChild(tr);
      });
    }
    updateAttendanceBadge(rep);

    const grBody = byId('gradesBody');
    if (grBody) {
      grBody.innerHTML = '';
      rep.grades.forEach((sub) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td>${Utils.escapeHtml(sub.subject)}</td>
          <td><input type="number" min="1" max="5" class="num-in" value="${sub.grade1 ?? ''}"></td>
          <td><input type="number" min="1" max="5" class="num-in" value="${sub.grade2 ?? ''}"></td>
          <td><input type="number" min="1" max="5" class="num-in" value="${sub.grade3 ?? ''}"></td>`;
        const ins = tr.querySelectorAll('input');
        ['grade1', 'grade2', 'grade3'].forEach((k, idx) => {
          ins[idx].oninput = () => {
            const v = ins[idx].value;
            sub[k] = v === '' ? null : Math.min(5, Math.max(1, Math.round(Number(v))));
            Storage.recalcReport(rep);
            refreshStep2Warnings(rep);
            persistReports();
          };
        });
        grBody.appendChild(tr);
      });
    }

    refreshStep2Warnings(rep);
  }

  function renderSaveModePanel() {
    document.querySelectorAll('input[name="saveMode"]').forEach((r) => {
      r.checked = r.value === state.saveMode;
    });
    const m1 = document.getElementById('mode1Panel');
    const m2 = document.getElementById('mode2Panel');
    if (m1) m1.classList.toggle('hidden', state.saveMode !== 'mode1');
    if (m2) m2.classList.toggle('hidden', state.saveMode !== 'mode2');

    const pathEl = document.getElementById('vaultPathText');
    const stEl = document.getElementById('vaultStatusText');
    if (pathEl && stEl) {
      if (state.vaultInfo) {
        pathEl.textContent = state.vaultInfo.path;
        const autoNote = state.sessionVaultPassword ? ' / 自動暗号化保存 ON（合言葉セット済み）' : '';
        stEl.textContent = state.vaultInfo.exists
          ? `保存済みデータあり（${(state.vaultInfo.sizeBytes / 1024).toFixed(1)} KB / 更新: ${state.vaultInfo.updatedAt}）${autoNote}`
          : `保存ファイルはまだありません${autoNote}`;
      } else {
        pathEl.textContent = '（start_windows.bat 等でローカルサーバーを起動すると使えます）';
        stEl.textContent = 'サーバー未接続';
      }
    }
  }

  function renderStep3() {
    const total = state.reports.length;
    const confirmed = state.reports.filter((r) => r.isConfirmed).length;
    const expSum = byId('exportSummary');
    if (expSum) expSum.textContent = `登録 ${total}名（確認完了 ${confirmed}名）· 数式インジェクション対策済みで出力`;
    renderSaveModePanel();
    renderGraduationControls();

    const q = state.searchTerm.trim().toLowerCase();
    const list = state.reports.filter((r) => {
      const hit = !q || [r.studentInfo.name, r.studentInfo.nameKana, r.studentInfo.middleSchoolName, r.studentInfo.examNumber]
        .some((s) => (s || '').toLowerCase().includes(q));
      if (!hit) return false;
      if (state.filterMode === 'confirmed') return r.isConfirmed;
      if (state.filterMode === 'needs_check') return !r.isConfirmed && inspectReportSafe(r).warnings.some((w) => w.kind !== 'empty');
      return true;
    });

    const tbody = byId('exportTableBody');
    if (!tbody) return;
    tbody.innerHTML = '';
    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:24px; color:var(--muted);">該当する生徒データがありません</td></tr>';
      return;
    }

    list.forEach((r) => {
      const tr = document.createElement('tr');
      const { warnings } = inspectReportSafe(r);
      const hasWarn = warnings.some((w) => w.kind === 'warn');
      const hasUncertain = warnings.some((w) => w.kind === 'uncertain');
      const status = r.isConfirmed ? '<span style="color:var(--success);font-weight:700;">✓ 確認完了</span>'
        : (hasWarn ? '<span style="color:var(--warn);font-weight:700;">⚠ 要注意</span>'
          : (hasUncertain ? '<span style="color:var(--warn);font-weight:700;">⚠ 不安あり</span>' : '未確認'));
      tr.innerHTML = `<td>${status}</td>
        <td>${Utils.escapeHtml(r.studentInfo.examNumber || '-')}</td>
        <td><strong>${Utils.escapeHtml(r.studentInfo.name || '未入力')}</strong><div style="font-size:0.84rem;color:var(--muted);">${Utils.escapeHtml(r.studentInfo.nameKana || '')}</div></td>
        <td>${Utils.escapeHtml(r.studentInfo.middleSchoolName || '未入力')}</td>
        <td>${r.totals.totalGrade3} / 45</td>
        <td>出${r.attendance.totalAttendedDays || 0} / 欠${r.attendance.totalAbsentDays}日</td>
        <td></td>`;
      const ops = tr.lastElementChild;
      const editBtn = document.createElement('button');
      editBtn.type = 'button'; editBtn.className = 'btn'; editBtn.textContent = '原本確認';
      editBtn.onclick = () => { state.selectedReportId = r.id; state.step = 2; renderAll(); };
      const delBtn = document.createElement('button');
      delBtn.type = 'button'; delBtn.className = 'btn'; delBtn.style.marginLeft = '6px'; delBtn.textContent = '削除';
      delBtn.onclick = async () => {
        state.reports = state.reports.filter((x) => x.id !== r.id);
        await PhotoStore.deletePhoto(r.id);
        persistReports();
        renderAll();
      };
      ops.appendChild(editBtn); ops.appendChild(delBtn);
      tbody.appendChild(tr);
    });
  }

  function renderAll() {
    renderHeader();
    if (state.step === 1) renderStep1();
    if (state.step === 2) renderStep2();
    if (state.step === 3) renderStep3();
  }

  async function pollInboxOnce() {
    try {
      const res = await fetch(`${Config.API_BASE}/api/inbox/poll?stagedCount=${state.stagedDocs.length}`);
      if (!res.ok) return;
      const json = await res.json();
      const items = json.items || [];
      const revokedIds = json.revokedIds || [];
      let changed = false;

      if (revokedIds.length > 0) {
        const before = state.stagedDocs.length;
        state.stagedDocs = state.stagedDocs.filter((d) => !revokedIds.includes(d.id));
        if (state.stagedDocs.length < before) {
          if (!state.stagedDocs.some((d) => d.id === state.selectedStagedId)) {
            state.selectedStagedId = state.stagedDocs[0]?.id || null;
          }
          state.qrReceivedCount = Math.max(0, state.qrReceivedCount - (before - state.stagedDocs.length));
          showToast('📱 スマホ側で直前の1枚が取り消されました。');
          changed = true;
        }
      }

      if (items.length > 0) {
        items.forEach((it) => {
          state.stagedDocs.push({
            id: it.id,
            fileName: it.fileName,
            rawDataUrl: it.dataUrl,
            redactions: [],
          });
          if (!state.selectedStagedId) state.selectedStagedId = it.id;
        });
        state.qrReceivedCount += items.length;
        showToast(`📱 スマホから ${items.length}枚 の書類を受信しました！`);
        changed = true;
      }

      const stEl = document.getElementById('qrReceivedStatus');
      if (stEl) {
        stEl.textContent = state.qrReceivedCount > 0
          ? `✓ スマホから ${state.qrReceivedCount}枚 受信済み（「読み取り前の準備」に追加されました）`
          : '受信待機中...（スマホから送ると自動で「読み取り前の準備」に追加されます）';
      }
      if (changed) renderAll();
    } catch {}
  }

  function startInboxPolling() {
    if (state.inboxPollId) return;
    state.inboxPollId = setInterval(pollInboxOnce, 2000);
  }

  (function initVerifyDragPan() {
    const box = document.getElementById('verifyImgBox');
    if (!box) return;
    let dragging = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    box.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      origLeft = box.scrollLeft;
      origTop = box.scrollTop;
      box.setPointerCapture(e.pointerId);
    });
    box.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      box.scrollLeft = origLeft - (e.clientX - startX);
      box.scrollTop = origTop - (e.clientY - startY);
    });
    const endDrag = () => { dragging = false; };
    box.addEventListener('pointerup', endDrag);
    box.addEventListener('pointercancel', endDrag);
  })();

  function updateCameraPreviewTransform() {
    const video = byId('cameraVideo');
    const rotBtn = byId('btnRotateCamera');
    if (rotBtn) rotBtn.textContent = `↻ 向きを合わせる (${state.cameraRotation}°)`;
    if (video) {
      const scale = (state.cameraRotation === 90 || state.cameraRotation === 270) ? 0.72 : 1;
      video.style.transform = `rotate(${state.cameraRotation}deg) scale(${scale})`;
    }
  }

  function updateCameraButtons() {
    const cc = byId('cameraCapturedCount');
    if (cc) cc.textContent = `今回の撮影：${state.cameraShotIds.length}枚`;
    const undoBtn = byId('btnUndoCameraShot');
    if (undoBtn) undoBtn.disabled = state.cameraShotIds.length === 0;
  }

  function stopCamera() {
    if (state.cameraStream) {
      state.cameraStream.getTracks().forEach((t) => t.stop());
      state.cameraStream = null;
    }
    const video = document.getElementById('cameraVideo');
    if (video) video.srcObject = null;
  }

  async function startCamera(useDeviceId = false) {
    stopCamera();
    const errBox = byId('cameraErrorBox');
    const errText = byId('cameraErrorText');
    const captureBtn = byId('btnCapturePhoto');
    if (errBox) errBox.classList.add('hidden');
    if (captureBtn) captureBtn.disabled = true;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (errText) errText.textContent = 'この接続方法ではブラウザ内のライブカメラが使えません（下のボタンから取り込めます）。';
      if (errBox) errBox.classList.remove('hidden');
      return;
    }

    try {
      const videoConstraint = useDeviceId && state.cameraDevices[state.cameraDeviceIdx]
        ? { deviceId: { exact: state.cameraDevices[state.cameraDeviceIdx].deviceId }, width: { ideal: 2560 }, height: { ideal: 1440 } }
        : { facingMode: { ideal: state.cameraFacing }, width: { ideal: 2560 }, height: { ideal: 1440 } };

      const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
      state.cameraStream = stream;

      const video = byId('cameraVideo');
      if (video) {
        video.srcObject = stream;
        await video.play();
      }
      if (captureBtn) captureBtn.disabled = false;
      updateCameraPreviewTransform();

      if (navigator.mediaDevices.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        state.cameraDevices = devices.filter((d) => d.kind === 'videoinput');
      }
    } catch (err) {
      if (errText) errText.textContent = `カメラを起動できませんでした（${err.message || err.name}）。USB書画カメラの接続やカメラ許可を確認してください。`;
      if (errBox) errBox.classList.remove('hidden');
    }
  }

  function captureFromPcCamera() {
    const video = byId('cameraVideo');
    if (!video || !state.cameraStream) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) {
      showToast('カメラ映像の準備中です。少し待ってからもう一度押してください。');
      return;
    }
    const rot = state.cameraRotation;
    const cv = document.createElement('canvas');
    cv.width = (rot === 90 || rot === 270) ? vh : vw;
    cv.height = (rot === 90 || rot === 270) ? vw : vh;
    const ctx = cv.getContext('2d');
    ctx.translate(cv.width / 2, cv.height / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.drawImage(video, -vw / 2, -vh / 2);

    const shotNo = state.cameraShotIds.length + 1;
    const timeStr = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
    const id = `cam-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    state.stagedDocs.push({
      id,
      fileName: `カメラ撮影_${shotNo}_${timeStr}.jpg`,
      rawDataUrl: cv.toDataURL('image/jpeg', 0.92),
      redactions: [],
    });
    state.cameraShotIds.push(id);
    if (!state.selectedStagedId) state.selectedStagedId = id;
    updateCameraButtons();
    showToast(`${shotNo}枚目を撮影して追加しました。`);
    renderStep1();
  }

  function closeCameraModal() {
    stopCamera();
    const modal = byId('cameraModal');
    if (modal) modal.classList.remove('open');
    renderAll();
  }

  function askPassword({ title, desc, requireConfirm }) {
    return new Promise((resolve) => {
      const modal = byId('vaultPassModal');
      const input = byId('vaultPassInput');
      const confWrap = byId('vaultPassConfirmWrap');
      const confInput = byId('vaultPassConfirmInput');
      const errEl = byId('vaultPassError');
      if (!modal || !input) { resolve(null); return; }

      byId('vaultPassTitle').textContent = title;
      byId('vaultPassDesc').textContent = desc;
      input.value = '';
      if (confInput) confInput.value = '';
      if (confWrap) confWrap.classList.toggle('hidden', !requireConfirm);
      if (errEl) errEl.classList.add('hidden');
      modal.classList.add('open');
      setTimeout(() => input.focus(), 50);

      const cleanup = () => {
        modal.classList.remove('open');
        onId('btnVaultPassCancel', 'onclick', null);
        onId('btnVaultPassSubmit', 'onclick', null);
      };

      onId('btnVaultPassCancel', 'onclick', () => { cleanup(); resolve(null); });
      onId('btnVaultPassSubmit', 'onclick', () => {
        const p1 = input.value;
        if (!p1 || p1.length < 4) {
          if (errEl) {
            errEl.textContent = '4文字以上のパスワードを入力してください。';
            errEl.classList.remove('hidden');
          }
          return;
        }
        if (requireConfirm && confInput && p1 !== confInput.value) {
          if (errEl) {
            errEl.textContent = '確認用のパスワードが一致しません。';
            errEl.classList.remove('hidden');
          }
          return;
        }
        cleanup();
        resolve(p1);
      });
    });
  }

  async function refreshVaultInfo() {
    try {
      const res = await fetch(`${Config.API_BASE}/api/vault/info`);
      if (!res.ok) return;
      const info = await res.json();
      state.vaultInfo = info;
      if (info.expiredDeleted) showToast('卒業時期を越えていたため専用フォルダのデータを自動削除しました。');
      renderAll();
    } catch {
      state.vaultInfo = null;
    }
  }

  async function saveToVault(password) {
    const textOnly = state.reports.map((r) => ({ ...r, imageDataUrl: '' }));
    const encryptedPayload = await CryptoVault.encryptData({ records: textOnly }, password);
    const res = await fetch(`${Config.API_BASE}/api/vault/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        graduationDate: state.graduationDate,
        graduationYm: state.graduationDate.slice(0, 7),
        encryptedPayload,
      }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.detail || '保存エラー');
    await refreshVaultInfo();
    return json;
  }

  async function loadFromVaultFlow() {
    try {
      const res = await fetch(`${Config.API_BASE}/api/vault/load`);
      const json = await res.json();
      if (json.expiredDeleted) {
        await refreshVaultInfo();
        showToast('卒業時期を越えていたため保存ファイルは自動削除されました。');
        return;
      }
      if (!json.exists) {
        alert('専用ローカルフォルダに保存されたデータがありません。');
        return;
      }
      const pass = await askPassword({
        title: '専用フォルダから復元',
        desc: '保存時に設定したパスワード（合言葉）を入力してください。',
        requireConfirm: false,
      });
      if (!pass) return;

      const dec = await CryptoVault.decryptData(json.data.encryptedPayload, pass);
      const records = (dec.records || []).map((r) => Storage.recalcReport(r));
      state.reports = records;
      state.selectedReportId = records[0]?.id || null;
      const savedDate = Storage.normalizeGradDate(json.data.graduationDate || json.data.graduationYm);
      if (savedDate) state.graduationDate = savedDate;
      state.sessionVaultPassword = pass;
      Storage.saveTextReports(state.reports, state.graduationDate);
      state.step = 2;
      renderAll();
      showToast(`専用フォルダから ${records.length}名分のデータを復元しました。`);
    } catch (err) {
      alert(`復元に失敗しました：\n${err.message}`);
    }
  }

  let vaultSyncTimer = null;
  function persistReports() {
    const res = Storage.saveTextReports(state.reports, state.graduationDate);
    if (res.expiredDeleted) {
      state.reports = [];
      state.selectedReportId = null;
      const label = Storage.formatDateWithWeekday ? Storage.formatDateWithWeekday(state.graduationDate) : state.graduationDate;
      showToast(`卒業時期（${label}）を越えたため保存データを自動削除しました。`);
    }
    if (state.saveMode === 'mode2' && state.sessionVaultPassword && state.vaultInfo) {
      if (vaultSyncTimer) clearTimeout(vaultSyncTimer);
      vaultSyncTimer = setTimeout(() => {
        saveToVault(state.sessionVaultPassword).catch(() => {});
      }, 600);
    }
  }

  async function applyGraduationDateChange(newDateStr) {
    const norm = Storage.normalizeGradDate ? Storage.normalizeGradDate(newDateStr) : newDateStr;
    if (!norm) return;
    state.graduationDate = norm;
    persistReports();
    if (Storage.isGradExpired(state.graduationDate) && state.vaultInfo && state.vaultInfo.exists) {
      await fetch(`${Config.API_BASE}/api/vault`, { method: 'DELETE' }).catch(() => {});
      await refreshVaultInfo();
      showToast(`卒業時期（${Storage.formatDateWithWeekday(state.graduationDate)}）を過ぎているため専用フォルダのデータも自動削除しました。`);
    }
    renderAll();
  }

  async function loadEncryptedUploadedFile(file) {
    try {
      const text = await file.text();
      const wrapper = JSON.parse(text);
      if (!wrapper.encryptedPayload) throw new Error('Smart願書の暗号化ファイル形式ではありません。');
      const fileGrad = Storage.normalizeGradDate(wrapper.graduationDate || wrapper.graduationYm);
      if (fileGrad && Storage.isGradExpired(fileGrad)) {
        alert(`このファイルは卒業時期（${Storage.formatDateWithWeekday(fileGrad)}）を過ぎているため読み込めません。`);
        return;
      }
      const pass = await askPassword({
        title: '暗号化ファイルを読み込む',
        desc: `「${file.name}」を保存したときのパスワードを入力してください。`,
        requireConfirm: false,
      });
      if (!pass) return;

      const dec = await CryptoVault.decryptData(wrapper.encryptedPayload, pass);
      const records = (dec.records || []).map((r) => Storage.recalcReport(r));
      state.reports = records;
      state.selectedReportId = records[0]?.id || null;
      if (fileGrad) state.graduationDate = fileGrad;
      persistReports();
      state.step = 2;
      renderAll();
      showToast(`暗号化ファイルから ${records.length}名分を読み込みました。`);
    } catch (err) {
      alert(`読み込みに失敗しました：\n${err.message}`);
    }
  }

  async function checkAiStatus(autoPromptIfMissing = false) {
    const st = byId('ollamaStatusText');
    const modelSel = byId('ollamaModelSelect');
    const model = modelSel ? modelSel.value : '';
    if (st) st.textContent = '確認中...';
    try {
      const srvRes = await fetch(`${Config.API_BASE}/api/status`);
      if (srvRes.ok) {
        const srv = await srvRes.json();
        state.serverInfo = srv;
        const parts = [];
        const hasOllamaModel = srv.ollama_available && (srv.ollama_models || []).some((m) => m.startsWith(model));

        if (srv.ndlocr_available) parts.push('NDLOCR-Lite(CPU): OK');
        if (srv.ollama_available) {
          parts.push(hasOllamaModel ? `Ollama: OK (${model})` : `Ollama起動中 (${model}未導入)`);
        } else if (srv.ollama_installed) {
          parts.push('Ollama停止中');
        }

        if (st) st.textContent = parts.length ? `✓ ${parts.join(' / ')}` : '⚠ 読み取り用AIが未導入です';
        if (autoPromptIfMissing && !srv.ndlocr_available && !hasOllamaModel) openInstallModal();
        return;
      }
    } catch {}

    state.serverInfo = null;
    try {
      const r = await fetch('http://localhost:11434/api/tags');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      const has = (d.models || []).some((m) => m.name.startsWith(model));
      if (st) st.textContent = has ? `✓ Ollama直接接続OK (${model})` : `⚠ Ollama接続OKだが「${model}」未取得`;
    } catch {
      if (st) st.textContent = '✕ 未接続（start_windows.bat から開くと自動導入できます）';
    }
  }

  function openInstallModal() {
    const modelSel = byId('ollamaModelSelect');
    const model = modelSel ? modelSel.value : 'qwen3-vl:2b-instruct';
    const srv = state.serverInfo;
    const lbl = byId('installOllamaLabel');
    if (lbl) lbl.textContent = `Ollama 用AIモデル（${model}）をインストール`;
    const noteEl = byId('installOllamaNote');
    const radioOllama = document.querySelector('input[name="installTarget"][value="ollama_model"]');
    const radioNdlocr = document.querySelector('input[name="installTarget"][value="ndlocr"]');

    if (noteEl && radioOllama && radioNdlocr) {
      if (srv && !srv.ollama_installed) {
        noteEl.textContent = '※ このPCにはOllama本体が無いため、下の「CPU用OCR（NDLOCR-Lite）」がおすすめです。';
        radioNdlocr.checked = true;
      } else if (srv && srv.ollama_installed && !srv.ollama_available) {
        noteEl.textContent = '※ 「はい、インストールする」を押すと Ollama を自動起動してからモデルを入れます。';
        radioOllama.checked = true;
      } else {
        noteEl.textContent = '';
        radioOllama.checked = true;
      }
    }

    const pArea = byId('installProgressArea');
    const eMsg = byId('installErrorMsg');
    const bStart = byId('btnInstallStart');
    const bLater = byId('btnInstallLater');
    const modal = byId('installModal');
    if (pArea) pArea.classList.add('hidden');
    if (eMsg) eMsg.classList.add('hidden');
    if (bStart) bStart.disabled = false;
    if (bLater) bLater.disabled = false;
    if (modal) modal.classList.add('open');
  }

  function pollInstallStatus() {
    if (state.installPollId) clearInterval(state.installPollId);
    state.installPollId = setInterval(async () => {
      try {
        const res = await fetch(`${Config.API_BASE}/api/install/status`);
        const st = await res.json();
        const bar = byId('installBar');
        const msg = byId('installStatusMsg');
        if (bar) bar.style.width = `${st.percent || 5}%`;
        if (msg) msg.textContent = st.message || '処理中...';

        if (!st.running) {
          clearInterval(state.installPollId);
          state.installPollId = null;
          const bStart = byId('btnInstallStart');
          const bLater = byId('btnInstallLater');
          if (bStart) bStart.disabled = false;
          if (bLater) bLater.disabled = false;

          if (st.done) {
            const modal = byId('installModal');
            if (modal) modal.classList.remove('open');
            showToast(st.message || 'インストールが完了しました！');
            await checkAiStatus(false);
          } else if (st.error) {
            const errBox = byId('installErrorMsg');
            if (errBox) {
              errBox.textContent = `エラー: ${st.error}`;
              errBox.classList.remove('hidden');
            }
          }
        }
      } catch {}
    }, 1000);
  }

  function parseJsonWithRepair(rawText) {
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
    try { return JSON.parse(cleaned); } catch {}
    const idx = cleaned.indexOf('{');
    if (idx < 0) throw new Error('JSON形式が見つかりませんでした');
    let t = cleaned.slice(idx);
    const last = t.lastIndexOf('}');
    if (last > 0 && t.slice(last + 1).trim() && !/^[}\]]/.test(t.slice(last + 1).trim())) t = t.slice(0, last + 1);
    const lines = t.split(/\r?\n/);
    for (let i = 0; i < lines.length - 1; i++) {
      const c = lines[i].trimEnd(), n = lines[i + 1].trimStart();
      if (c && n && /("|true|false|null|\d|\}|\])$/.test(c) && /^("|{|\[)/.test(n) && !c.endsWith(',')) lines[i] = c + ',';
    }
    t = lines.join('\n').replace(/\}\s*\{/g, '},{').replace(/\]\s*\[/g, '],[').replace(/,\s*([}\]])/g, '$1');
    try { return JSON.parse(t); } catch {}
    let rep = t.replace(/,\s*$/, '');
    const st = []; let inStr = false, esc = false;
    for (const ch of rep) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (!inStr) { if (ch === '{') st.push('}'); else if (ch === '[') st.push(']'); else if (ch === '}' || ch === ']') st.pop(); }
    }
    if (inStr) rep += '"';
    rep = rep.replace(/,\s*$/, '');
    while (st.length) rep += st.pop();
    return JSON.parse(rep.replace(/,\s*([}\]])/g, '$1'));
  }

async function callDirectOllama(base64Url, model, docType = 'auto') {
    const cleanB64 = base64Url.replace(/^data:[^;]+;base64,/, '');
    let gradeRule = '';
    let gradeExample = '{"subject":"国語","grade1":3,"grade2":4,"grade3":4},{"subject":"数学","grade1":4,"grade2":4,"grade3":5}';
    if (docType === 'report_3years') {
      gradeRule = '2. 【1・2・3年すべて読み取る！】この書類は3学年分が記載された調査書です。第1学年→grade1、第2学年→grade2、第3学年→grade3 に評定（1〜5）と出欠をすべて漏れなく読み取って入れてください。';
    } else if (docType === 'application_1year') {
      gradeRule = '2. 【3年のみ（単年度）】この書類は入学願書（3年のみ）です。評定の数字はすべて grade3 に入れ、grade1 と grade2 は必ず null にしてください（出欠も grade1, grade2 は 0）。';
      gradeExample = '{"subject":"国語","grade1":null,"grade2":null,"grade3":4},{"subject":"数学","grade1":null,"grade2":null,"grade3":3}';
    } else {
      gradeRule = '2. 【1・2年があるか自動判定！】1〜3年の3学年分の欄が並んでいる調査書なら hasGrade1And2 を true にして全学年読み取ってください。学年区分がない1行の願書なら必ず hasGrade1And2 を false にして、評定は grade3 のみ・grade1とgrade2は null にしてください（3年を1・2年にコピー厳禁！）。';
    }

    const prompt = `日本の高校入試書類（入学願書・調査書・生徒報告書）から文字を正確に読み取り、JSON形式のみで出力してください。

【最重要ルール】
1. 「志望理由」「推薦理由」欄に文字が書かれている場合は、どんなに字が汚くても薄くても絶対に空欄 "" にせず、読める範囲で一番近い文字を必ずすべて remarks.recommendationReason に書いてください。自信がなければ uncertainFields に "remarks.recommendationReason" を入れてください。
${gradeRule}
3. 【出席日数と欠席日数を取り違えない】出席日数（180〜200日前後）は attendedDays、休んだ「欠席日数」だけを absentDays に入れてください。
4. 【出欠理由のコピー禁止】書かれている学年の reason だけに入れ、他の学年の reason は "" にしてください。
5. フリガナ（nameKana）は記載がある場合のみ【全角カタカナ】、無ければ ""。
6. 【性別（gender）】絶対に氏名や写真から推測しないでください！明確な根拠があれば genderEvidence に書き、無ければ "未記載" にしてください。

【出力JSON形式】
{"hasGrade1And2":${docType === 'application_1year' ? 'false' : 'true'},"studentInfo":{"examNumber":"","name":"","nameKana":"","gender":"未記載","genderEvidence":"","birthDate":"","middleSchoolName":""},"remarks":{"recommendationReason":"","comprehensiveNotes":""},"activities":{"clubActivity":"","studentCouncil":""},"attendance":{"grade1":{"attendedDays":0,"absentDays":0,"lateCount":0,"earlyLeaveCount":0,"reason":""},"grade2":{"attendedDays":0,"absentDays":0,"lateCount":0,"earlyLeaveCount":0,"reason":""},"grade3":{"attendedDays":0,"absentDays":0,"lateCount":0,"earlyLeaveCount":0,"reason":""}},"grades":[${gradeExample}],"uncertainFields":[],"reviewAlerts":[]}
※gradesのsubjectは「${Config.SUBJECTS.join('」「')}」から記載のある全教科（最大9教科すべて）を出力してください。JSON以外は出力しないでください。`;
    const doFetch = (useThinkFalse) => {
      const body = {
        model, stream: false, keep_alive: '30m',
        options: { temperature: 0.0, num_ctx: 4096, num_predict: 2560 },
        messages: [{ role: 'user', content: prompt, images: [cleanB64] }],
      };
      if (useThinkFalse) body.think = false;
      return fetch('http://localhost:11434/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
    };

    const tryThink = !model.includes('instruct') && (model.startsWith('gemma4') || model.startsWith('qwen3'));
    let res = await doFetch(tryThink);
    if (res.status === 400 && tryThink) {
      const txt = await res.text().catch(() => '');
      if (txt.toLowerCase().includes('thinking')) res = await doFetch(false);
    }
    if (!res.ok) throw new Error(res.status === 403 ? 'アクセス拒否(403)' : `Ollamaエラー(${res.status})`);
    const json = await res.json();
    const content = (json?.message?.content || '').trim() || (json?.message?.thinking || '').trim();
    if (!content) throw new Error('Ollamaから空の応答が返されました');
    const parsed = parseJsonWithRepair(content);
    parsed.raw_text = content;
    return parsed;
  }

async function callBackendServer(base64Url, engineMode, model, docType = 'auto') {
    const blob = Utils.dataUrlToBlob(base64Url);
    const form = new FormData();
    form.append('file', blob, 'masked_doc.jpg');
    form.append('engine', engineMode === 'server_ndlocr' ? 'ndlocr' : (engineMode === 'server_ollama' ? 'ollama' : 'auto'));
    form.append('ollama_model', model || '');
    form.append('doc_type', docType);

    const res = await fetch(`${Config.API_BASE}/api/ocr`, { method: 'POST', body: form });
    const json = await res.json();
    if (!res.ok) throw new Error(json.detail || `サーバーエラー (${res.status})`);
    return { ...(json.structured || json), raw_text: json.raw_text || '' };
  }

  async function runAiOcr(base64Url) {
    const modeEl = byId('aiEngineSelect');
    const modelEl = byId('ollamaModelSelect');
    const docTypeEl = document.getElementById('docTypeSelect');
    const mode = modeEl ? modeEl.value : 'auto';
    const model = modelEl ? modelEl.value : '';
    const docType = docTypeEl ? docTypeEl.value : 'auto';

    if (mode === 'direct_ollama') return await callDirectOllama(base64Url, model, docType);
    if (mode === 'server_ndlocr' || mode === 'server_ollama') return await callBackendServer(base64Url, mode, model, docType);

    try {
      return await callBackendServer(base64Url, 'auto', model, docType);
    } catch (serverErr) {
      if (serverErr.name === 'TypeError') return await callDirectOllama(base64Url, model, docType);
      throw serverErr;
    }
  }
  async function runAiOcr(base64Url) {
    const modeEl = byId('aiEngineSelect');
    const modelEl = byId('ollamaModelSelect');
    const mode = modeEl ? modeEl.value : 'auto';
    const model = modelEl ? modelEl.value : '';

    if (mode === 'direct_ollama') return await callDirectOllama(base64Url, model);
    if (mode === 'server_ndlocr' || mode === 'server_ollama') return await callBackendServer(base64Url, mode, model);

    try {
      return await callBackendServer(base64Url, 'auto', model);
    } catch (serverErr) {
      if (serverErr.name === 'TypeError') return await callDirectOllama(base64Url, model);
      throw serverErr;
    }
  }

  function toTextStr(v) {
    if (v === null || v === undefined) return '';
    if (Array.isArray(v)) return v.map((x) => String(x || '').trim()).filter(Boolean).join('、');
    return String(v).trim();
  }

  function toKatakana(v) {
    let s = toTextStr(v);
    if (!s) return '';
    if (typeof s.normalize === 'function') s = s.normalize('NFKC');
    return s.replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
  }

  function pickAttGrade(attRaw, gradeNum) {
    if (!attRaw) return null;
    if (Array.isArray(attRaw)) {
      return attRaw.find((item) => String(item?.grade ?? item?.学年 ?? item?.name ?? '').includes(String(gradeNum))) || null;
    }
    if (typeof attRaw === 'object') {
      const keys = [`grade${gradeNum}`, `grade_${gradeNum}`, `year${gradeNum}`, `第${gradeNum}学年`, `${gradeNum}年`, `${gradeNum}学年`, String(gradeNum)];
      for (const k of keys) {
        if (attRaw[k] && typeof attRaw[k] === 'object') return attRaw[k];
      }
    }
    return null;
  }

  function normAtt(a) {
    if (!a || typeof a !== 'object') return { attendedDays: 0, absentDays: 0, lateCount: 0, earlyLeaveCount: 0, reason: '' };
    const attended = a.attendedDays ?? a.attended ?? a.attendanceDays ?? a['出席日数'] ?? a['出席'];
    const absent = a.absentDays ?? a.absent ?? a.absence ?? a['欠席日数'] ?? a['欠席'];
    const late = a.lateCount ?? a.late ?? a['遅刻回数'] ?? a['遅刻'];
    const early = a.earlyLeaveCount ?? a.earlyLeave ?? a.early ?? a['早退回数'] ?? a['早退'];
    const reason = a.reason ?? a['主な理由'] ?? a['理由'] ?? a['欠席理由'] ?? '';
    return {
      attendedDays: Utils.extractInt(attended),
      absentDays: Utils.extractInt(absent),
      lateCount: Utils.extractInt(late),
      earlyLeaveCount: Utils.extractInt(early),
      reason: toTextStr(reason),
    };
  }

  function findGradeEntry(gradesRaw, sub) {
    if (!gradesRaw) return null;
    const aliasMap = {
      '保健体育': ['保健体育', '保体', '体育'],
      '技術・家庭': ['技術・家庭', '技家', '技術家庭', '技術'],
      '外国語(英語)': ['外国語(英語)', '外国語', '英語'],
    };
    const candidates = aliasMap[sub] || [sub, sub.slice(0, 2)];

    if (Array.isArray(gradesRaw)) {
      return gradesRaw.find((g) => {
        const s = String(g?.subject ?? g?.['教科'] ?? g?.['科目'] ?? g?.name ?? '');
        return candidates.some((c) => s === c || s.includes(c));
      }) || null;
    }
    if (typeof gradesRaw === 'object') {
      for (const [k, v] of Object.entries(gradesRaw)) {
        if (candidates.some((c) => k === c || k.includes(c))) return v;
      }
    }
    return null;
  }

  function normalizeGender(v) {
    const s = toTextStr(v).toLowerCase();
    if (!s || /^(?:未記載|不明|なし|空欄|-|ー|null|none)$/.test(s)) return '未記載';
    if (/^(?:男|男子|男性|m|male)$/.test(s) || /(?:男)/.test(s)) return '男性';
    if (/^(?:女|女子|女性|f|female)$/.test(s) || /(?:女)/.test(s)) return '女性';
    if (/その他|other/.test(s)) return 'その他';
    return '未記載';
  }

  function normalizeReport(raw, doc, fallbackMsg) {
    const info = raw?.studentInfo || raw?.基本情報 || {};
    const attSource = raw?.attendance || raw?.出欠 || raw?.出欠状況 || raw?.出欠の記録;
    const gradesSource = raw?.grades || raw?.評定 || raw?.各教科の学習の記録;
    const act = raw?.activities || raw?.特別活動 || {};
    const rem = raw?.remarks || raw?.所見 || {};

    const toG = (v) => {
      if (v === null || v === undefined || v === '') return null;
      const half = String(v).replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
      const m = half.match(/[1-5]/);
      return m ? Number(m[0]) : null;
    };

const docTypeEl = document.getElementById('docTypeSelect');
    const isSingleYearOnly = (docTypeEl && docTypeEl.value === 'application_1year') || (raw && raw.hasGrade1And2 === false);

    const grades = Config.SUBJECTS.map((sub) => {
      const f = findGradeEntry(gradesSource, sub);
      if (f === null || f === undefined) return { subject: sub, grade1: null, grade2: null, grade3: null };
      if (typeof f === 'number' || typeof f === 'string') return { subject: sub, grade1: null, grade2: null, grade3: toG(f) };
      if (Array.isArray(f)) {
        return isSingleYearOnly
          ? { subject: sub, grade1: null, grade2: null, grade3: toG(f[2] ?? f[0]) }
          : { subject: sub, grade1: toG(f[0]), grade2: toG(f[1]), grade3: toG(f[2] ?? f[0]) };
      }
      const g1 = isSingleYearOnly ? null : toG(f.grade1 ?? f.year1 ?? f['1年'] ?? f['第1学年'] ?? f['1']);
      const g2 = isSingleYearOnly ? null : toG(f.grade2 ?? f.year2 ?? f['2年'] ?? f['第2学年'] ?? f['2']);
      const single = f.grade ?? f.score ?? f.value ?? f.rating ?? f['評定'];
      const g3 = toG(f.grade3 ?? f.year3 ?? f['3年'] ?? f['第3学年'] ?? f['3'] ?? single ?? (isSingleYearOnly ? (f.grade1 ?? f.grade2) : null));
      return { subject: sub, grade1: g1, grade2: g2, grade3: g3 };
    });

    const alerts = Array.isArray(raw?.reviewAlerts) ? [...raw.reviewAlerts] : [];
    if (fallbackMsg) alerts.unshift(`手入力確認モードで開きました（理由: ${fallbackMsg}）`);

    const uncertain = Array.isArray(raw?.uncertainFields) ? [...raw.uncertainFields] : [];

    let gender = normalizeGender(info.gender ?? raw?.gender ?? raw?.['性別']);
    const genderEvidence = toTextStr(info.genderEvidence ?? raw?.genderEvidence ?? '');
    if (gender !== '未記載' && raw && Object.keys(raw).length > 0) {
      const hasValidEvidence = genderEvidence && /(?:男|女|その他|M|F|male|female)/i.test(genderEvidence)
        && !/(?:名前|氏名|推測)/.test(genderEvidence);
      if (!hasValidEvidence) {
        gender = '未記載';
        if (!uncertain.includes('studentInfo.gender')) uncertain.push('studentInfo.gender');
      }
    }

    const rawKana = toTextStr(info.nameKana ?? raw?.nameKana ?? raw?.['フリガナ'] ?? raw?.['ふりがな']);

    // 画像は PhotoStore(IndexedDB) に逃がすため、レポート本体では imageDataUrl を空にして省メモリ化
    return Storage.recalcReport({
      id: `rep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      fileName: doc.fileName,
      imageDataUrl: '',
      rawOcrText: String(raw?.raw_text || raw?.rawOcrText || '').trim(),
      genderEvidence,
      genderManualVerified: false,
      isConfirmed: false,
      uncertainFields: uncertain,
      reviewAlerts: alerts,
      studentInfo: {
        examNumber: toTextStr(info.examNumber ?? raw?.examNumber ?? raw?.['受検番号'] ?? raw?.['受験番号']),
        name: toTextStr(info.name ?? raw?.name ?? raw?.['氏名']),
        nameKana: toKatakana(rawKana),
        gender,
        birthDate: toTextStr(info.birthDate ?? raw?.birthDate ?? raw?.['生年月日']),
        middleSchoolName: toTextStr(info.middleSchoolName ?? raw?.middleSchoolName ?? raw?.['出身中学校'] ?? raw?.['出身中学校名']),
      },
      attendance: {
        grade1: normAtt(pickAttGrade(attSource, 1)),
        grade2: normAtt(pickAttGrade(attSource, 2)),
        grade3: normAtt(pickAttGrade(attSource, 3)),
        totalAttendedDays: 0,
        totalAbsentDays: 0,
        hasAttendanceAlert: false,
      },
      grades,
      totals: { totalGrade1: 0, totalGrade2: 0, totalGrade3: 0, grandTotal: 0 },
      activities: {
        clubActivity: toTextStr(act.clubActivity ?? act.club ?? raw?.clubActivity ?? raw?.['部活動'] ?? raw?.['部活動・実績']),
        studentCouncil: toTextStr(act.studentCouncil ?? act.council ?? act.qualifications ?? raw?.studentCouncil ?? raw?.['生徒会'] ?? raw?.['資格']),
      },
      remarks: {
        recommendationReason: toTextStr(rem.recommendationReason ?? rem.reason ?? raw?.recommendationReason ?? raw?.reason ?? raw?.['志望理由'] ?? raw?.['志望動機'] ?? raw?.['推薦理由']),
        comprehensiveNotes: toTextStr(rem.comprehensiveNotes ?? rem.notes ?? raw?.comprehensiveNotes ?? raw?.notes ?? raw?.['総合所見'] ?? raw?.['特記事項'] ?? raw?.['所見']),
      },
    });
  }

  onId('btnDarkMode', 'onclick', () => {
    document.documentElement.classList.toggle('dark');
    localStorage.setItem(Config.KEY_DARK, String(document.documentElement.classList.contains('dark')));
    renderHeader();
  });
  onId('btnFontSize', 'onclick', () => {
    const order = ['standard', 'large', 'xlarge'];
    state.fontScale = order[(order.indexOf(state.fontScale) + 1) % order.length];
    applyFontScale(state.fontScale);
    renderHeader();
  });
  [1, 2, 3].forEach((n) => onId('stepBtn' + n, 'onclick', () => { state.step = n; renderAll(); }));
  onId('btnBackTo1', 'onclick', () => { state.step = 1; renderAll(); });
  onId('btnGoStep2From1', 'onclick', () => { state.step = 2; renderAll(); });
  onId('btnGoStep3From2', 'onclick', () => { state.step = 3; renderAll(); });

  onId('btnCheckOllama', 'onclick', () => checkAiStatus(false));
  onId('btnOpenInstallModal', 'onclick', () => openInstallModal());
  onId('btnInstallLater', 'onclick', () => { const m = byId('installModal'); if (m) m.classList.remove('open'); });

  onId('btnInstallStart', 'onclick', async () => {
    const targetEl = document.querySelector('input[name="installTarget"]:checked');
    const target = targetEl ? targetEl.value : 'ndlocr';
    const modelSel = byId('ollamaModelSelect');
    const model = modelSel ? modelSel.value : '';

    const errBox = byId('installErrorMsg');
    if (errBox) errBox.classList.add('hidden');
    const pArea = byId('installProgressArea');
    if (pArea) pArea.classList.remove('hidden');
    const bar = byId('installBar');
    if (bar) bar.style.width = '5%';
    const msg = byId('installStatusMsg');
    if (msg) msg.textContent = 'インストールを開始しています...';
    const bStart = byId('btnInstallStart');
    const bLater = byId('btnInstallLater');
    if (bStart) bStart.disabled = true;
    if (bLater) bLater.disabled = true;

    try {
      const res = await fetch(`${Config.API_BASE}/api/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target, model }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || `エラー (${res.status})`);
      pollInstallStatus();
    } catch (err) {
      if (bStart) bStart.disabled = false;
      if (bLater) bLater.disabled = false;
      if (errBox) {
        errBox.textContent = `開始できませんでした: ${err.message}`;
        errBox.classList.remove('hidden');
      }
    }
  });

  onId('btnOpenQrModal', 'onclick', async () => {
    const modal = byId('qrModal');
    const svgBox = byId('qrSvgBox');
    const urlText = byId('qrUrlText');
    const warnBox = byId('qrLanWarn');
    if (!modal || !svgBox) return;
    svgBox.innerHTML = '生成中...';
    if (warnBox) warnBox.classList.add('hidden');
    modal.classList.add('open');

    try {
      const res = await fetch(`${Config.API_BASE}/api/qr`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (urlText) urlText.textContent = data.camUrl;
      if (data.svg) svgBox.innerHTML = data.svg;
      else svgBox.textContent = `QRコード表示エラー: ${data.qrError || 'qrcode未導入'}`;

      const warns = [];
      if (!data.lanMode) warns.push('現在「このPCのみ」モードで起動しています。スマホから繋ぐには start_windows_lan.bat から起動してください。');
      if (!data.httpsActive) warns.push('HTTPS証明書が未設定のため HTTP で動いています。学校用スマホでライブカメラを使うには docs/HTTPS_SETUP.md の手順で証明書を作成してください。');
      if (warns.length && warnBox) {
        warnBox.innerHTML = warns.map((w) => Utils.escapeHtml(w)).join('<br>');
        warnBox.classList.remove('hidden');
      }
      startInboxPolling();
    } catch {
      svgBox.textContent = 'サーバー未接続';
      if (urlText) urlText.textContent = '-';
      if (warnBox) {
        warnBox.textContent = 'スマホ連携を使うには start_windows_lan.bat からアプリを起動してください。';
        warnBox.classList.remove('hidden');
      }
    }
  });
  onId('btnCloseQrModal', 'onclick', () => { const m = byId('qrModal'); if (m) m.classList.remove('open'); });

  function addImageFiles(files) {
    Array.from(files).filter((f) => f.type.startsWith('image/')).forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        const doc = {
          id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          fileName: file.name,
          rawDataUrl: String(reader.result),
          redactions: [],
        };
        state.stagedDocs.push(doc);
        if (!state.selectedStagedId) state.selectedStagedId = doc.id;
        renderAll();
      };
      reader.readAsDataURL(file);
    });
  }

  onId('btnSelectFiles', 'onclick', () => { const fi = byId('fileInput'); if (fi) fi.click(); });
  onId('fileInput', 'onchange', (e) => {
    if (e.target.files.length) addImageFiles(e.target.files);
    e.target.value = '';
  });

  onId('btnOpenCamera', 'onclick', async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const cfi = byId('cameraFileInput');
      if (cfi) cfi.click();
      return;
    }
    state.cameraShotIds = [];
    updateCameraButtons();
    const cm = byId('cameraModal');
    if (cm) cm.classList.add('open');
    await startCamera(false);
  });

  onId('btnSwitchCamera', 'onclick', async () => {
    if (state.cameraDevices.length >= 2) {
      state.cameraDeviceIdx = (state.cameraDeviceIdx + 1) % state.cameraDevices.length;
      await startCamera(true);
    } else {
      state.cameraFacing = state.cameraFacing === 'environment' ? 'user' : 'environment';
      await startCamera(false);
    }
  });

  onId('btnRotateCamera', 'onclick', () => {
    state.cameraRotation = (state.cameraRotation + 90) % 360;
    updateCameraPreviewTransform();
  });

  onId('btnUndoCameraShot', 'onclick', () => {
    const lastId = state.cameraShotIds.pop();
    if (!lastId) return;
    state.stagedDocs = state.stagedDocs.filter((d) => d.id !== lastId);
    if (state.selectedStagedId === lastId) state.selectedStagedId = state.stagedDocs[0]?.id || null;
    updateCameraButtons();
    renderAll();
    showToast('直前の1枚を取り消しました。');
  });

  onId('btnCapturePhoto', 'onclick', captureFromPcCamera);

  window.addEventListener('keydown', (e) => {
    const cm = document.getElementById('cameraModal');
    if (!cm || !cm.classList.contains('open')) return;
    if ((e.code === 'Space' || e.key === ' ') && !e.repeat) {
      e.preventDefault();
      captureFromPcCamera();
    }
  });

  onId('btnCloseCamera', 'onclick', closeCameraModal);
  onId('btnFallbackNativeCamera', 'onclick', () => {
    closeCameraModal();
    const cfi = byId('cameraFileInput');
    if (cfi) cfi.click();
  });
  onId('cameraFileInput', 'onchange', (e) => {
    if (e.target.files.length) addImageFiles(e.target.files);
    e.target.value = '';
  });
  window.addEventListener('beforeunload', stopCamera);

  const openEncryptedPicker = () => { const rfi = byId('resumeFileInput'); if (rfi) rfi.click(); };
  onId('btnResumeFile', 'onclick', openEncryptedPicker);
  onId('btnImportEncrypted', 'onclick', openEncryptedPicker);
  onId('resumeFileInput', 'onchange', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) loadEncryptedUploadedFile(file);
    e.target.value = '';
  });
  onId('btnResumeVaultFrom1', 'onclick', loadFromVaultFlow);

  const dz = byId('dropZone');
  if (dz) {
    dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('dragover'); };
    dz.ondragleave = () => dz.classList.remove('dragover');
    dz.ondrop = (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer.files.length) addImageFiles(e.dataTransfer.files);
    };
  }

  onId('btnLoadSamples', 'onclick', () => {
    state.stagedDocs = MaskEditor.createSampleDocs();
    state.selectedStagedId = state.stagedDocs[0].id;
    renderAll();
    showToast('架空サンプル書類（3名分）を用意しました。');
  });
  document.querySelectorAll('.approval-chk').forEach((c) => { c.onchange = updateApprovalState; });

  const maskSurfaceEl = byId('maskSurface');
  const maskDraftEl = byId('maskDraftBox');
  if (maskSurfaceEl && maskDraftEl) {
    MaskEditor.initMaskSurface({
      surfaceEl: maskSurfaceEl,
      draftBoxEl: maskDraftEl,
      getIsMaskMode: () => state.isMaskMode,
      getSelectedDoc: () => state.stagedDocs.find((d) => d.id === state.selectedStagedId),
      onChanged: renderStep1,
    });
  }

  onId('btnToggleMask', 'onclick', () => { state.isMaskMode = !state.isMaskMode; renderStep1(); });
  onId('btnUndoMask', 'onclick', () => {
    const cur = state.stagedDocs.find((d) => d.id === state.selectedStagedId);
    if (cur && cur.redactions.length) { cur.redactions.pop(); renderStep1(); }
  });
  onId('btnClearMask', 'onclick', () => {
    const cur = state.stagedDocs.find((d) => d.id === state.selectedStagedId);
    if (cur) { cur.redactions = []; renderStep1(); }
  });

  onId('btnAbortOcr', 'onclick', () => {
    state.ocrAbortRequested = true;
    const btn = byId('btnAbortOcr');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '現在処理中の1枚が終わり次第停止します...';
    }
  });

  // 1枚ずつ即保存・省メモリ(IndexedDB)・エラー時スキップ対応の読み取りループ
  onId('btnStartOcr', 'onclick', async () => {
    if (state.stagedDocs.length === 0) return;

    // 削除基準日が過去ならブロックして事故防止
    if (Storage.isGradExpired(state.graduationDate)) {
      const label = Storage.formatDateWithWeekday ? Storage.formatDateWithWeekday(state.graduationDate) : state.graduationDate;
      alert(
        `【安全のため停止しました】\n現在、削除基準日が過去の日付（${label}）になっています。\n` +
        `このまま読み取ると自動削除機能により結果が消えてしまいます。\n\n` +
        `「③ 名簿保存して終了」タブで基準日を未来の日付（例：年度末）に直してから再度お試しください。`,
      );
      state.step = 3;
      renderAll();
      return;
    }

    const totalCount = state.stagedDocs.length;
    state.ocrAbortRequested = false;
    const abortBtn = byId('btnAbortOcr');
    if (abortBtn) {
      abortBtn.disabled = false;
      abortBtn.textContent = 'ここで一旦中断して確認へ進む';
    }

    const modal = byId('progressModal');
    if (modal) modal.classList.add('open');
    state.elapsed = 0;
    const pTimer = byId('progTimer');
    if (pTimer) pTimer.textContent = '経過時間: 0秒';
    state.timerId = setInterval(() => {
      state.elapsed++;
      if (pTimer) pTimer.textContent = `経過時間: ${state.elapsed}秒`;
    }, 1000);

    let fallbackWarn = '';
    let processedCount = 0;
    let firstAddedId = null;

    while (state.stagedDocs.length > 0 && !state.ocrAbortRequested) {
      const doc = state.stagedDocs[0];
      const currentNo = processedCount + 1;

      const pc = byId('progCountText');
      const pb = byId('progBar');
      const ps = byId('progStageText');
      const m1 = byId('mini1');
      const m2 = byId('mini2');
      const m3 = byId('mini3');

      if (pc) pc.textContent = `全 ${totalCount}件中 ${currentNo}件目を処理中（残り ${state.stagedDocs.length}件）`;
      if (pb) pb.style.width = `${Math.round(((processedCount + 0.2) / totalCount) * 100)}%`;
      if (ps) ps.textContent = '画像を軽量化しています...';
      if (m1) m1.textContent = '⏳ 1. 画像の軽量化・黒塗り反映';
      if (m2) m2.textContent = '○ 2. ローカルAI 文字読み取り';
      if (m3) m3.textContent = '○ 3. 保存・要確認チェック';

      let imgUrl = '';
      let msg = '';
      try {
        imgUrl = await MaskEditor.prepareImage(doc.rawDataUrl, doc.redactions);
      } catch (imgErr) {
        imgUrl = doc.rawDataUrl || '';
        msg = `画像変換警告: ${imgErr?.message || '元画像を使用'}`;
      }

      if (m1) m1.textContent = '✓ 1. 画像の軽量化・黒塗り反映';
      if (m2) m2.textContent = '⏳ 2. ローカルAI で読み取り中...';
      if (pb) pb.style.width = `${Math.round(((processedCount + 0.55) / totalCount) * 100)}%`;
      if (ps) ps.textContent = 'AIが文字を読み取っています...';

      let raw = {};
      try {
        raw = await runAiOcr(imgUrl);
      } catch (e) {
        const errText = e instanceof Error ? e.message : '接続エラー';
        msg = msg ? `${msg} / ${errText}` : errText;
        fallbackWarn = errText;
      }

      if (m2) m2.textContent = '✓ 2. ローカルAI 文字読み取り';
      if (m3) m3.textContent = '⏳ 3. 安全領域へ1件ずつ保存中...';

      const rep = normalizeReport(raw, doc, msg);
      if (imgUrl) {
        await PhotoStore.savePhoto(rep.id, imgUrl);
      }

      // 1枚終わるごとに即追加＆即保存（途中で止まっても絶対消えない）
      state.reports.push(rep);
      if (!firstAddedId) firstAddedId = rep.id;
      persistReports();

      // 終わった原本のメモリ参照を解放して次の1枚へ
      doc.rawDataUrl = '';
      state.stagedDocs.shift();
      processedCount += 1;

      if (m3) m3.textContent = '✓ 3. 保存・要確認チェック';
      if (pb) pb.style.width = `${Math.round((processedCount / totalCount) * 100)}%`;
      renderHeader();
    }

    clearInterval(state.timerId);
    if (modal) modal.classList.remove('open');
    state.selectedStagedId = state.stagedDocs[0]?.id || null;
    if (firstAddedId) state.selectedReportId = firstAddedId;

    const b1 = byId('step1Banner');
    if (b1) {
      if (fallbackWarn) {
        b1.textContent = `一部または全部でAIに接続できなかったため手入力確認モードで開きました（${fallbackWarn}）`;
        b1.classList.remove('hidden');
      } else {
        b1.classList.add('hidden');
      }
    }

    state.step = 2;
    renderAll();
    if (state.ocrAbortRequested && state.stagedDocs.length > 0) {
      showToast(`${processedCount}件を保存して中断しました（残り ${state.stagedDocs.length}件は「① 書類を入れる」に残っています）。`);
    } else {
      showToast(`${processedCount}件の書類を読み取り・保存しました。原本と見比べて確認してください。`);
    }
  });

  const bindField = (id, fn, fieldKey) => {
    onId(id, 'oninput', (e) => {
      const rep = state.reports.find((r) => r.id === state.selectedReportId);
      if (rep) {
        fn(rep, e.target.value);
        if (fieldKey) rep.uncertainFields = (rep.uncertainFields || []).filter((x) => x !== fieldKey);
        refreshStep2Warnings(rep);
        persistReports();
      }
    });
  };
  bindField('f_name', (r, v) => { r.studentInfo.name = v; }, 'studentInfo.name');
  bindField('f_nameKana', (r, v) => { r.studentInfo.nameKana = v; }, 'studentInfo.nameKana');
  onId('f_nameKana', 'onblur', (e) => {
    const rep = state.reports.find((r) => r.id === state.selectedReportId);
    if (rep) {
      const converted = toKatakana(e.target.value);
      e.target.value = converted;
      rep.studentInfo.nameKana = converted;
      refreshStep2Warnings(rep);
      persistReports();
    }
  });
  bindField('f_birthDate', (r, v) => { r.studentInfo.birthDate = v; }, 'studentInfo.birthDate');
  bindField('f_middleSchoolName', (r, v) => { r.studentInfo.middleSchoolName = v; }, 'studentInfo.middleSchoolName');
  bindField('f_examNumber', (r, v) => { r.studentInfo.examNumber = v; }, 'studentInfo.examNumber');
  onId('f_gender', 'onchange', (e) => {
    const rep = state.reports.find((r) => r.id === state.selectedReportId);
    if (rep) {
      rep.studentInfo.gender = e.target.value;
      rep.genderManualVerified = true;
      rep.uncertainFields = (rep.uncertainFields || []).filter((x) => x !== 'studentInfo.gender');
      refreshStep2Warnings(rep);
      persistReports();
    }
  });
  bindField('f_club', (r, v) => { r.activities.clubActivity = v; }, 'activities.clubActivity');
  bindField('f_council', (r, v) => { r.activities.studentCouncil = v; }, 'activities.studentCouncil');
  bindField('f_reason', (r, v) => { r.remarks.recommendationReason = v; }, 'remarks.recommendationReason');
  bindField('f_notes', (r, v) => { r.remarks.comprehensiveNotes = v; }, 'remarks.comprehensiveNotes');

  // 1・2年次の評定を一括クリア（3年次のみの願書でAIが1・2年へコピーしたときの救済ボタン）
  onId('btnClearGrades12', 'onclick', () => {
    const rep = state.reports.find((r) => r.id === state.selectedReportId);
    if (!rep) return;
    if (!confirm('1年次と2年次の評定をすべて空欄にして、3年次だけ残しますか？')) return;
    rep.grades.forEach((g) => { g.grade1 = null; g.grade2 = null; });
    Storage.recalcReport(rep);
    persistReports();
    renderStep2();
    showToast('1年次・2年次の評定を空欄にしました。');
  });

  onId('btnZoomIn', 'onclick', () => {
    state.zoom = Math.min(4.0, Math.round((state.zoom + 0.25) * 100) / 100);
    applyVerifyZoomStyle();
  });
  onId('btnZoomOut', 'onclick', () => {
    state.zoom = Math.max(0.5, Math.round((state.zoom - 0.25) * 100) / 100);
    applyVerifyZoomStyle();
  });
  onId('btnZoomReset', 'onclick', () => { state.zoom = 1; applyVerifyZoomStyle(); });
  onId('btnZoom200', 'onclick', () => { state.zoom = 2; applyVerifyZoomStyle(); });
  onId('btnRotate', 'onclick', async () => {
    const rep = state.reports.find((r) => r.id === state.selectedReportId);
    if (!rep) return;
    const currentUrl = rep.imageDataUrl || await PhotoStore.loadPhoto(rep.id);
    if (!currentUrl) return;
    try {
      const rotated = await rotateDataUrl90(currentUrl);
      await PhotoStore.savePhoto(rep.id, rotated);
      showVerifyPhotoForReport(rep);
    } catch {}
  });

  const handleConfirmReport = () => {
    const rep = state.reports.find((r) => r.id === state.selectedReportId);
    if (!rep) return;

    const { warnings } = inspectReportSafe(rep);
    const highWarnings = warnings.filter((w) => w.severity === 'high');
    if (highWarnings.length > 0) {
      const summary = highWarnings.slice(0, 3).map((w) => `・${w.message}`).join('\n');
      const ok = confirm(
        `【確認】おかしな日本語や学年コピー・誤認識の疑いがある箇所が残っています：\n\n${summary}\n\n左側の原本と見比べて問題ないことを本当に確認しましたか？`
      );
      if (!ok) return;
    }

    rep.isConfirmed = true;
    persistReports();
    const next = state.reports.find((r) => !r.isConfirmed);
    if (next) {
      state.selectedReportId = next.id;
      showToast('確認完了として保存しました（写真は作業終了時に消去されます）。次の生徒を表示します。');
    } else {
      state.step = 3;
      showToast('全員の確認が完了しました。名簿を出力してから「作業終了」で写真を消去できます。');
    }
    renderAll();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  onId('btnConfirmReport', 'onclick', handleConfirmReport);
  onId('btnConfirmReportBottom', 'onclick', handleConfirmReport);

  document.querySelectorAll('input[name="saveMode"]').forEach((radio) => {
    radio.onchange = () => {
      state.saveMode = radio.value;
      Storage.setSaveMode(state.saveMode);
      renderSaveModePanel();
    };
  });

  onId('btnExportEncrypted', 'onclick', async () => {
    if (!state.reports.length) { alert('保存する名簿データがありません。'); return; }
    const pass = await askPassword({
      title: '暗号化ファイル (.sgansho) を保存',
      desc: 'このファイルを保護するためのパスワード（4文字以上）を決めてください。',
      requireConfirm: true,
    });
    if (!pass) return;
    try {
      await Exporter.exportEncryptedFile(state.reports, state.graduationDate, pass);
      showToast('暗号化名簿（.sgansho）をダウンロードしました。安全なフォルダへ移動してください。');
    } catch (err) {
      alert(`保存エラー：\n${err.message}`);
    }
  });

  onId('btnVaultSaveNow', 'onclick', async () => {
    if (!state.vaultInfo) {
      alert('専用フォルダ保存を使うには start_windows.bat（または start_mac.command）からアプリを開いてください。');
      return;
    }
    if (!state.reports.length) { alert('保存する名簿データがありません。'); return; }
    const pass = await askPassword({
      title: '専用ローカルフォルダへ暗号化保存',
      desc: 'このPCの専用フォルダに暗号化して保存します。復元に使う合言葉（4文字以上）を入力してください。',
      requireConfirm: true,
    });
    if (!pass) return;
    try {
      state.sessionVaultPassword = pass;
      const res = await saveToVault(pass);
      if (res.expiredDeleted) showToast('卒業時期が過去のため保存せず削除しました。');
      else showToast('専用ローカルフォルダへ暗号化保存しました（以降この画面を開いている間は自動更新されます）。');
    } catch (err) {
      alert(`保存に失敗しました：\n${err.message}`);
    }
  });

  onId('btnVaultLoadNow', 'onclick', loadFromVaultFlow);

  onId('btnVaultDeleteNow', 'onclick', async () => {
    if (!state.vaultInfo) return;
    if (!confirm('専用ローカルフォルダ内の暗号化ファイルを削除しますか？')) return;
    try {
      await fetch(`${Config.API_BASE}/api/vault`, { method: 'DELETE' });
      state.sessionVaultPassword = '';
      await refreshVaultInfo();
      showToast('専用ローカルフォルダのファイルを削除しました。');
    } catch (err) {
      alert(`削除に失敗しました: ${err.message}`);
    }
  });

  onId('graduationDate', 'onchange', (e) => applyGraduationDateChange(e.target.value));
  onId('graduationWeekdaySelect', 'onchange', (e) => {
    const shifted = Storage.shiftDateToWeekdayInSameWeek(state.graduationDate, e.target.value);
    applyGraduationDateChange(shifted);
  });
  onId('btnGradTestYesterday', 'onclick', () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    applyGraduationDateChange(Storage.toYmd(yesterday));
  });

  onId('searchInput', 'oninput', (e) => { state.searchTerm = e.target.value; renderStep3(); });
  document.querySelectorAll('.filter-btn').forEach((btn) => {
    btn.onclick = () => {
      state.filterMode = btn.getAttribute('data-filter');
      document.querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('btn-primary', b === btn));
      renderStep3();
    };
  });

  onId('btnExportXlsx', 'onclick', () => {
    if (!state.reports.length) return;
    Exporter.exportXlsx(state.reports);
    showToast('Excel名簿（.xlsx）をダウンロードしました。');
  });
  onId('btnExportCsv', 'onclick', () => {
    if (!state.reports.length) return;
    Exporter.exportCsv(state.reports);
    showToast('CSVファイルをダウンロードしました。');
  });
  onId('btnExportJson', 'onclick', () => {
    if (!state.reports.length) return;
    Exporter.exportJson(state.reports, state.graduationDate);
    showToast('JSONファイルをダウンロードしました。');
  });

  const openPurge = () => { const m = byId('purgeModal'); if (m) m.classList.add('open'); };
  onId('btnPurgeOpen', 'onclick', openPurge);
  onId('btnPurgeStep3', 'onclick', openPurge);
  onId('btnCancelPurge', 'onclick', () => { const m = byId('purgeModal'); if (m) m.classList.remove('open'); });

  onId('btnPurgePhotosOnly', 'onclick', async () => {
    state.stagedDocs = [];
    state.selectedStagedId = null;
    state.reports.forEach((r) => { r.imageDataUrl = ''; });
    await PhotoStore.clearAllPhotos();
    await fetch(`${Config.API_BASE}/api/inbox`, { method: 'DELETE' }).catch(() => {});
    const m = byId('purgeModal');
    if (m) m.classList.remove('open');
    renderAll();
    showToast('読み込んだ原本写真をすべて消去しました（文字の名簿データは残っています）。');
  });

  onId('btnConfirmPurge', 'onclick', async () => {
    const chk = document.getElementById('chkPurgeVault');
    const alsoVault = chk ? chk.checked : true;
    state.stagedDocs = [];
    state.selectedStagedId = null;
    state.reports = [];
    state.selectedReportId = null;
    state.sessionVaultPassword = '';
    Storage.clearAllReports();

    await fetch(`${Config.API_BASE}/api/inbox`, { method: 'DELETE' }).catch(() => {});
    if (alsoVault && state.vaultInfo) {
      await fetch(`${Config.API_BASE}/api/vault`, { method: 'DELETE' }).catch(() => {});
      await refreshVaultInfo();
    }

    const m = byId('purgeModal');
    if (m) m.classList.remove('open');
    state.step = 1;
    renderAll();
    showToast(alsoVault ? 'すべての写真・データと専用ローカルフォルダのファイルを消去しました。' : 'アプリ内のすべての写真とデータを消去しました。');
  });

  applyFontScale(state.fontScale);
  renderGraduationControls();
  const loaded = Storage.loadReports(state.graduationDate);
  state.reports = loaded.reports;
  if (state.reports.length > 0) state.selectedReportId = state.reports[0].id;
  if (loaded.expiredDeleted) {
    const label = Storage.formatDateWithWeekday ? Storage.formatDateWithWeekday(state.graduationDate) : state.graduationDate;
    showToast(`卒業時期（${label}）を経過していたため保存データを自動削除しました。`);
  }
  renderAll();
  checkAiStatus(true);
  refreshVaultInfo();
  startInboxPolling();
  setInterval(() => {
    if (Storage.isGradExpired(state.graduationDate)) {
      applyGraduationDateChange(state.graduationDate);
    }
  }, 60000);

  if (missingIds.length > 0) {
    const banner = document.getElementById('step1Banner');
    if (banner) {
      banner.textContent = `【確認】index.html の一部（${missingIds.slice(0, 5).join(', ')}）が古い可能性があります。最新の index.html を保存して Ctrl+Shift+R で更新してください。`;
      banner.classList.remove('hidden');
    }
  }
})();
