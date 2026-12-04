window.SmartGansho = window.SmartGansho || {};

window.SmartGansho.HallucinationGuard = (() => {
  const RARE_CONFUSABLE_RE = /[釆曰戌戍戎夭朿夬乄匕匚匸卩厶廾弋彐攴毋毌爿癶禸虍聿舛豸龠耒耂歹殳毚]/g;
  const NON_JP_VARIANT_RE = /[们这为说对开关时间话请谢没过还进发见长东车马风龙师书體國學會萬廣實寫圖應當經總號處區變點關開門問題讀賣買來]/g;
  const UNKNOWN_SYMBOL_RE = /[?？□■◆◇]/g;
  const KANA_IN_KANJI_RE = /(?<=[\u4E00-\u9FFF])[カロニエタトヘハ](?![\u30A1-\u30F6ー])|(?<![\u30A1-\u30F6ー])[ロエタ](?=[\u4E00-\u9FFF])/g;
  const KANJI_IN_KANA_RE = /(?<=[\u30A1-\u30F6ー])[力口二工夕八ト一](?=[\u30A1-\u30F6ー])/g;
  const REPEAT_LOOP_RE = /(.{4,20})\1{2,}/;

  function uniqueChars(matches) {
    return Array.from(new Set(matches || []));
  }

  function scanText(text) {
    const s = String(text || '');
    const suspects = [];
    const reasons = [];

    const unknown = uniqueChars(s.match(UNKNOWN_SYMBOL_RE));
    if (unknown.length) {
      suspects.push(...unknown);
      reasons.push(`判読不能の記号（${unknown.join(' ')}）が含まれています`);
    }

    const rare = uniqueChars(s.match(RARE_CONFUSABLE_RE));
    if (rare.length) {
      suspects.push(...rare);
      reasons.push(`誤認識されやすい珍しい漢字（${rare.join(' ')}）が含まれています（例: 来↔釆 など）`);
    }

    const variants = uniqueChars(s.match(NON_JP_VARIANT_RE));
    if (variants.length) {
      suspects.push(...variants);
      reasons.push(`簡体字・旧字体（${variants.join(' ')}）が混ざっています`);
    }

    const kanaMix = uniqueChars(s.match(KANA_IN_KANJI_RE));
    if (kanaMix.length) {
      suspects.push(...kanaMix);
      reasons.push(`漢字の中にカタカナ（${kanaMix.join(' ')}）が紛れている可能性があります（例: 努力↔努カ）`);
    }

    const kanjiMix = uniqueChars(s.match(KANJI_IN_KANA_RE));
    if (kanjiMix.length) {
      suspects.push(...kanjiMix);
      reasons.push(`カタカナの中に漢字（${kanjiMix.join(' ')}）が紛れている可能性があります`);
    }

    if (REPEAT_LOOP_RE.test(s)) {
      reasons.push('同じ言葉が不自然に繰り返されています（AIの誤読ループ疑い）');
    }

    return { suspects: Array.from(new Set(suspects)), reasons };
  }

  function inspectReport(rep) {
    const uncertainFields = new Set(rep.uncertainFields || []);
    const warnings = [];

    const addWarn = (field, label, message, suspects = [], severity = 'high') => {
      if (field) uncertainFields.add(field);
      warnings.push({ field, label, message, suspects, severity });
    };

    const textTargets = [
      ['studentInfo.examNumber', '受検番号', rep.studentInfo?.examNumber],
      ['studentInfo.name', '氏名', rep.studentInfo?.name],
      ['studentInfo.nameKana', 'フリガナ', rep.studentInfo?.nameKana],
      ['studentInfo.birthDate', '生年月日', rep.studentInfo?.birthDate],
      ['studentInfo.middleSchoolName', '出身中学校名', rep.studentInfo?.middleSchoolName],
      ['activities.clubActivity', '部活動・実績', rep.activities?.clubActivity],
      ['activities.studentCouncil', '生徒会・資格等', rep.activities?.studentCouncil],
      ['remarks.recommendationReason', '志望理由・推薦理由', rep.remarks?.recommendationReason],
      ['remarks.comprehensiveNotes', '総合所見・特記事項', rep.remarks?.comprehensiveNotes],
    ];

    textTargets.forEach(([field, label, val]) => {
      const { suspects, reasons } = scanText(val);
      if (reasons.length > 0) {
        addWarn(field, label, `${label}：${reasons.join(' / ')}`, suspects, 'high');
      }
    });

    ['grade1', 'grade2', 'grade3'].forEach((gk, idx) => {
      const reason = rep.attendance?.[gk]?.reason || '';
      const { suspects, reasons } = scanText(reason);
      if (reasons.length > 0) {
        addWarn('attendance', `${idx + 1}年欠席理由`, `${idx + 1}年欠席理由：${reasons.join(' / ')}`, suspects, 'high');
      }
      const abs = Number(rep.attendance?.[gk]?.absentDays || 0);
      if (abs > 120) {
        addWarn('attendance', `${idx + 1}年欠席日数`, `${idx + 1}年欠席日数が ${abs}日 と大きすぎます（桁の誤読確認）`, [], 'high');
      }
    });

    // 性別ハルシネーション（名前からの勝手な推測・丸囲み見誤り）チェック
    const gender = rep.studentInfo?.gender || '未記載';
    const rawText = rep.rawOcrText || '';
    if (!rep.genderManualVerified) {
      if (uncertainFields.has('studentInfo.gender')) {
        addWarn(
          'studentInfo.gender',
          '性別',
          '性別：記載が曖昧、または名前からの推測を防ぎ「未記載」にしました。原本の性別欄を確認してください',
          [],
          'high',
        );
      } else if (gender !== '未記載') {
        const ev = String(rep.genderEvidence || '');
        if (!ev || !/(?:男|女|その他|M|F|male|female)/i.test(ev) || /(?:名前|氏名|推測)/.test(ev)) {
          addWarn(
            'studentInfo.gender',
            '性別',
            `性別が「${gender}」になっていますが明確な根拠がありません（名前からの推測に注意）`,
            [],
            'high',
          );
        }
      }
      if (rawText && /男/.test(rawText) && /女/.test(rawText)) {
        addWarn(
          'studentInfo.gender',
          '性別',
          '性別：「男・女」の丸囲み様式の可能性があります。原本の丸印と見比べてください',
          [],
          'medium',
        );
      }
    }

    const name = (rep.studentInfo?.name || '').trim();
    if (!name) {
      addWarn('studentInfo.name', '氏名', '氏名が未入力です', [], 'medium');
    } else if (/[0-9０-９]/.test(name)) {
      addWarn('studentInfo.name', '氏名', '氏名に数字が混ざっています', [], 'high');
    }

    const kana = (rep.studentInfo?.nameKana || '').trim();
    if (!kana) {
      addWarn('studentInfo.nameKana', 'フリガナ', 'フリガナが未入力です', [], 'medium');
    } else if (!/^[ぁ-んァ-ヶー・\s　]+$/.test(kana)) {
      addWarn('studentInfo.nameKana', 'フリガナ', 'フリガナにカナ・ひらがな以外の文字が混ざっています', [], 'high');
    }

    const birth = (rep.studentInfo?.birthDate || '').trim();
    if (!birth) {
      addWarn('studentInfo.birthDate', '生年月日', '生年月日が未入力です', [], 'medium');
    } else if (!/\d/.test(birth)) {
      addWarn('studentInfo.birthDate', '生年月日', '生年月日に数字が含まれていません', [], 'high');
    }

    const school = (rep.studentInfo?.middleSchoolName || '').trim();
    if (!school) {
      addWarn('studentInfo.middleSchoolName', '出身中学校名', '出身中学校名が未入力です', [], 'medium');
    } else if (!/(?:中|校|学園|義務|中等)/.test(school)) {
      addWarn('studentInfo.middleSchoolName', '出身中学校名', '学校名らしい語（中学・校など）が見当たりません', [], 'high');
    }

    ['grade1', 'grade2', 'grade3'].forEach((gk, idx) => {
      const vals = (rep.grades || []).map((g) => g[gk]).filter((v) => v !== null && v !== undefined);
      if (vals.length > 0 && vals.length < 9) {
        addWarn('grades', `${idx + 1}年評定`, `${idx + 1}年次の評定に読み取り漏れ（未入力 ${9 - vals.length}教科）があります`, [], 'medium');
      }
    });

    (rep.grades || []).forEach((g) => {
      const nums = [g.grade1, g.grade2, g.grade3].filter((v) => v !== null && v !== undefined);
      if (nums.length >= 2) {
        const diff = Math.max(...nums) - Math.min(...nums);
        if (diff >= 3) {
          addWarn('grades', `${g.subject}の評定`, `${g.subject}の学年間の評定差が ${diff} あります（数字の誤読がないか確認）`, [], 'medium');
        }
      }
    });

    return { uncertainFields, warnings };
  }

  return { inspectReport, scanText };
})();
