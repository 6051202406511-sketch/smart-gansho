window.SmartGansho = window.SmartGansho || {};

window.SmartGansho.HallucinationGuard = (() => {
  const RARE_CONFUSABLE_RE = /[釆曰戌戍戎夭朿夬乄匕匚匸卩厶廾弋彐攴毋毌爿癶禸虍聿舛豸龠耒耂歹殳毚]/g;
  const NON_JP_VARIANT_RE = /[们这为说对开关时间话请谢没过还进发见长东车马风龙师书體國學會萬廣實寫圖應當經總號處區變點關開門問題讀賣買來]/g;
  const UNKNOWN_SYMBOL_RE = /[?？□■◆◇]/g;
  const KANA_IN_KANJI_RE = /(?<=[\u4E00-\u9FFF])[カロニエタトヘハ](?![\u30A1-\u30F6ー])|(?<![\u30A1-\u30F6ー])[ロエタ](?=[\u4E00-\u9FFF])/g;
  const KANJI_IN_KANA_RE = /(?<=[\u30A1-\u30F6ー])[力口二工夕八ト一](?=[\u30A1-\u30F6ー])/g;
  const REPEAT_LOOP_RE = /(.{4,20})\1{2,}/;

  const ODD_PARTICLE_DESU_RE = /(?<![のはまど])[がをにへと]です/;
  const ODD_DOUBLE_PARTICLE_RE = /([がをにへとで])\1/;
  const ODD_SMALL_TSU_RE = /っ(?:[ぁ-ぉゃ-ょゎ]|です|ます|だ[。、\s]|が[。、\s]|$)/;
  const ODD_LEADING_SMALL_RE = /(?:^|[\s、。「])[ぁぃぅぇぉっゃゅょァィゥェォッャュョー]/;
  const ODD_TRAILING_CUT_RE = /[をがにへでとっゃゅょぁぃぅぇぉ]$/;
  const ODD_BROKEN_KANA_SPACE_RE = /(?<=[ぁ-ん])\s+(?=[ぁ-ん]{1,2}(?:\s|[。、]|$))/;

  function uniqueChars(matches) {
    return Array.from(new Set(matches || []));
  }

  function scanText(text, { isSentence = false } = {}) {
    const s = String(text || '').trim();
    const suspects = [];
    const reasons = [];

    const unknown = uniqueChars(s.match(UNKNOWN_SYMBOL_RE));
    if (unknown.length) {
      suspects.push(...unknown);
      reasons.push(`読み取れなかった記号（${unknown.join(' ')}）が含まれています`);
    }
    const rare = uniqueChars(s.match(RARE_CONFUSABLE_RE));
    if (rare.length) {
      suspects.push(...rare);
      reasons.push(`誤認識されやすい珍しい漢字（${rare.join(' ')}）が含まれています（例: 来↔釆）`);
    }
    const variants = uniqueChars(s.match(NON_JP_VARIANT_RE));
    if (variants.length) {
      suspects.push(...variants);
      reasons.push(`簡体字・旧字体（${variants.join(' ')}）が混ざっています`);
    }
    const kanaMix = uniqueChars(s.match(KANA_IN_KANJI_RE));
    if (kanaMix.length) {
      suspects.push(...kanaMix);
      reasons.push(`漢字の中にカタカナ（${kanaMix.join(' ')}）が紛れています（例: 努力↔努カ）`);
    }
    const kanjiMix = uniqueChars(s.match(KANJI_IN_KANA_RE));
    if (kanjiMix.length) {
      suspects.push(...kanjiMix);
      reasons.push(`カタカナの中に漢字（${kanjiMix.join(' ')}）が紛れています`);
    }
    if (REPEAT_LOOP_RE.test(s)) {
      reasons.push('同じ言葉が不自然に繰り返されています（AIの誤読ループ疑い）');
    }

    if (isSentence && s.length > 0) {
      const mOddDesu = s.match(ODD_PARTICLE_DESU_RE);
      if (mOddDesu) reasons.push(`不自然な日本語表現（「${mOddDesu[0]}」など文字抜け・誤読の可能性）があります`);
      const mDup = s.match(ODD_DOUBLE_PARTICLE_RE);
      if (mDup) reasons.push(`同じ助詞の重複（「${mDup[0]}」）があります`);
      if (ODD_SMALL_TSU_RE.test(s)) reasons.push('「っ」の後ろの文字が抜けておかしな言葉になっている可能性があります');
      if (ODD_LEADING_SMALL_RE.test(s)) reasons.push('文や語の先頭に小さい「っ・ゃ」や「ー」が来ており文字抜けの可能性があります');
      if (ODD_TRAILING_CUT_RE.test(s)) reasons.push('文章が途中で途切れている可能性があります');
      if (ODD_BROKEN_KANA_SPACE_RE.test(s)) reasons.push('ひらがなが空白で途切れている箇所があります');
    }

    return { suspects: Array.from(new Set(suspects)), reasons };
  }

  function inspectReport(rep) {
    const aiUncertain = new Set(rep.uncertainFields || []);
    const uncertainFields = new Set(aiUncertain);
    const fieldKinds = {};
    const warnings = [];

    const markKind = (field, kind) => {
      if (!field) return;
      uncertainFields.add(field);
      const priority = { warn: 3, uncertain: 2, empty: 1 };
      const cur = fieldKinds[field];
      if (!cur || priority[kind] > priority[cur]) fieldKinds[field] = kind;
    };

    const addWarn = (field, label, message, suspects = [], severity = 'high', kind = 'warn') => {
      markKind(field, kind);
      warnings.push({ field, label, message, suspects, severity, kind });
    };

    const textTargets = [
      ['studentInfo.examNumber', '受検番号', rep.studentInfo?.examNumber, false],
      ['studentInfo.name', '氏名', rep.studentInfo?.name, false],
      ['studentInfo.nameKana', 'フリガナ', rep.studentInfo?.nameKana, false],
      ['studentInfo.birthDate', '生年月日', rep.studentInfo?.birthDate, false],
      ['studentInfo.middleSchoolName', '出身中学校名', rep.studentInfo?.middleSchoolName, false],
      ['activities.clubActivity', '部活動・実績', rep.activities?.clubActivity, true],
      ['activities.studentCouncil', '生徒会・資格等', rep.activities?.studentCouncil, true],
      ['remarks.recommendationReason', '志望理由・推薦理由', rep.remarks?.recommendationReason, true],
      ['remarks.comprehensiveNotes', '総合所見・特記事項', rep.remarks?.comprehensiveNotes, true],
    ];

    textTargets.forEach(([field, label, val, isSentence]) => {
      const trimmed = String(val || '').trim();
      if (!trimmed) {
        addWarn(field, label, `${label}：未記入（または読み取れませんでした）`, [], 'medium', 'empty');
        return;
      }
      const { suspects, reasons } = scanText(trimmed, { isSentence });
      if (reasons.length > 0) {
        addWarn(field, label, `${label}：${reasons.join(' / ')}`, suspects, 'high', 'warn');
      } else if (aiUncertain.has(field)) {
        addWarn(field, label, `${label}：文字が薄い・崩れているためAIが「不安です（一応記入）」と報告しています`, [], 'medium', 'uncertain');
      }
    });

    // 出欠チェック（取り違え・同じ日数のコピー検知含む）
    const nonEmptyReasons = [];
    const attendedList = [];
    ['grade1', 'grade2', 'grade3'].forEach((gk, idx) => {
      const g = rep.attendance?.[gk] || {};
      const reason = String(g.reason || '').trim();
      const attDays = Number(g.attendedDays || 0);
      const abs = Number(g.absentDays || 0);
      const late = Number(g.lateCount || 0);
      const early = Number(g.earlyLeaveCount || 0);
      const totalEvents = abs + late + early;
      const attField = `attendance.${gk}`;

      if (attDays > 0) attendedList.push({ gk, idx, val: attDays });
      if (attDays > 250) {
        addWarn(attField, `${idx + 1}年出席日数`, `${idx + 1}年次の出席日数（${attDays}日）が年間授業日数を超えています`, [], 'high', 'warn');
      }
      if ((abs > 0 && attDays > 0 && abs > attDays) || (attDays === 0 && abs >= 30)) {
        addWarn(attField, `${idx + 1}年出欠`, `${idx + 1}年次：出席日数（${attDays}日）と欠席日数（${abs}日）を取り違えている可能性があります（[⇄]で即入替可）`, [], 'high', 'warn');
      } else if (abs > 120) {
        addWarn(attField, `${idx + 1}年欠席日数`, `${idx + 1}年欠席日数が ${abs}日 と大きすぎます`, [], 'high', 'warn');
      }

      if (reason) {
        nonEmptyReasons.push({ gk, idx, text: reason });
        const { suspects, reasons } = scanText(reason, { isSentence: true });
        if (reasons.length > 0) addWarn(attField, `${idx + 1}年欠席理由`, `${idx + 1}年欠席理由：${reasons.join(' / ')}`, suspects, 'high', 'warn');
        if (totalEvents === 0) {
          addWarn(attField, `${idx + 1}年出欠`, `${idx + 1}年次は欠席・遅刻・早退がすべて0なのに理由（「${reason}」）が入っています（不要なら [×]）`, [], 'high', 'warn');
        }
      } else if (abs > 0 && abs <= 100) {
        addWarn(attField, `${idx + 1}年出欠`, `${idx + 1}年次に欠席（${abs}日）がありますが理由が空欄です`, [], 'medium', 'warn');
      }
    });

    // 同じ出席日数（例: 188日が1〜3年全部）がコピーされている場合を警告
    const attCounts = {};
    attendedList.forEach((x) => { attCounts[x.val] = (attCounts[x.val] || 0) + 1; });
    attendedList.forEach((x) => {
      if (attCounts[x.val] >= 2) {
        addWarn(`attendance.${x.gk}`, `${x.idx + 1}年出席日数`, `${x.idx + 1}年次：複数の学年にまったく同じ出席日数（${x.val}日）が入っています（3年のみの記載をAIが他学年へコピーした可能性があります）`, [], 'high', 'warn');
      }
    });

    const reasonCounts = {};
    nonEmptyReasons.forEach((x) => { reasonCounts[x.text] = (reasonCounts[x.text] || 0) + 1; });
    nonEmptyReasons.forEach((x) => {
      if (reasonCounts[x.text] >= 2) {
        addWarn(`attendance.${x.gk}`, `${x.idx + 1}年欠席理由`, `${x.idx + 1}年次：複数の学年にまったく同じ理由（「${x.text}」）が入っています（不要なら [×]）`, [], 'high', 'warn');
      }
    });

    const gender = rep.studentInfo?.gender || '未記載';
    const rawText = rep.rawOcrText || '';
    if (!rep.genderManualVerified) {
      if (gender === '未記載') {
        addWarn('studentInfo.gender', '性別', '性別：未記載（書類に記載がなければこのままで問題ありません）', [], 'medium', 'empty');
      } else {
        const ev = String(rep.genderEvidence || '');
        if (!ev || !/(?:男|女|その他|M|F|male|female)/i.test(ev) || /(?:名前|氏名|推測)/.test(ev)) {
          addWarn('studentInfo.gender', '性別', `性別が「${gender}」になっていますが明確な根拠がありません（名前からの推測に注意）`, [], 'high', 'warn');
        }
      }
      if (rawText && /男/.test(rawText) && /女/.test(rawText)) {
        addWarn('studentInfo.gender', '性別', '性別：「男・女」の丸囲み様式の可能性があります。原本と見比べてください', [], 'medium', 'uncertain');
      }
    }

    const name = (rep.studentInfo?.name || '').trim();
    if (name && /[0-9０-９]/.test(name)) addWarn('studentInfo.name', '氏名', '氏名に数字が混ざっています', [], 'high', 'warn');

    const kana = (rep.studentInfo?.nameKana || '').trim();
    if (kana && /[^ァ-ヶー・\s　]/.test(kana)) addWarn('studentInfo.nameKana', 'フリガナ', 'フリガナに全角カタカナ以外の文字が混ざっています', [], 'high', 'warn');

    const birth = (rep.studentInfo?.birthDate || '').trim();
    if (birth && !/\d/.test(birth)) addWarn('studentInfo.birthDate', '生年月日', '生年月日に数字が含まれていません', [], 'high', 'warn');

    const school = (rep.studentInfo?.middleSchoolName || '').trim();
    if (school && !/(?:中|校|学園|義務|中等)/.test(school)) addWarn('studentInfo.middleSchoolName', '出身中学校名', '出身中学校名：学校名らしい語が見当たりません', [], 'high', 'warn');

    // 評定のチェック（抜け ＋ 1〜3年完全コピー検知！）
    const anyGradeAtAll = (rep.grades || []).some((g) => g.grade1 !== null || g.grade2 !== null || g.grade3 !== null);
    if (!anyGradeAtAll) {
      addWarn('grades', '成績・評定', '成績・評定：未記入（または読み取れませんでした）', [], 'medium', 'empty');
    } else {
      if (aiUncertain.has('grades')) addWarn('grades', '成績・評定', '成績・評定：一部が薄くAIが「不安です」と報告しています（原本確認）', [], 'medium', 'uncertain');

      const filledGrades = (rep.grades || []).filter((g) => g.grade1 !== null && g.grade2 !== null && g.grade3 !== null);
      if (filledGrades.length >= 3 && filledGrades.every((g) => g.grade1 === g.grade2 && g.grade2 === g.grade3)) {
        addWarn(
          'grades',
          '成績・評定',
          '1年・2年・3年の評定がすべての教科でまったく同じ数字になっています（3年次のみの願書をAIが1・2年にもコピーした可能性があります。右上の「1・2年を空欄にする」ボタンで消せます）',
          [],
          'high',
          'warn',
        );
      }

      ['grade1', 'grade2', 'grade3'].forEach((gk, idx) => {
        const vals = (rep.grades || []).map((g) => g[gk]).filter((v) => v !== null && v !== undefined);
        if (vals.length > 0 && vals.length < 9) {
          addWarn('grades', `${idx + 1}年評定`, `${idx + 1}年次の評定に未入力（${9 - vals.length}教科）があります`, [], 'medium', 'uncertain');
        }
      });
      (rep.grades || []).forEach((g) => {
        const nums = [g.grade1, g.grade2, g.grade3].filter((v) => v !== null && v !== undefined);
        if (nums.length >= 2) {
          const diff = Math.max(...nums) - Math.min(...nums);
          if (diff >= 3) addWarn('grades', `${g.subject}の評定`, `${g.subject}の学年間の評定差が ${diff} あります（数字の誤読確認）`, [], 'medium', 'warn');
        }
      });
    }

    return { uncertainFields, fieldKinds, warnings };
  }

  return { inspectReport, scanText };
})();
