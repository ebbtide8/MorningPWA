self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Web Push 受信処理
self.addEventListener('push', (event) => {
  let data = {
    title: '勤務リマインダー',
    body: '通知が届きました',
    target: ''
  };

  if (event.data) {
    try {
      data = Object.assign(data, event.data.json());
    } catch (e) {
      data.body = event.data.text();
    }
  }

  const options = {
    body: data.body,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: 'work-reminder-' + (data.time || Date.now()),
    renotify: true,
    requireInteraction: true, // macOS等で自動消滅しにくくする
    data: {
      target: data.target || '',
      body: data.body || ''
    }
  };

  event.waitUntil(self.registration.showNotification(data.title, options));
});

// 通知クリック（OK押下）時のOS別処理
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const ua = self.navigator ? self.navigator.userAgent : '';
  const isAndroid = /Android/i.test(ua);

  // Androidの場合：アプリやブラウザは開かず、通知を閉じるだけで終了
  if (isAndroid) {
    return;
  }

  // macOS（およびその他デスクトップ）の場合
  const notifData = event.notification.data || {};
  const target = (notifData.target || '').trim();
  const bodyMsg = notifData.body || '';

  if (!target) {
    return;
  }

  // 1. URL（http:// または https://）の場合はブラウザで該当URLを開く
  if (/^https?:\/\//i.test(target)) {
    event.waitUntil(self.clients.openWindow(target));
    return;
  }

  // 2. アプリ名（Excel / Word 等）の場合はPWAを開いて「〇〇を開いてください」を表示
  const promptUrl = `./index.html?action=open_app&target=${encodeURIComponent(target)}&msg=${encodeURIComponent(bodyMsg)}`;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.postMessage({
            type: 'OPEN_APP_PROMPT',
            target: target,
            message: bodyMsg
          });
          return client.focus();
        }
      }
      return self.clients.openWindow(promptUrl);
    })
  );
});