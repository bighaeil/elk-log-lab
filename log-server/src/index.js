'use strict';

// ELK 학습용 "로그 발산 서버".
// 외부 의존성 0개 — Node 내장 http 모듈만 씁니다. 위에서 아래로 한 번에 읽힙니다.
//
// 하는 일:
//   1) 몇 개의 가짜 API 엔드포인트를 연다
//   2) 요청마다 지연/성공/실패를 랜덤하게 흉내낸다
//   3) 요청마다 app.log(JSON) + access.log(Apache) 두 곳에 로그를 남긴다
//   4) TRAFFIC_ENABLED=true 면 스스로 자기 자신에게 요청을 보내 로그를 계속 만든다

const http = require('node:http');
const { appLog, accessLog } = require('./logger');

const PORT = Number(process.env.PORT || 3000);
const TRAFFIC_ENABLED = process.env.TRAFFIC_ENABLED !== 'false';
const TRAFFIC_INTERVAL_MS = Number(process.env.TRAFFIC_INTERVAL_MS || 800);

const CLIENT_IPS = [
  '211.234.10.4', '58.29.115.77', '175.223.8.190', '106.101.3.22',
  '1.201.44.9', '39.7.51.163', '203.243.17.88', '112.187.99.5',
];

const USER_AGENTS = [
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36',
  'curl/8.4.0',
  'okhttp/4.12.0',
];

const USER_IDS = ['u-1001', 'u-1002', 'u-1003', 'u-2077', 'u-3141', 'u-9999'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const chance = (p) => Math.random() < p;
const traceId = () => Math.random().toString(16).slice(2, 10);

// ------------------------------------------------------------------ 라우팅
// [정규식, 라우트이름, 핸들러] — 핸들러는 { status, body } 를 돌려주거나 throw 합니다.
const ROUTES = [
  [/^\/health$/, 'GET /health', () => ({ status: 200, body: { status: 'UP' } })],

  [/^\/api\/products$/, 'GET /api/products', () => ({
    status: 200,
    body: { items: randInt(5, 40) },
  })],

  [/^\/api\/products\/[\w-]+$/, 'GET /api/products/:id', (ctx) => {
    if (chance(0.1)) return { status: 404, body: { error: 'product not found' } };
    return { status: 200, body: { id: ctx.pathname.split('/').pop(), price: randInt(1000, 90000) } };
  }],

  [/^\/api\/users\/[\w-]+$/, 'GET /api/users/:id', (ctx) => {
    if (chance(0.12)) return { status: 404, body: { error: 'user not found' } };
    return { status: 200, body: { id: ctx.pathname.split('/').pop() } };
  }],

  [/^\/api\/orders$/, 'POST /api/orders', () => {
    if (chance(0.08)) return { status: 400, body: { error: 'invalid quantity' } };
    if (chance(0.04)) throw new Error('order db connection reset');
    return { status: 201, body: { orderId: `ORD-${randInt(10000, 99999)}` } };
  }],

  [/^\/api\/payments$/, 'POST /api/payments', () => {
    // 외부 PG사 장애를 흉내냅니다. 5xx 가 몰리는 구간을 Kibana 에서 찾아보세요.
    if (chance(0.1)) return { status: 502, body: { error: 'upstream payment gateway timeout' } };
    return { status: 200, body: { paid: true, amount: randInt(1000, 200000) } };
  }],

  [/^\/api\/boom$/, 'GET /api/boom', () => {
    // 무조건 터지는 엔드포인트. 스택트레이스가 어떻게 들어가는지 보려고 만든 겁니다.
    throw new Error('deliberate failure for ELK practice');
  }],
];

function matchRoute(pathname) {
  for (const [re, name, handler] of ROUTES) {
    if (re.test(pathname)) return { name, handler };
  }
  return null;
}

// ------------------------------------------------------------------ 서버
const server = http.createServer(async (req, res) => {
  const startedAt = Date.now();
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  // 자체 트래픽 생성기가 헤더로 넣어준 값을 우선 사용 (실제 클라이언트 흉내)
  const clientIp = req.headers['x-forwarded-for'] || pick(CLIENT_IPS);
  const userAgent = req.headers['user-agent'] || '-';
  const userId = req.headers['x-user-id'] || pick(USER_IDS);
  const trace = req.headers['x-trace-id'] || traceId();

  // 실제 처리 시간을 흉내냅니다 (가끔 아주 느린 요청)
  await sleep(chance(0.05) ? randInt(800, 2500) : randInt(5, 250));

  const matched = matchRoute(pathname);
  let status = 404;
  let body = { error: 'not found' };
  let error = null;

  if (matched) {
    try {
      ({ status, body } = matched.handler({ pathname, url, req }));
    } catch (err) {
      status = 500;
      body = { error: 'internal server error' };
      error = err;
    }
  }

  const payload = JSON.stringify(body);
  const durationMs = Date.now() - startedAt;

  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(payload);

  // --- 로그 2종 동시 기록 ---
  accessLog({
    ip: clientIp,
    method: req.method,
    url: req.url,
    httpVersion: req.httpVersion,
    status,
    bytes: Buffer.byteLength(payload),
    referrer: req.headers.referer,
    userAgent,
  });

  const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
  appLog(level, `${req.method} ${pathname} -> ${status}`, {
    trace_id: trace,
    route: matched ? matched.name : 'UNMATCHED',
    method: req.method,
    path: pathname,
    status,
    duration_ms: durationMs,
    user_id: userId,
    client_ip: clientIp,
    bytes: Buffer.byteLength(payload),
    ...(error ? { error_type: error.name, error_message: error.message, stack: error.stack } : {}),
  });
});

server.listen(PORT, () => {
  appLog('info', 'log-server started', { port: PORT, traffic: TRAFFIC_ENABLED });
  if (TRAFFIC_ENABLED) startTrafficGenerator();
});

// ------------------------------------------------------------------ 자체 트래픽 생성기
// 이게 없으면 Kibana를 열어도 텅 비어 있습니다. 켜두면 알아서 로그가 쌓입니다.
function startTrafficGenerator() {
  // 앞쪽 경로일수록 자주 호출되게 가중치를 줬습니다.
  const PLAN = [
    ...Array(8).fill(['GET', '/api/products']),
    ...Array(5).fill(['GET', () => `/api/products/p-${randInt(1, 50)}`]),
    ...Array(4).fill(['POST', '/api/orders']),
    ...Array(3).fill(['POST', '/api/payments']),
    ...Array(3).fill(['GET', () => `/api/users/${pick(USER_IDS)}`]),
    ...Array(2).fill(['GET', '/health']),
    ['GET', '/api/boom'],
    ['GET', '/api/does-not-exist'],
  ];

  setInterval(async () => {
    const [method, pathOrFn] = pick(PLAN);
    const path = typeof pathOrFn === 'function' ? pathOrFn() : pathOrFn;
    try {
      await fetch(`http://127.0.0.1:${PORT}${path}`, {
        method,
        headers: {
          'x-forwarded-for': pick(CLIENT_IPS),
          'user-agent': pick(USER_AGENTS),
          'x-user-id': pick(USER_IDS),
          'x-trace-id': traceId(),
        },
        ...(method === 'POST' ? { body: JSON.stringify({ qty: randInt(1, 5) }) } : {}),
      });
    } catch (err) {
      appLog('error', 'traffic generator failed', { error_message: err.message });
    }
  }, TRAFFIC_INTERVAL_MS);
}

// ------------------------------------------------------------------ 종료 처리
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    appLog('info', 'log-server shutting down', { signal: sig });
    server.close(() => process.exit(0));
  });
}
