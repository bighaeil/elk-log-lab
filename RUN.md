# RUN — 실행 순서

**이 파일은 "그냥 돌리기" 전용입니다.** 위에서 아래로 순서대로만 하면 됩니다.

| 문서 | 용도 |
| --- | --- |
| **RUN.md** (이 파일) | 실행 순서 · 검증 · 일상 명령 |
| `README.md` | 구성 설명 · 실험 과제 |
| 노션 문서 | 개념 학습 |

---

## STEP 0. 사전 확인 (최초 1회)

Docker Desktop을 먼저 실행하세요. 그다음:

```bash
docker info --format 'Memory: {{.MemTotal}} bytes / CPUs: {{.NCPU}}'
```

**Memory가 6442450944 (6GB) 이상**이어야 합니다.
모자라면 Docker Desktop → Settings → Resources → Memory 에서 올리세요.

> ⚠️ 메모리가 부족하면 Elasticsearch가 **에러 없이 조용히 죽습니다.** 가장 흔한 실패 원인입니다.

Linux라면 아래도 1회 실행 (macOS·Docker Desktop은 불필요):

```bash
sudo sysctl -w vm.max_map_count=262144
```

---

## STEP 1. 클론

```bash
git clone https://github.com/bighaeil/elk-log-lab.git
```

```bash
cd elk-log-lab
```

---

## STEP 2. 기동

```bash
docker compose up -d
```

최초 실행은 이미지 다운로드로 **5~10분**. 그다음부터는 30초.

---

## STEP 3. 컨테이너 상태 확인

```bash
docker compose ps
```

**5개가 전부 `Up`** 이어야 합니다. `elasticsearch`는 `(healthy)` 까지 떠야 정상입니다.

```
NAME                STATUS
elk-elasticsearch   Up 51 seconds (healthy)
elk-filebeat        Up 31 seconds
elk-kibana          Up 31 seconds
elk-log-server      Up 51 seconds
elk-logstash        Up 31 seconds
```

하나라도 빠졌으면 → STEP 8로.

---

## STEP 4. 파이프라인 검증

> Logstash 부팅에 **40~60초** 걸립니다. 바로 안 나와도 1분 기다렸다가 다시 실행하세요.

### 4-1. 로그가 파일에 쌓이는가

```bash
tail -5 logs/app.log
```

JSON이 나오면 OK. 서버에 자체 트래픽 생성기가 있어서 알아서 쌓입니다.

### 4-2. Elasticsearch가 살아있는가

```bash
curl -s localhost:9200
```

### 4-3. 인덱스가 생겼는가 ← 여기까지 오면 전 구간 성공

```bash
curl -s 'localhost:9200/_cat/indices/*-logs-*?v&h=health,status,index,docs.count,store.size'
```

```
health status index                  docs.count store.size
yellow open   access-logs-2026.07.26        422    390.2kb
yellow open   app-logs-2026.07.26           423    815.4kb
```

`docs.count`가 계속 늘어나면 정상입니다. 다시 실행해서 숫자가 커지는지 보세요.

### 4-4. 파싱 실패가 0건인가

```bash
curl -s 'localhost:9200/*-logs-*/_count' -H 'Content-Type: application/json' -d '{"query":{"terms":{"tags.keyword":["_grokparsefailure","_jsonparsefailure","_dateparsefailure"]}}}'
```

`{"count":0,...}` 이면 완벽합니다.

### 4-5. 문서가 필드로 쪼개졌는가

```bash
curl -s 'localhost:9200/app-logs-*/_search?size=1&pretty'
```

`level`, `status`, `duration_ms`, `route`가 **개별 필드로** 보여야 합니다.
통짜 `message` 하나만 있으면 Logstash가 일을 안 한 것입니다.

---

## STEP 5. Kibana Data View 생성

UI에서 클릭할 필요 없이 아래 한 줄이면 끝납니다. **여러 번 실행해도 중복 안 생깁니다.**

