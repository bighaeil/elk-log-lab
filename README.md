# ELK 로그 수집 실습 랩

로그를 뿜는 서버 → Filebeat → Logstash → Elasticsearch → Kibana.
Docker Compose 하나로 다 뜹니다. **K8s는 필요 없습니다.**

> 🚀 **그냥 돌려보고 싶으면 [RUN.md](RUN.md) 를 보세요.** 실행 순서만 정리돼 있습니다.
> 이 README는 구성 설명과 실험 과제용입니다.

```
  log-server (Node)
      │  파일 2개를 씁니다 (일부러 포맷을 다르게)
      │    ./logs/app.log     ← JSON 한 줄 = 이벤트 1개  (요즘 방식)
      │    ./logs/access.log  ← Apache combined 평문     (예전 방식)
      ▼
  Filebeat    파일을 tail 해서 한 줄씩 전달. 파싱은 안 함.
      │  :5044 (beats 프로토콜)
      ▼
  Logstash    json 필터 / grok 필터로 파싱 → 필드로 쪼갬 → 태그 붙임
      │  :9200
      ▼
  Elasticsearch   app-logs-YYYY.MM.dd / access-logs-YYYY.MM.dd 인덱스에 저장
      │
      ▼
  Kibana      :5601 에서 검색 · 대시보드
```

---

## 0. 사전 준비

**Docker Desktop 메모리를 6GB 이상**으로 올려주세요. (Settings → Resources → Memory)
Elasticsearch 1GB + Logstash 0.5GB + Kibana ~1GB 를 JVM 힙으로만 잡습니다.
메모리가 모자라면 **에러 없이 조용히 죽습니다.** 가장 흔한 실패 원인입니다.

Linux 라면 아래도 한 번 실행해야 ES가 뜹니다 (macOS·Docker Desktop은 불필요):

```bash
sudo sysctl -w vm.max_map_count=262144
```

---

## 1. 실행

```bash
docker compose up -d
```

최초 실행은 이미지 내려받느라 5~10분 걸립니다. 그다음부터는 30초.

```bash
docker compose ps
```

5개 컨테이너가 전부 `running` 이면 성공입니다.
(`elasticsearch` 는 `healthy` 까지 떠야 kibana/logstash가 따라 뜹니다)

---

## 2. 홉별로 하나씩 확인하기

한 번에 다 보려 하지 말고 **한 칸씩** 확인하세요. 그래야 어디서 막혔는지 압니다.

### ① 로그가 파일에 쌓이는가

```bash
tail -f logs/app.log
```

JSON이 초당 한 줄쯤 흘러가면 OK. 안 나오면 `docker compose logs log-server`.

```bash
tail -f logs/access.log
```

### ② Elasticsearch가 살아있는가

```bash
curl -s localhost:9200 | head -20
```

### ③ 인덱스가 만들어졌는가 (= 여기까지 오면 전 구간 성공)

```bash
curl -s 'localhost:9200/_cat/indices/*-logs-*?v'
```

```
health status index                  docs.count store.size
yellow open   app-logs-2026.07.26          1043      1.1mb
yellow open   access-logs-2026.07.26       1043      980kb
```

`docs.count` 가 계속 늘어나면 파이프라인이 살아있는 겁니다.

### ④ 실제 문서 한 건 들여다보기

```bash
curl -s 'localhost:9200/app-logs-*/_search?size=1&pretty'
```

`level`, `status`, `duration_ms`, `route` 가 **개별 필드로 쪼개져 있으면** Logstash가 제 일을 한 것입니다.
통째로 `message` 문자열 하나만 있다면 파싱이 실패한 것 → `docker compose logs logstash` 확인.

문서 안에 `event.original` 이 보일 텐데, Filebeat이 원본 한 줄을 그대로 복사해 둔 것입니다.
파싱이 잘못됐을 때 원본을 대조할 수 있어 학습 단계에서는 유용하지만,
운영에서는 저장 용량이 사실상 2배가 되므로 보통 `drop_fields` 로 제거합니다.

### ⑤ 파싱 실패가 0건인지

```bash
curl -s 'localhost:9200/*-logs-*/_count' -H 'Content-Type: application/json' -d '{"query":{"terms":{"tags.keyword":["_grokparsefailure","_jsonparsefailure","_dateparsefailure"]}}}'
```

`{"count":0,...}` 이면 완벽합니다. 0이 아니면 그만큼 로그가 깨진 채로 들어간 겁니다.

---

## 3. Kibana 첫 세팅

http://localhost:5601 접속 (로그인 없음 — 보안을 껐습니다).

1. 좌측 메뉴 → **Stack Management → Data Views → Create data view**
2. Name `app-logs`, Index pattern `app-logs-*`, Timestamp field `@timestamp` → Save
3. 같은 방식으로 `access-logs-*` 하나 더
4. 좌측 메뉴 → **Discover** 에서 방금 만든 Data View 선택

우측 상단 시간범위가 기본 `Last 15 minutes` 입니다. 안 보이면 **제일 먼저 시간범위를 의심하세요.**

### 바로 해볼 검색 (KQL)

```
level : "error"
status >= 500
duration_ms > 1000
route : "POST /api/orders" and status : 201
tags : "slow"
not status : 200
```

### 대시보드 만들 거리

- `status` 별 요청 수 (도넛) — 4xx/5xx 비율
- `duration_ms` 의 95th percentile 시계열 — 느려지는 구간 찾기
- `route.keyword` Top 5 (막대) — 어떤 API가 제일 바쁜가
- `level : error` 만 필터 걸어둔 데이터 테이블

