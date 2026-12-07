(() => {
  const STORAGE_KEYS = {
    GAS_URL: 'work_reminder_gas_url',
    PASSWORD: 'work_reminder_password',
    DEVICE_LABEL: 'work_reminder_device_label'
  };

  let swRegistration = null;
  let vapidPublicKey = null;

  // DOM要素
  const authSection = document.getElementById('auth-section');
  const appSection = document.getElementById('app-section');
  const gasUrlInput = document.getElementById('gas-url-input');
  const passwordInput = document.getElementById('password-input');
  const loginBtn = document.getElementById('login-btn');
  const authError = document.getElementById('auth-error');
  const osBadge = document.getElementById('os-badge');
  const logEl = document.getElementById('log');

  // OS判定
  function detectOS() {
    const ua = navigator.userAgent || '';
    if (/Android/i.test(ua)) return 'android';
    if (/Macintosh|Mac OS X/i.test(ua)) return 'macos';
    if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
    return 'other';
  }
  const currentOS = detectOS();

  function addLog(msg) {
    const time = new Date().toLocaleTimeString('ja-JP', { hour12: false });
    logEl.textContent = `[${time}] ${msg}\n` + logEl.textContent;
  }

  // URLクエリ（通知クリックで起動された場合）のチェック
  function checkNotificationLaunchParams() {
    const params = new URLSearchParams(location.search);
    if (params.get('action') === 'open_app') {
      const target = params.get('target') || '対象アプリ';
      const bodyMsg = params.get('msg') || '';
      showAppPromptModal(target, bodyMsg);
      // URLのクエリを綺麗にしておく
      history.replaceState(null, '', location.pathname);
    }
  }

  function showAppPromptModal(targetName, message) {
    const modal = document.getElementById('app-prompt-modal');
    document.getElementById('modal-target-name').textContent = `${targetName} を開いてください`;
    document.getElementById('modal-message').textContent = message;
    modal.classList.remove('hidden');
  }

  document.getElementById('modal-close-btn').addEventListener('click', () => {
    document.getElementById('app-prompt-modal').classList.add('hidden');
  });

  // Service Worker から開いているタブへの直接メッセージ受信
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'OPEN_APP_PROMPT') {
        showAppPromptModal(event.data.target, event.data.message);
      }
    });
  }

  // GAS API 呼び出し（プリフライト回避のため text/plain で送信）
  async function callGasApi(gasUrl, payloadObj) {
    const res = await fetch(gasUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify(payloadObj)
    });
    if (!res.ok) {
      throw new Error(`HTTPエラー: ${res.status}`);
    }
    return await res.json();
  }

  // 認証実行
  async function authenticate(gasUrl, password, silent = false) {
    if (!silent) {
      loginBtn.disabled = true;
      loginBtn.textContent = '認証中...';
      authError.classList.add('hidden');
    }

    try {
      const data = await callGasApi(gasUrl, {
        action: 'auth',
        password: password
      });

      if (!data.ok) {
        throw new Error(data.error || '認証に失敗しました');
      }

      // 認証成功：ローカルに保存してロック解除
      localStorage.setItem(STORAGE_KEYS.GAS_URL, gasUrl);
      localStorage.setItem(STORAGE_KEYS.PASSWORD, password);
      vapidPublicKey = data.vapidPublicKey;

      authSection.classList.add('hidden');
      appSection.classList.remove('hidden');

      renderTodayStatus(data.todayInfo);
      await updateSubscriptionStatusUI();
      addLog('GAS認証成功・ロックを解除しました');
    } catch (err) {
      if (!silent) {
        authError.textContent = err.message;
        authError.classList.remove('hidden');
      } else {
        // 保存済み認証が失効していた場合はロック画面へ戻す
        authSection.classList.remove('hidden');
        appSection.classList.add('hidden');
      }
    } finally {
      if (!silent) {
        loginBtn.disabled = false;
        loginBtn.textContent = '認証してロック解除';
      }
    }
  }

  // 本日の判定結果表示
  function renderTodayStatus(info) {
    if (!info) return;
    document.getElementById('st-date').textContent = info.date;

    const workMap = {
      office: '出勤日',
      remote: '在宅日',
      off: '休日（通知停止）'
    };
    document.getElementById('st-work').textContent = workMap[info.workType] || info.workType;

    const offMap = {
      NONE: 'なし',
      AM: 'AM休（12:00前スキップ）',
      PM: 'PM休（12:00以降スキップ）',
      FULL: '終日休暇',
      HOLIDAY: '土日・祝日'
    };
    document.getElementById('st-off').textContent = offMap[info.offType] || info.offType;

    const trigEl = document.getElementById('st-triggers');
    if (!info.isWorkday) {
      trigEl.innerHTML = '<span class="tag off">本日通知なし</span>';
    } else if (info.triggers && info.triggers.length > 0) {
      trigEl.innerHTML = ['通常']
        .concat(info.triggers)
        .map(t => `<span class="tag">${t}</span>`)
        .join('');
    } else {
      trigEl.innerHTML = '<span class="tag">通常営業日のみ</span>';
    }
  }

  // Base64URL -> Uint8Array 変換（PushManager用）
  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  // Push購読状態のUI更新
  async function updateSubscriptionStatusUI() {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    document.getElementById('st-standalone').textContent = isStandalone
      ? 'はい（インストール済）'
      : 'いいえ（ブラウザタブ）';

    const perm = 'Notification' in window ? Notification.permission : '非対応';
    document.getElementById('st-perm').textContent = perm;

    if (!swRegistration || !('pushManager' in swRegistration)) {
      document.getElementById('st-sub').textContent = '非対応環境';
      return;
    }

    const sub = await swRegistration.pushManager.getSubscription();
    document.getElementById('st-sub').textContent = sub ? '登録済み（有効）' : '未登録';
  }

  // Push購読登録
  async function subscribePush() {
    if (!swRegistration) {
      addLog('Service Workerがまだ準備できていません');
      return;
    }
    if (!vapidPublicKey) {
      addLog('VAPID公開鍵が取得できていません');
      return;
    }

    const perm = await Notification.requestPermission();
    await updateSubscriptionStatusUI();
    if (perm !== 'granted') {
      addLog('通知が許可されませんでした');
      return;
    }

    try {
      let sub = await swRegistration.pushManager.getSubscription();
      if (!sub) {
        sub = await swRegistration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey)
        });
      }

      const deviceLabel =
        document.getElementById('device-label-input').value.trim() ||
        (currentOS === 'macos' ? 'macOS' : currentOS === 'android' ? 'Android' : 'Device');
      localStorage.setItem(STORAGE_KEYS.DEVICE_LABEL, deviceLabel);

      const gasUrl = localStorage.getItem(STORAGE_KEYS.GAS_URL);
      const password = localStorage.getItem(STORAGE_KEYS.PASSWORD);

      const res = await callGasApi(gasUrl, {
        action: 'subscribe',
        password: password,
        os: currentOS,
        deviceLabel: deviceLabel,
        subscription: sub.toJSON()
      });

      if (!res.ok) throw new Error(res.error);
      await updateSubscriptionStatusUI();
      addLog(`Push購読をGASへ登録しました（OS: ${currentOS} / ${deviceLabel}）`);
    } catch (err) {
      addLog('購読登録エラー: ' + err.message);
    }
  }

  // Push購読解除
  async function unsubscribePush() {
    if (!swRegistration) return;
    try {
      const sub = await swRegistration.pushManager.getSubscription();
      if (sub) {
        const endpoint = sub.endpoint;
        await sub.unsubscribe();

        const gasUrl = localStorage.getItem(STORAGE_KEYS.GAS_URL);
        const password = localStorage.getItem(STORAGE_KEYS.PASSWORD);
        await callGasApi(gasUrl, {
          action: 'unsubscribe',
          password: password,
          endpoint: endpoint
        });
      }
      await updateSubscriptionStatusUI();
      addLog('Push購読を解除しました');
    } catch (err) {
      addLog('購読解除エラー: ' + err.message);
    }
  }

  // テスト通知送信
  async function sendTestPush() {
    const gasUrl = localStorage.getItem(STORAGE_KEYS.GAS_URL);
    const password = localStorage.getItem(STORAGE_KEYS.PASSWORD);
    const message = document.getElementById('test-msg-input').value.trim();
    const target = document.getElementById('test-target-input').value.trim();

    try {
      addLog('テストPush送信リクエスト中...');
      const res = await callGasApi(gasUrl, {
        action: 'testPush',
        password: password,
        message: message,
        target: target
      });
      if (!res.ok) throw new Error(res.error);
      addLog(`送信完了（成功: ${res.result.successCount}件 / 失敗: ${res.result.failCount}件）`);
    } catch (err) {
      addLog('テスト送信エラー: ' + err.message);
    }
  }

  // イベント登録
  loginBtn.addEventListener('click', () => {
    const url = gasUrlInput.value.trim();
    const pw = passwordInput.value.trim();
    if (!url || !pw) {
      authError.textContent = 'URLとパスワードの両方を入力してください';
      authError.classList.remove('hidden');
      return;
    }
    authenticate(url, pw, false);
  });

  document.getElementById('refresh-status-btn').addEventListener('click', () => {
    const url = localStorage.getItem(STORAGE_KEYS.GAS_URL);
    const pw = localStorage.getItem(STORAGE_KEYS.PASSWORD);
    if (url && pw) authenticate(url, pw, true);
  });

  document.getElementById('subscribe-btn').addEventListener('click', subscribePush);
  document.getElementById('unsubscribe-btn').addEventListener('click', unsubscribePush);
  document.getElementById('test-push-btn').addEventListener('click', sendTestPush);

  document.getElementById('logout-btn').addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEYS.GAS_URL);
    localStorage.removeItem(STORAGE_KEYS.PASSWORD);
    passwordInput.value = '';
    appSection.classList.add('hidden');
    authSection.classList.remove('hidden');
  });

  // 初期化フロー
  window.addEventListener('DOMContentLoaded', async () => {
    const osLabelMap = {
      macos: 'macOS（URL起動・案内有効）',
      android: 'Android（通知閉じるのみ）',
      ios: 'iOS',
      other: 'Desktop'
    };
    osBadge.textContent = osLabelMap[currentOS] || currentOS;

    const savedLabel = localStorage.getItem(STORAGE_KEYS.DEVICE_LABEL);
    if (savedLabel) {
      document.getElementById('device-label-input').value = savedLabel;
    } else {
      document.getElementById('device-label-input').value =
        currentOS === 'macos' ? 'MacBook' : currentOS === 'android' ? 'Android' : '';
    }

    if ('serviceWorker' in navigator) {
      try {
        swRegistration = await navigator.serviceWorker.register('./sw.js');
        await navigator.serviceWorker.ready;
      } catch (err) {
        addLog('SW登録失敗: ' + err.message);
      }
    }

    checkNotificationLaunchParams();

    // 保存済みの認証情報があれば自動認証
    const savedUrl = localStorage.getItem(STORAGE_KEYS.GAS_URL);
    const savedPw = localStorage.getItem(STORAGE_KEYS.PASSWORD);
    if (savedUrl) gasUrlInput.value = savedUrl;
    if (savedUrl && savedPw) {
      await authenticate(savedUrl, savedPw, true);
    }
  });
})();