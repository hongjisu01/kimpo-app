/* 술싸 (SULSSA) Service Worker
 * 목적: PWA 설치 + 오프라인 앱 셸 + 정적 파일 속도 향상 (TWA/Play 스토어 요건)
 *
 * 캐시 전략
 *  - 문서(HTML, 화면 이동): network-first  → 항상 서버 최신본. 오프라인일 때만 캐시된 앱 셸
 *  - 정적 자산(아이콘, manifest, css/js, 폰트): stale-while-revalidate → 바로 보여주고 뒤에서 갱신
 *  - 외부 API(주소가 다른 곳: Supabase 실시간 데이터, 카카오 지도/검색, 구글 폰트 CDN):
 *    손대지 않고 그대로 통과 → 캐시에 절대 담지 않음 (할인가·해피아워가 묵은 값으로 보이지 않도록)
 */
const VERSION = 'sulssa-v2';
const SHELL_CACHE = VERSION + '-shell';
const STATIC_CACHE = VERSION + '-static';
const SHELL_ASSETS = ['/', '/manifest.json', '/icon-192.png', '/icon-512.png'];
const STATIC_RE = /\.(?:png|jpe?g|webp|gif|svg|ico|css|js|json|woff2?|ttf|otf)$/i;

// ── 설치: 앱 셸 미리 담기 (하나라도 실패해도 설치가 깨지지 않게 개별 처리)
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.all(SHELL_ASSETS.map(async (url) => {
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (res && res.ok) await cache.put(url, res.clone());
      } catch (e) { /* 오프라인 설치 등: 다음 방문 때 채워짐 */ }
    }));
    await self.skipWaiting();
  })());
});

// ── 활성화: 예전 버전 캐시 정리 후 바로 제어 시작
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((k) => k !== SHELL_CACHE && k !== STATIC_CACHE)
      .map((k) => caches.delete(k)));
    if (self.registration.navigationPreload) {
      try { await self.registration.navigationPreload.disable(); } catch (e) {}
    }
    await self.clients.claim();
  })());
});

// 페이지에서 새 버전으로 즉시 교체를 요청할 때
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function isCacheable(res) {
  return !!res && res.ok && (res.type === 'basic' || res.type === 'default');
}

// ── 문서: network-first, 실패하면 캐시된 앱 셸
async function networkFirstDocument(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await fetch(request, { cache: 'no-store' });
    if (isCacheable(res)) {
      const url = new URL(request.url);
      // 앱 셸(첫 화면)은 오프라인 대비 항상 최신본으로 보관
      if (url.pathname === '/' || url.pathname === '/index.html') {
        cache.put('/', res.clone()).catch(() => {});
      }
    }
    return res;
  } catch (e) {
    const cached = (await cache.match(request)) || (await cache.match('/'));
    if (cached) return cached;
    return new Response(
      '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>술싸 · 연결 안 됨</title>' +
      '<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;' +
      'background:#1a1410;color:#f0d99a;font-family:-apple-system,"Malgun Gothic",sans-serif;text-align:center}' +
      'p{margin:.4rem 0;font-size:.95rem;color:#cdbd9c}</style></head><body><div>' +
      '<h1 style="font-size:1.6rem;margin:0 0 .6rem">술싸</h1>' +
      '<p>인터넷 연결이 없어요.</p><p>연결된 뒤 다시 열어주세요.</p>' +
      '</div></body></html>',
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

// ── 정적 자산: stale-while-revalidate
async function staleWhileRevalidate(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request).then((res) => {
    if (isCacheable(res)) cache.put(request, res.clone()).catch(() => {});
    return res;
  }).catch(() => null);
  if (cached) return cached;
  const res = await network;
  if (res) return res;
  return new Response('', { status: 504, statusText: 'Offline' });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // 다른 주소(Supabase·카카오·폰트 CDN 등)는 브라우저에 그대로 맡김 = 항상 실시간
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js') return;

  // 화면 이동/HTML 문서
  if (request.mode === 'navigate' ||
      (request.headers.get('accept') || '').indexOf('text/html') !== -1) {
    event.respondWith(networkFirstDocument(request));
    return;
  }

  // 아이콘·manifest 등 정적 파일
  if (STATIC_RE.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request));
  }
  // 그 밖의 요청은 기본 동작(네트워크) 그대로
});