```bash
for n in app access; do curl -s -X POST 'localhost:5601/api/data_views/data_view' -H 'kbn-xsrf: true' -H 'Content-Type: application/json' -d "{\"override\":true,\"data_view\":{\"id\":\"$n-logs\",\"title\":\"$n-logs-*\",\"name\":\"$n-logs\",\"timeFieldName\":\"@timestamp\"}}" > /dev/null; echo "$n-logs 생성됨"; done
```

확인:

```bash
curl -s 'localhost:5601/api/data_views'
```

<details>
<summary>UI로 직접 만들고 싶다면</summary>

Stack Management → Data Views → Create data view
- Name `app-logs` / Index pattern `app-logs-*` / Timestamp field `@timestamp`
- `access-logs-*` 도 동일하게 하나 더

</details>

---

## STEP 6. 접속

| 주소 | 용도 |
| --- | --- |
| http://localhost:5601 | **Kibana** (로그인 없음) |
| http://localhost:9200 | Elasticsearch API |
| http://localhost:3000 | 로그 발산 서버 |

Kibana 좌측 메뉴 → **Discover** → 좌측 상단에서 `app-logs` 선택.

> 화면이 비어 있으면 **우측 상단 시간범위**를 먼저 확인하세요. 기본값이 `Last 15 minutes` 입니다.

첫 검색으로 이거 한 번 쳐보세요:

```
level : "error"
```

---

## STEP 7. 일상 명령

### 로그 보기

```bash
docker compose logs -f logstash
```

```bash
docker compose logs -f filebeat
```

### 요청 직접 쏘기

```bash
curl -s localhost:3000/api/products
```

```bash
curl -s -X POST localhost:3000/api/orders -d '{"qty":2}'
```

```bash
curl -s localhost:3000/api/boom
```

`/api/boom`은 항상 500 + 스택트레이스를 남깁니다. Kibana에서 `level : "error"` 로 찾아보세요.

### 파이프라인 수정 후

`logstash/pipeline/logstash.conf` 는 **저장하면 5초 안에 자동 리로드**됩니다. 재시작 불필요.
그래도 강제로 재시작하려면:

```bash
docker compose restart logstash
```

### 정지 (데이터 유지)

```bash
docker compose down
```

### 완전 초기화 (ES 데이터 + 수집 위치 전부 삭제)

```bash
docker compose down -v && rm -f logs/*.log
```

이후 STEP 2부터 다시.

---

## STEP 8. 막혔을 때 — 순서대로

### ① 어느 컨테이너가 죽었나

```bash
docker compose ps -a
```

### ② 죽은 컨테이너 로그 확인

```bash
docker compose logs elasticsearch | tail -30
```

컨테이너 이름만 바꿔서 `logstash`, `filebeat`, `kibana` 도 동일하게.

### ③ 증상별 대처

| 증상 | 원인 / 해결 |
| --- | --- |
| elasticsearch가 계속 재시작 | 메모리 부족 → STEP 0 |
| Kibana `server is not ready yet` | ES가 아직 healthy 아님. 1~2분 대기 |
| STEP 4-3에서 인덱스가 안 생김 | Logstash 부팅 대기(60초). 그래도 안 되면 `docker compose logs logstash` |
| filebeat이 `Exited (1)` | `docker compose logs filebeat \| head -5` 로 첫 줄 확인 |
| Discover가 비어있음 | 십중팔구 **시간범위**. `Last 1 hour`로 |
| Kibana에서 필드 집계가 안 됨 | `필드명.keyword` 를 쓰세요 (예: `route.keyword`) |
| 뭘 해도 안 됨 | 완전 초기화(STEP 7) 후 STEP 2부터 |

---

## 부록 — 전체 흐름 한눈에

```text
STEP 0  Docker Desktop 실행 + 메모리 6GB 확인
STEP 1  git clone && cd elk-log-lab
STEP 2  docker compose up -d
STEP 3  docker compose ps          → 5개 Up 확인
STEP 4  검증 4단계                  → 파싱 실패 0건 확인
STEP 5  Data View 생성 (명령 1줄)
STEP 6  localhost:5601 → Discover
```
