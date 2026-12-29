// Maintenance mode — Rafiq asked to put Coders under maintenance.
// To reopen the site: delete this file and redeploy. No data is touched.
export const config = { matcher: '/:path*' };

const PAGE = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="google-site-verification" content="YbArwzods0itXQ0IOk6uLLnytIxl90U_qdSbNH2OPWQ" />
<title>كودرز — تحت الصيانة</title>
<meta name="description" content="كودرز تحت الصيانة مؤقتًا، وهنرجع قريب.">
<meta name="theme-color" content="#4b2a85">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{min-height:100svh;display:flex;align-items:center;justify-content:center;padding:24px;background:#efeafd;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;color:#241243}
.card{background:#fff;border-radius:32px;box-shadow:0 18px 50px rgba(75,42,133,.16);padding:48px 36px;max-width:480px;width:100%;text-align:center}
.logo{font-size:44px;font-weight:800;color:#4b2a85;line-height:1}
.logo span{color:#ff7a1a}
.badge{display:inline-block;margin:22px 0 14px;background:#4b2a85;color:#fff;border-radius:999px;padding:8px 22px;font-size:17px;font-weight:700}
h1{font-size:28px;line-height:1.5;margin-bottom:12px}
p{font-size:18px;line-height:1.9;color:#5b4a7a}
.gear{font-size:52px;margin-bottom:6px;display:inline-block;animation:spin 7s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.gear{animation:none}}
</style>
</head>
<body>
<main class="card">
<div class="gear">⚙️</div>
<div class="logo">كودرز<span>.</span></div>
<div class="badge">تحت الصيانة</div>
<h1>بنظبط حاجة حلوة ليكم</h1>
<p>الموقع تحت الصيانة دلوقتي، وهنرجع قريب إن شاء الله.<br>شكرًا لصبركم 💜</p>
</main>
</body>
</html>`;

const SW_KILL = `self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>{e.waitUntil((async()=>{const ks=await caches.keys();await Promise.all(ks.map(k=>caches.delete(k)));await self.registration.unregister();const cs=await self.clients.matchAll({type:'window'});cs.forEach(c=>c.navigate(c.url));})());});`;

export default function middleware(request) {
  const { pathname } = new URL(request.url);
  if (pathname === '/api/health') return; // keep-warm ping stays silent
  if (pathname === '/sw.js') {
    return new Response(SW_KILL, {
      headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
  return new Response(PAGE, {
    status: 503,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'retry-after': '86400',
    },
  });
}
