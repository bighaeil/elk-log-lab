'use strict';

// 로그를 "파일 2개"로 나눠서 씁니다. 일부러 서로 다른 포맷입니다.
//
//   app.log     : JSON 한 줄 = 이벤트 1개 (요즘 방식). Logstash 의 json 필터로 파싱.
//   access.log  : Apache combined 포맷 (예전 방식). Logstash 의 grok 필터로 파싱.
//
// 두 가지를 다 겪어봐야 Logstash 파이프라인이 왜 필요한지 감이 옵니다.

const fs = require('node:fs');
const path = require('node:path');

const LOG_DIR = process.env.LOG_DIR || path.join(__dirname, '..', '..', 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });

// flags: 'a' = append. 컨테이너를 재시작해도 기존 로그 뒤에 이어 씁니다.
const appStream = fs.createWriteStream(path.join(LOG_DIR, 'app.log'), { flags: 'a' });
const accessStream = fs.createWriteStream(path.join(LOG_DIR, 'access.log'), { flags: 'a' });

const SERVICE = process.env.SERVICE_NAME || 'order-api';
const ENV = process.env.APP_ENV || 'local';

/**
 * 구조화 로그 한 줄. Filebeat 이 이 줄을 그대로 message 필드에 담아 보내고,
 * Logstash 가 json 필터로 풀어헤칩니다.
 *
 * 주의: 필드명을 host / message / agent / log / input 으로 짓지 마세요.
 *       Filebeat 이 자동으로 붙이는 필드와 충돌합니다.
 *       그래서 본문은 msg, 시각은 ts 로 씁니다.
 */
function appLog(level, msg, extra = {}) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    service: SERVICE,
    env: ENV,
    msg,
    ...extra,
  });
  appStream.write(line + '\n');
  // 컨테이너 로그(docker compose logs)에도 같이 보이게
  process.stdout.write(line + '\n');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Apache 로그 시각 포맷: 26/Jul/2026:14:03:11 +0900 */
function apacheDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  return (
    `${p(d.getDate())}/${MONTHS[d.getMonth()]}/${d.getFullYear()}:` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ` +
    `${sign}${p(Math.floor(abs / 60))}${p(abs % 60)}`
  );
}

/** Apache combined 포맷 한 줄 */
function accessLog({ ip, method, url, httpVersion, status, bytes, referrer, userAgent }) {
  accessStream.write(
    `${ip} - - [${apacheDate(new Date())}] ` +
      `"${method} ${url} HTTP/${httpVersion}" ${status} ${bytes} ` +
      `"${referrer || '-'}" "${userAgent || '-'}"\n`
  );
}

module.exports = { appLog, accessLog };
