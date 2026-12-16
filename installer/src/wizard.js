(() => {
  'use strict';
  const BOOT = __BOOT__;
  const $ = id => document.getElementById(id);

  const M = {
    ko: {
      close: '닫기',
      h1: '반가워요! 몰입로그예요',
      h1Up: '다시 만났네요! 몰입로그',
      lead: '작은 집중이 기록이 되는 시간 · 로그인 없이 바로 시작해요',
      leadUp: '기존 작업 기록·설정·캐릭터를 그대로 유지하며 업데이트해요',
      upTagDiff: v => `✦ v${v} 감지 · 기록·캐릭터 그대로 유지`,
      upTagSame: v => `✦ v${v} 설치됨 · 기록·캐릭터 그대로 유지`,
      auto: 'Windows 켤 때 자동 실행',
      autoS: '트레이에서 조용히 집중 준비를 기다려요',
      desk: '바탕 화면에 바로 가기 두기',
      deskS: '시작 메뉴에는 기본으로 쏙 들어가요',
      go: '지금 바로 설치하기',
      goUp: '기록 유지하며 업데이트',
      goSame: '기록 유지하며 다시 설치',
      busyH: '몰리가 자리를 정리하고 있어요!',
      stepVerify: '설치 파일 무결성(SHA-256) 확인 중 · 1 / 3',
      stepInstall: '몰입로그 파일을 안전하게 배치하는 중 · 2 / 3',
      stepOptions: '시작 메뉴·자동 실행 옵션을 적용하는 중 · 3 / 3',
      busyNote: '설치가 끝날 때까지 창을 닫지 말고 잠시만 기다려 주세요.',
      doneH: '짜잔! 집중할 준비가 끝났어요',
      doneHUp: '업데이트를 마쳤어요!',
      doneOk: '첫 번째 프로젝트를 고르고 가벼운 마음으로 시작해 보세요.',
      doneUp: '익숙한 기록과 캐릭터는 그대로! 바로 이어서 집중해 보세요.',
      launch: '몰입로그 시작하기',
      launchErrH: '설치는 끝났어요!',
      launchErrS: '자동 실행에 실패했어요. 시작 메뉴에서 몰입로그를 열어 주세요.',
      optErrH: '앗, 시작 설정이 살짝 꼬였어요',
      optErrS: '몰입로그 본체는 안전하게 설치됐어요. 옵션만 다시 적용해 보세요.',
      retryOpt: '옵션만 다시 적용',
      errH: '앗, 설치가 잠시 멈췄어요',
      errMissing: '내장 설치 파일이 없습니다. 공식 배포 파일(shrimpdev.win)을 사용해 주세요.',
      errIntegrity: '설치 파일이 손상되었어요. 공식 사이트에서 다시 내려받아 주세요.',
      errExtract: '임시 폴더 권한이나 저장 공간이 부족해요. 확인 후 다시 시도해 주세요.',
      errStart: '설치 엔진을 시작하지 못했어요. 보안 프로그램이나 권한을 확인해 주세요.',
      errFailed: '설치를 완료하지 못했어요. 실행 중인 몰입로그를 닫고 다시 시도해 주세요.',
      retry: '다시 시도하기',
      licH: 'GPL-3.0 오픈소스 라이선스',
      licBody:
        'GNU GENERAL PUBLIC LICENSE · Version 3, 29 June 2007\n\n' +
        'Copyright © 2026 shrimpdev · Molliplog (com.molliplog.app)\n' +
        '몰입로그는 GNU GPL-3.0-only 라이선스로 자유롭게 사용하고 수정할 수 있습니다.\n' +
        '배포 시 같은 라이선스와 저작권 표시를 유지하고 소스 코드를 제공해야 합니다.\n' +
        '모든 타이머·기록·캐릭터는 내 PC에 로컬 우선으로 저장됩니다.\n' +
        '공식 배포 사이트: https://shrimpdev.win/ko/programs/molliplog/',
      licOk: '확인했어요',
      pillReady: '집중 준비',
      pillUp: '업데이트 감지',
      pillBusy: '설치 진행 중',
      pillDone: '설치 완료',
      pillErr: '확인 필요'
    },
    en: {
      close: 'Close',
      h1: 'Say hi to Molliplog!',
      h1Up: 'Welcome back to Molliplog',
      lead: 'A cozy desk timer & local work log · Ready offline',
      leadUp: 'Updates safely while keeping all records, settings and characters',
      upTagDiff: v => `✦ v${v} found · Records & characters preserved`,
      upTagSame: v => `✦ v${v} installed · Records & characters preserved`,
      auto: 'Start with Windows',
      autoS: 'Waits quietly in your system tray',
      desk: 'Add desktop shortcut',
      deskS: 'Start Menu shortcut is always included',
      go: 'Install Molliplog',
      goUp: 'Update Safely Now',
      goSame: 'Reinstall Safely Now',
      busyH: 'Molly is setting up your desk!',
      stepVerify: 'Verifying SHA-256 package integrity · 1 / 3',
      stepInstall: 'Unpacking Molliplog safely · 2 / 3',
      stepOptions: 'Applying shortcuts & startup options · 3 / 3',
      busyNote: 'Please wait a moment until setup finishes.',
      doneH: "Ta-da! You're ready to focus!",
      doneHUp: 'Update complete!',
      doneOk: 'Pick your first project and start small.',
      doneUp: 'Your records and companions are right where you left them.',
      launch: 'Launch Molliplog',
      launchErrH: 'Molliplog is installed!',
      launchErrS: 'Could not launch automatically. Open Molliplog from the Start menu.',
      optErrH: 'Oops, startup options hiccuped',
      optErrS: 'Molliplog is safely installed—retry startup options only below.',
      retryOpt: 'Retry Options Only',
      errH: 'Setup ran into a problem',
      errMissing: 'No embedded installer payload found. Download the official package.',
      errIntegrity: 'The installer package is damaged. Please download a fresh copy.',
      errExtract: 'Check temporary folder permissions and free disk space, then retry.',
      errStart: 'Could not launch the installer engine. Check security software.',
      errFailed: 'Setup could not complete. Close running Molliplog windows and retry.',
      retry: 'Try Again',
      licH: 'GPL-3.0 Open Source License',
      licBody:
        'GNU GENERAL PUBLIC LICENSE · Version 3, 29 June 2007\n\n' +
        'Copyright © 2026 shrimpdev · Molliplog (com.molliplog.app)\n' +
        'Licensed under GNU GPL-3.0-only. You may freely use, study, modify and share.\n' +
        'Provided without warranty to the extent permitted by applicable law.\n' +
        'Official downloads: https://shrimpdev.win/en/programs/molliplog/',
      licOk: 'Got it',
      pillReady: 'Focus ready',
      pillUp: 'Update ready',
      pillBusy: 'Installing',
      pillDone: 'All set!',
      pillErr: 'Action needed'
    },
    ja: {
      close: '閉じる',
      h1: 'こんにちは！Molliplog',
      h1Up: 'おかえりなさい Molliplog',
      lead: '小さな集中が記録になるタイマー · ログイン不要',
      leadUp: 'これまでの記録・設定・キャラクターを保ったまま更新します',
      upTagDiff: v => `✦ v${v} 検出 · 記録とキャラを安全に保持`,
      upTagSame: v => `✦ v${v} 導入済み · 記録とキャラを安全に保持`,
      auto: 'Windows起動時に自動実行',
      autoS: 'トレイで静かに待機します',
      desk: 'デスクトップに作成',
      deskS: 'スタートメニューは自動追加されます',
      go: '今すぐインストール',
      goUp: '記録を保ってアップデート',
      goSame: '記録を保って再インストール',
      busyH: 'モリーが準備しています！',
      stepVerify: 'パッケージのSHA-256整合性を確認中 · 1 / 3',
      stepInstall: 'Molliplog を安全に配置しています · 2 / 3',
      stepOptions: 'ショートカットと起動設定を適用中 · 3 / 3',
      busyNote: '完了するまでこのまま少しお待ちください。',
      doneH: '集中の準備ができました！',
      doneHUp: 'アップデート完了！',
      doneOk: '最初のプロジェクトを選んで、気軽に始めましょう。',
      doneUp: 'いつもの記録とキャラはそのまま。すぐ再開できます。',
      launch: 'Molliplog を起動',
      launchErrH: 'インストール完了！',
      launchErrS: '自動起動できませんでした。スタートメニューから開いてください。',
      optErrH: '起動設定がうまくいきませんでした',
      optErrS: '本体の導入は完了済みです。オプションのみ再試行できます。',
      retryOpt: '設定のみ再試行',
      errH: 'インストールが中断されました',
      errMissing: '本体パッケージが含まれていません。公式サイトから入手してください。',
      errIntegrity: 'ファイルが破損しています。再度ダウンロードしてください。',
      errExtract: '一時フォルダーの権限と空き容量を確認して再試行してください。',
      errStart: 'インストーラーを起動できませんでした。権限をご確認ください。',
      errFailed: '完了できませんでした。起動中の Molliplog を閉じて再試行してください。',
      retry: 'もう一度試す',
      licH: 'GPL-3.0 オープンソースライセンス',
      licBody:
        'GNU GENERAL PUBLIC LICENSE · Version 3, 29 June 2007\n\n' +
        'Copyright © 2026 shrimpdev · Molliplog (com.molliplog.app)\n' +
        'GNU GPL-3.0-only の下で自由に使用・改変できます。\n' +
        '法令で認められる範囲で無保証で提供されます。\n' +
        '公式配布サイト: https://shrimpdev.win/ja/programs/molliplog/',
      licOk: '確認しました',
      pillReady: '集中スタンバイ',
      pillUp: '更新を検出',
      pillBusy: '導入中',
      pillDone: '完了！',
      pillErr: '要確認'
    },
    zh: {
      close: '关闭',
      h1: '你好，Molliplog！',
      h1Up: '欢迎回来，Molliplog',
      lead: '让每次专注都留下记录 · 离线本地即刻开始',
      leadUp: '自动保留原有专注记录、设置与自定义角色',
      upTagDiff: v => `✦ 检测到 v${v} · 记录与角色完好保留`,
      upTagSame: v => `✦ 已安装 v${v} · 记录与角色完好保留`,
      auto: '随 Windows 自动启动',
      autoS: '在系统托盘中安静待命',
      desk: '添加桌面快捷方式',
      deskS: '开始菜单会自动创建',
      go: '立即开始安装',
      goUp: '保留数据并更新',
      goSame: '保留数据重新安装',
      busyH: '莫莉正在布置桌面！',
      stepVerify: '正在校验安装包 SHA-256 完整性 · 1 / 3',
      stepInstall: '正在安全部署 Molliplog 文件 · 2 / 3',
      stepOptions: '正在应用快捷方式与自启动选项 · 3 / 3',
      busyNote: '请稍候，安装完成前请勿关闭窗口。',
      doneH: '大功告成！开始专注吧',
      doneHUp: '更新已完成！',
      doneOk: '挑选第一个项目，轻松开启专注时光。',
      doneUp: '熟悉的记录和角色都在，马上继续专注吧。',
      launch: '启动 Molliplog',
      launchErrH: '安装已完成！',
      launchErrS: '未能自动启动，请从开始菜单打开 Molliplog。',
      optErrH: '启动选项出了点小状况',
      optErrS: '主程序已安全安装，只需重试启动选项即可。',
      retryOpt: '仅重试选项',
      errH: '安装未能完成',
      errMissing: '缺少内置安装文件，请使用官方完整安装包。',
      errIntegrity: '安装文件已损坏，请从官网重新下载。',
      errExtract: '请检查临时文件夹权限和磁盘剩余空间后重试。',
      errStart: '无法启动安装程序，请检查安全软件或权限设置。',
      errFailed: '安装已中断，请关闭正在运行的 Molliplog 后重试。',
      retry: '重试',
      licH: 'GPL-3.0 开源许可证',
      licBody:
        'GNU GENERAL PUBLIC LICENSE · Version 3, 29 June 2007\n\n' +
        'Copyright © 2026 shrimpdev · Molliplog (com.molliplog.app)\n' +
        '本软件遵循 GNU GPL-3.0-only 开源许可证，可自由使用与修改。\n' +
        '在法律允许的范围内按“现状”提供，不附带任何担保。\n' +
        '官方下载页: https://shrimpdev.win/zh/programs/molliplog/',
      licOk: '知道了',
      pillReady: '专注就绪',
      pillUp: '发现旧版',
      pillBusy: '安装中',
      pillDone: '已完成',
      pillErr: '需检查'
    }
  };

  let lang = ['ko', 'en', 'ja', 'zh'].includes(BOOT.lang) ? BOOT.lang : 'ko';
  let stage = 'start';
  let errCode = 0;
  let busy = false;
  const installedVersion = BOOT.installedVersion || null;
  const isUpgrade = Boolean(installedVersion);
  const isSameVersion = Boolean(installedVersion && installedVersion === BOOT.version);

  const send = (action, extra = {}) => {
    if (window.ipc && typeof window.ipc.postMessage === 'function') {
      window.ipc.postMessage(JSON.stringify({ action, ...extra }));
    }
  };

  function setTheme(theme) {
    document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  }
  setTheme(BOOT.theme);
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const syncOsTheme = e => setTheme(e.matches ? 'dark' : 'light');
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', syncOsTheme);
  }

  $('o-auto').setAttribute('aria-pressed', String(Boolean(BOOT.autostart)));
  $('o-desk').setAttribute('aria-pressed', String(Boolean(BOOT.desktopShortcut)));
  $('path-val').textContent = BOOT.path;
  $('path-val').title = BOOT.path;

  function activeStepId() {
    if (stage === 'start') return 's-start';
    if (stage === 'license') return 's-lic';
    if (stage === 'verify' || stage === 'installing' || stage === 'options') return 's-busy';
    if (stage === 'done' || stage === 'launchError') return 's-done';
    return 's-err';
  }

  function render() {
    const d = M[lang] || M.ko;
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang;
    busy = stage === 'verify' || stage === 'installing' || stage === 'options';
    const stepId = activeStepId();

    document.querySelectorAll('.step').forEach(el => el.classList.toggle('active', el.id === stepId));
    document.querySelectorAll('.langs button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
    $('btn-x').disabled = busy;
    $('btn-x').title = d.close;
    $('btn-x').setAttribute('aria-label', d.close);

    // Progress dots
    const dotIdx = stepId === 's-done' ? 2 : (stepId === 's-busy' || stepId === 's-err') ? 1 : 0;
    ['d1', 'd2', 'd3'].forEach((id, i) => $(id).classList.toggle('on', i === dotIdx));

    // Molly mood + live stage pill
    let mood = 'idle', pillCls = isUpgrade ? 'warn' : '', pillTag = isUpgrade ? d.pillUp : d.pillReady;
    let pillNum = isUpgrade ? `v${BOOT.version}` : '25:00';
    let pct = 24;

    if (stage === 'verify') {
      mood = 'focus'; pillCls = ''; pillTag = d.pillBusy; pillNum = '24%'; pct = 24;
    } else if (stage === 'installing') {
      mood = 'focus'; pillCls = ''; pillTag = d.pillBusy; pillNum = '66%'; pct = 66;
    } else if (stage === 'options') {
      mood = 'focus'; pillCls = ''; pillTag = d.pillBusy; pillNum = '90%'; pct = 90;
    } else if (stage === 'done' || stage === 'launchError') {
      mood = 'cheer'; pillCls = 'ok'; pillTag = d.pillDone; pillNum = '✓ 100%'; pct = 100;
    } else if (stepId === 's-err') {
      mood = 'paused'; pillCls = 'err'; pillTag = d.pillErr; pillNum = 'ERR';
    } else if (stage === 'license') {
      mood = 'idle'; pillCls = ''; pillTag = 'GPL-3.0'; pillNum = `v${BOOT.version}`;
    }

    $('molly-svg').dataset.mood = mood;
    $('stage-pill').className = 'stage-pill' + (pillCls ? ' ' + pillCls : '');
    $('t-pill-tag').textContent = pillTag;
    $('t-pill-num').textContent = pillNum;
    $('t-pill-sub').textContent = isUpgrade && !isSameVersion
      ? `v${installedVersion} → v${BOOT.version}`
      : `v${BOOT.version} · ${BOOT.sizeLabel}`;

    // Start view
    $('upgrade-tag').classList.toggle('show', isUpgrade);
    if (isUpgrade) {
      $('upgrade-tag').textContent = isSameVersion ? d.upTagSame(installedVersion) : d.upTagDiff(installedVersion);
    }
    $('t-h1').textContent = isUpgrade ? d.h1Up : d.h1;
    $('t-lead').textContent = isUpgrade ? d.leadUp : d.lead;
    $('t-auto').textContent = d.auto;
    $('t-auto-s').textContent = d.autoS;
    $('t-desk').textContent = d.desk;
    $('t-desk-s').textContent = d.deskS;
    $('btn-go').textContent = isUpgrade ? (isSameVersion ? d.goSame : d.goUp) : d.go;

    // Busy view
    $('t-busy-h').textContent = d.busyH;
    $('t-busy-s').textContent = stage === 'options' ? d.stepOptions : stage === 'installing' ? d.stepInstall : d.stepVerify;
    $('t-busy-note').textContent = d.busyNote;
    $('bar').style.width = `${pct}%`;
    $('track-bar').setAttribute('aria-valuenow', String(pct));

    // Done view
    const launchFailed = stage === 'launchError';
    $('t-done-h').textContent = launchFailed ? d.launchErrH : (isUpgrade ? d.doneHUp : d.doneH);
    $('t-done-s').textContent = launchFailed ? d.launchErrS : (isUpgrade ? d.doneUp : d.doneOk);
    $('btn-launch').hidden = launchFailed;
    $('btn-launch').textContent = d.launch;
    $('btn-done-close').textContent = d.close;

    // Error view
    const isOptErr = stage === 'optionsError';
    $('t-err-h').textContent = isOptErr ? d.optErrH : d.errH;
    const errMsgMap = {
      optionsError: d.optErrS,
      missing: d.errMissing,
      integrity: d.errIntegrity,
      extract: d.errExtract,
      startError: d.errStart,
      failed: d.errFailed
    };
    const baseErr = errMsgMap[stage] || d.errFailed;
    $('t-err-s').textContent = !isOptErr && errCode ? `${baseErr} (${errCode})` : baseErr;
    $('btn-retry').textContent = isOptErr ? d.retryOpt : d.retry;
    $('btn-err-close').textContent = d.close;

    // License view
    $('t-lic-h').textContent = d.licH;
    $('t-lic-body').textContent = d.licBody;
    $('btn-lback').textContent = d.licOk;
  }

  function currentOptions() {
    return {
      autostart: $('o-auto').getAttribute('aria-pressed') === 'true',
      desktopShortcut: $('o-desk').getAttribute('aria-pressed') === 'true'
    };
  }

  window.setupUpdate = (next, code = 0) => {
    stage = next === 'cancelled' ? 'start' : next;
    errCode = next === 'cancelled' ? 0 : code;
    render();
    if (!busy) {
      const target =
        stage === 'done' ? $('btn-launch')
          : stage === 'launchError' ? $('btn-done-close')
          : activeStepId() === 's-err' ? $('btn-retry')
          : stage === 'start' ? $('btn-go')
          : null;
      if (target && !target.hidden) target.focus();
    }
  };

  document.querySelectorAll('.langs button').forEach(b => {
    b.onclick = () => {
      lang = b.dataset.lang;
      render();
    };
  });
  ['o-auto', 'o-desk'].forEach(id => {
    $(id).onclick = () => {
      $(id).setAttribute('aria-pressed', String($(id).getAttribute('aria-pressed') !== 'true'));
    };
  });

  $('btn-go').onclick = () => {
    if (busy) return;
    window.setupUpdate('verify', 0);
    send('install', currentOptions());
  };
  $('btn-retry').onclick = () => {
    if (busy) return;
    if (stage === 'optionsError') {
      window.setupUpdate('options', 0);
      send('retryOptions', currentOptions());
    } else {
      window.setupUpdate('verify', 0);
      send('install', currentOptions());
    }
  };
  $('btn-launch').onclick = () => send('launch');
  $('btn-lic').onclick = () => { stage = 'license'; render(); $('btn-lback').focus(); };
  $('btn-lback').onclick = () => { stage = 'start'; render(); $('btn-lic').focus(); };
  $('btn-x').onclick = $('btn-done-close').onclick = $('btn-err-close').onclick = () => {
    if (!busy) send('close');
  };

  for (const dragId of ['drag-head', 'drag-stage']) {
    $(dragId).onmousedown = e => {
      if (e.button === 0 && !e.target.closest('button')) send('drag');
    };
  }

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (stage === 'license') $('btn-lback').click();
      else if (!busy) send('close');
    }
  });

  render();

  // Closed-loop viewport self-calibration: measure WebView2's actual CSS viewport and ask
  // Rust to synchronously match the Win32 client rect so mixed-DPI or double-scaled setups
  // always display at exact 376x452 CSS pixels.
  let fitCount = 0;
  function reportFit(force) {
    if (fitCount >= 6) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w < 100 || h < 100) return;
    if (force || Math.abs(w - 376) > 2 || Math.abs(h - 452) > 2) {
      fitCount++;
      send('fitSize', { cssWidth: w, cssHeight: h });
    }
  }
  window.recheckFit = () => {
    fitCount = 0;
    requestAnimationFrame(() => reportFit(false));
    setTimeout(() => reportFit(false), 120);
  };
  reportFit(true);
  requestAnimationFrame(() => reportFit(false));
  setTimeout(() => reportFit(false), 160);
  window.addEventListener('resize', () => {
    requestAnimationFrame(() => reportFit(false));
  });
})();