> **자주 걸리는 함정**: 문자열 필드로 집계(aggregation)하면 목록에 안 뜹니다.
> `route` 가 아니라 **`route.keyword`** 를 골라야 합니다.
> ES가 문자열을 `text`(검색용, 쪼개짐) + `keyword`(집계용, 원본 그대로) 두 벌로 저장하기 때문입니다.
> 이게 Elasticsearch 매핑의 핵심 개념입니다.

---

## 4. 직접 요청 쏴보기

서버가 자체적으로 트래픽을 만들고 있지만, 직접 쏜 것도 섞어볼 수 있습니다.

```bash
curl -s localhost:3000/api/products
```

```bash
curl -s -X POST localhost:3000/api/orders -d '{"qty":2}'
```

```bash
curl -s localhost:3000/api/boom
```

`/api/boom` 은 항상 500 + 스택트레이스를 남깁니다. Kibana에서 `level : "error"` 로 찾아보세요.

자체 트래픽이 거슬리면 `docker-compose.yml` 의 `TRAFFIC_ENABLED=false` 로 끄고 재시작하세요.

---

## 5. 실험해볼 것 (여기서 진짜 배웁니다)

`logstash/pipeline/logstash.conf` 는 **저장하면 5초 안에 자동 리로드**됩니다.
컨테이너 재시작 없이 고쳐가며 실험하세요.

1. **grok을 일부러 깨뜨려보기** — access 브랜치의 `%{NUMBER:status:int}` 를 `%{WORD:status}` 로 바꿔보세요.
   Kibana에서 `tags : "_grokparsefailure"` 로 검색하면 실패한 로그가 잡힙니다. 실무 디버깅이 정확히 이 모양입니다.
2. **date 필터를 지워보기** — `@timestamp` 가 "앱이 찍은 시각"에서 "Filebeat이 읽은 시각"으로 바뀝니다.
   장애 분석 때 시간이 안 맞는 흔한 원인이 이겁니다.
3. **필드 추가** — `mutate { add_field => { "team" => "backend" } }`
4. **user_agent 파싱** — access 브랜치에 `useragent { source => "user_agent" }` 를 넣으면
   브라우저/OS/디바이스가 자동으로 쪼개집니다.
5. **Logstash 빼보기** — `filebeat.yml` 의 output을 Elasticsearch 직결로 바꿔보고,
   파싱이 없으면 Kibana가 얼마나 못 쓰게 되는지 체감해보세요. Logstash의 존재 이유가 그겁니다.

---

## 6. 트러블슈팅

| 증상 | 원인 / 해결 |
|---|---|
| `elasticsearch` 가 계속 재시작 | 메모리 부족. Docker Desktop 메모리를 6GB 이상으로. |
| Kibana가 `Kibana server is not ready yet` | ES가 아직 healthy 아님. 1~2분 더 기다리세요. |
| 인덱스가 안 생김 | `docker compose logs logstash` → beats input 연결 로그 확인 |
| Filebeat `config file must be owned by root` | `--strict.perms=false` 누락 (이미 넣어뒀습니다) |
| Filebeat 이 usage 를 뿜고 바로 Exited(1) | 플래그 대시 개수. 8.x 는 `--strict.perms=false` (2개). `-strict.perms` 로 쓰면 죽습니다 |
| Discover가 비어있음 | 십중팔구 **시간범위**. 우측 상단을 `Last 1 hour` 로. |
| 필드로 집계가 안 됨 | `필드명.keyword` 를 쓰세요 |
| 로그를 처음부터 다시 읽고 싶음 | `docker compose down -v` (registry·ES 데이터 전부 삭제) |

로그 확인:

```bash
docker compose logs -f logstash
```

Logstash가 뭘 뱉는지 눈으로 보고 싶으면 `logstash.conf` 맨 아래 `stdout { codec => rubydebug }` 주석을 푸세요.

---

## 7. 정리

```bash
docker compose down
```

데이터까지 싹 지우려면:

```bash
docker compose down -v
```

---

## 8. 다음 단계 (Phase 2)

여기까지 편해지면 그때 K8s로 갑니다. **K8s에서는 로그 수집 구조 자체가 달라지기 때문**입니다.

- 앱은 파일이 아니라 **stdout으로만** 로그를 뱉음
- 컨테이너 런타임이 노드의 `/var/log/containers/*.log` 에 씀
- Filebeat(또는 Fluent Bit)을 **DaemonSet**으로 노드마다 1개씩 띄워서 그걸 수집
- `add_kubernetes_metadata` 로 pod / namespace / label 이 자동으로 붙음

`kind` 나 `minikube` 로 로컬에서 충분히 실습 가능합니다.
다만 **이 랩을 먼저 끝내고** 가세요. 개념 없이 K8s부터 하면 무조건 헤맵니다.

---

## 파일 구조

```
elk-log-lab/
├── docker-compose.yml          # 5개 서비스 정의
├── .env                        # STACK_VERSION, TZ
├── log-server/                 # 로그 발산 서버 (의존성 0개, Node 내장 http)
│   ├── Dockerfile
│   ├── package.json
│   └── src/
│       ├── index.js            # 라우팅 + 자체 트래픽 생성기
│       └── logger.js           # app.log(JSON) / access.log(Apache) 기록
├── filebeat/filebeat.yml       # 수집 대상 파일 2개 + log_type 태깅
├── logstash/
│   ├── config/logstash.yml     # 자동 리로드 설정
│   └── pipeline/logstash.conf  # ★ 여기가 학습의 핵심
└── logs/                       # 로그 파일 (gitignore)
```
