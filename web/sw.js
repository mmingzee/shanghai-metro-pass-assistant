const OFFLINE_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#173e36">
  <meta name="robots" content="noindex">
  <title>请联网后重试 · 这趟怎么付</title>
  <style>
    :root{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#173e36;background:#f4f7f5;font-size:16px}
    *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px}
    main{width:min(100%,440px);padding:32px 28px;background:#fff;border:1px solid #dce6e1;border-radius:22px}
    .brand{font-size:14px;font-weight:650;color:#637571;margin:0 0 20px}
    h1{font-size:26px;line-height:1.4;margin:0 0 16px}p{font-size:16px;line-height:1.8;margin:0 0 20px;color:#52685d}
    a{display:block;padding:14px 18px;background:#173e36;border-radius:10px;color:#fff;text-decoration:none;text-align:center;font-weight:650;line-height:1.5}
    a:focus-visible{outline:3px solid #7ab7a3;outline-offset:4px}.note{font-size:14px;line-height:1.7;margin:18px 0 0;color:#637571}
  </style>
</head>
<body><main>
  <p class="brand">这趟怎么付</p>
  <h1>暂时无法联网</h1>
  <p>查询最新地铁票价需要网络。请检查网络连接，再重新打开助手。</p>
  <a href="/">联网后重试</a>
  <p class="note">离线时不提供票价或支付建议。恢复联网后，私人页面仍需按原方式登录。</p>
</main></body>
</html>`;

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname !== '/' && url.pathname !== '/index.html') return;
  // Leave URL parameters and fragments to the browser, including auth callbacks.
  if (url.search || url.hash) return;

  event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => new Response(OFFLINE_PAGE, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  })));
});
