window.SmartGansho = window.SmartGansho || {};

window.SmartGansho.MaskEditor = (() => {
  function initMaskSurface({ surfaceEl, draftBoxEl, getIsMaskMode, getSelectedDoc, onChanged }) {
    let dragStart = null;
    let dragCurrent = null;

    const getPt = (cx, cy) => {
      const r = surfaceEl.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, r.width ? (cx - r.left) / r.width : 0)),
        y: Math.max(0, Math.min(1, r.height ? (cy - r.top) / r.height : 0)),
      };
    };

    surfaceEl.onpointerdown = (e) => {
      if (!getIsMaskMode() || !getSelectedDoc()) return;
      surfaceEl.setPointerCapture(e.pointerId);
      dragStart = dragCurrent = getPt(e.clientX, e.clientY);
    };

    surfaceEl.onpointermove = (e) => {
      if (!dragStart) return;
      dragCurrent = getPt(e.clientX, e.clientY);
      draftBoxEl.classList.remove('hidden');
      draftBoxEl.style.left = `${Math.min(dragStart.x, dragCurrent.x) * 100}%`;
      draftBoxEl.style.top = `${Math.min(dragStart.y, dragCurrent.y) * 100}%`;
      draftBoxEl.style.width = `${Math.abs(dragCurrent.x - dragStart.x) * 100}%`;
      draftBoxEl.style.height = `${Math.abs(dragCurrent.y - dragStart.y) * 100}%`;
    };

    surfaceEl.onpointerup = () => {
      draftBoxEl.classList.add('hidden');
      if (dragStart && dragCurrent) {
        const w = Math.abs(dragCurrent.x - dragStart.x);
        const h = Math.abs(dragCurrent.y - dragStart.y);
        if (w >= 0.015 && h >= 0.015) {
          const cur = getSelectedDoc();
          if (cur) {
            cur.redactions.push({
              x: Math.min(dragStart.x, dragCurrent.x),
              y: Math.min(dragStart.y, dragCurrent.y),
              width: w,
              height: h,
            });
          }
        }
      }
      dragStart = dragCurrent = null;
      if (onChanged) onChanged();
    };
  }

  function prepareImage(dataUrl, redactions) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        // 手書き文字や薄い鉛筆文字が潰れないよう1600pxまで維持
        const maxSide = 1600;
        let w = img.width, h = img.height;
        if (w > maxSide || h > maxSide) {
          if (w >= h) { h = Math.round(h * maxSide / w); w = maxSide; }
          else { w = Math.round(w * maxSide / h); h = maxSide; }
        }
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);

        // 薄い鉛筆を濃くし、蛍光ペン・紙のくすみを軽く飛ばして読み取りやすくする
        if ('filter' in ctx) {
          ctx.filter = 'contrast(1.18) brightness(1.04)';
        }
        ctx.drawImage(img, 0, 0, w, h);
        if ('filter' in ctx) {
          ctx.filter = 'none';
        }

        ctx.fillStyle = '#000000';
        (redactions || []).forEach((r) => ctx.fillRect(r.x * w, r.y * h, r.width * w, r.height * h));
        resolve(cv.toDataURL('image/jpeg', 0.92));
      };
      img.onerror = () => reject(new Error('画像変換に失敗しました'));
      img.src = dataUrl;
    });
  }

  function createSampleDocs() {
    const samples = [
      {
        fileName: 'サンプル_青葉_陽太.png',
        no: '1001', genderText: '性別: 男性', name: '青葉 陽太', kana: 'アオバ ヨウタ',
        birth: '2011年5月18日', school: '星野市立 第一中学校',
        club: 'サッカー部（地区大会準優勝）', council: '生徒会書記 / 漢字検定3級',
        reason: '情報処理を学び地域に貢献したい。',
        notes: '責任感が強く、周囲と協力して課題に取り組める。',
      },
      {
        fileName: 'サンプル_高嶺_花子.png',
        no: '1002', genderText: '性別: 女性', name: '高嶺 花子', kana: 'タカミネ ハナコ',
        birth: '2011年8月12日', school: '桜ヶ丘市立 南中学校',
        club: '吹奏楽部（部長）', council: '図書委員長 / 英語検定準2級',
        reason: 'AIやデータ活用に興味があるため。',
        notes: '計画的に学習を進め、行事でも主体的に活躍した。',
      },
      {
        fileName: 'サンプル_朝倉_健太.png',
        no: '1003', genderText: '', name: '朝倉 健太', kana: 'アサクラ ケンタ',
        birth: '2011年11月3日', school: '緑ヶ丘中学校',
        club: '陸上部（長距離）', council: '保健委員 / 情報処理技能検定3級',
        reason: 'ものづくりとプログラミングを学びたい。',
        notes: '粘り強く努力を続け、礼儀正しい生活態度である。',
      },
    ];
    return samples.map((s, idx) => {
      const cv = document.createElement('canvas');
      cv.width = 760; cv.height = 640;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 760, 640);
      ctx.strokeStyle = '#334155'; ctx.lineWidth = 2; ctx.strokeRect(24, 24, 712, 592);
      ctx.fillStyle = '#0f172a'; ctx.font = 'bold 22px sans-serif';
      ctx.fillText('令和9年度 生徒調査書（架空サンプル）', 48, 64);
      ctx.font = '17px sans-serif';
      ctx.fillText(s.genderText ? `受検番号: ${s.no}    ${s.genderText}` : `受検番号: ${s.no}`, 48, 108);
      ctx.fillText(`氏名: ${s.name}（${s.kana}）`, 48, 140);
      ctx.fillText(`生年月日: ${s.birth}`, 48, 172);
      ctx.fillText(`出身中学校: ${s.school}`, 48, 204);
      ctx.fillText('第1学年 欠席日数 0 / 遅刻 1 / 早退 0', 48, 246);
      ctx.fillText('第2学年 欠席日数 2 / 遅刻 0 / 早退 0 / 理由: 体調不良', 48, 276);
      ctx.fillText('第3学年 欠席日数 1 / 遅刻 0 / 早退 0', 48, 306);
      ctx.fillText('1年評定: 国語3 社会4 数学4 理科4 音楽3 美術3 保体4 技家4 英語4', 48, 350);
      ctx.fillText('2年評定: 国語4 社会4 数学4 理科4 音楽4 美術4 保体4 技家4 英語4', 48, 380);
      ctx.fillText('3年評定: 国語4 社会4 数学5 理科4 音楽3 美術4 保体4 技家4 英語5', 48, 410);
      ctx.fillText(`部活動: ${s.club}`, 48, 456);
      ctx.fillText(`生徒会・資格: ${s.council}`, 48, 488);
      ctx.fillText(`志望理由: ${s.reason}`, 48, 520);
      ctx.fillText(`総合所見: ${s.notes}`, 48, 552);
      return {
        id: `smp-${Date.now()}-${idx}`,
        fileName: s.fileName,
        rawDataUrl: cv.toDataURL('image/png'),
        redactions: [],
      };
    });
  }

  return { initMaskSurface, prepareImage, createSampleDocs };
})();
