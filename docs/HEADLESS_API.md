# MultiWeb Grid 9 — Linux 헤드리스 실행 · HTTP API 가이드

서버 내장 실시간 브라우저 풀(`server/liveBrowserPool.ts`)을 Linux 헤드리스 환경에서 기동하고
HTTP API로 9개 슬롯을 제어하는 방법을 정리한다.

## 1. 환경 변수

| 변수 | 기본값 | 범위 | 설명 |
| --- | --- | --- | --- |
| `PORT` | `3000` | — | 관제 서버 HTTP 포트 |
| `MULTIGRID9_HOST` | `0.0.0.0` | — | 바인딩 호스트 (`127.0.0.1` 권장) |
| `MULTIGRID9_CHROMIUM_PATH` | 자동 탐색 | — | 내장 Chromium / `chrome-headless-shell` 실행 파일 경로 |
| `LD_LIBRARY_PATH` | — | — | 헤드리스 셸 실행에 필요한 공유 라이브러리 경로 |
| `MULTIGRID9_MAX_ACTIVE_PAGES` | `3` | `1`~`9` | 동시에 유지하는 활성 Page 타겟 수(LRU). `9`면 9개 슬롯이 모두 동시 활성 상태로 유지된다. |
| `MULTIGRID9_RENDERER_LIMIT` | `3` | `1`~`9` | Chromium `--renderer-process-limit` 값(렌더러 프로세스 상한). |
| `TRUST_PROXY` | `0` | `1`/`true` | 리버스 프록시 뒤에서 `X-Forwarded-*` 신뢰 |
| `MULTIGRID9_DIST_DIR` | `./dist` | — | 프로덕션(`NODE_ENV=production`) 정적 파일 디렉터리 |

> 두 수치는 정수로 읽고 범위를 벗어나면 자동으로 `1`~`9`로 클램프된다.
> 값이 비어 있거나 숫자가 아니면 기본값(`3`)을 사용한다.
> 현재 적용 값은 `GET /api/browser-frames/status`의 `maxActivePages`, `rendererProcessLimit`로 확인할 수 있다.
>
> ⚠️ 4GB RAM에서는 9페이지 동시 활성 시 피크 약 3.0GB를 사용한다(아래 실측 참고).
> 메모리가 2GB 이하이면 기본값 `3`을 유지하거나 `5` 이하로 지정하는 것을 권장한다.

## 2. Linux 헤드리스 기동

```bash
export PATH=/path/to/node22/bin:$PATH
export MULTIGRID9_CHROMIUM_PATH=/path/to/chrome-headless-shell
export LD_LIBRARY_PATH=/path/to/chromium/libs
export PORT=7777
export MULTIGRID9_MAX_ACTIVE_PAGES=9   # 9슬롯 동시 활성 (기본 3)
export MULTIGRID9_RENDERER_LIMIT=9     # 렌더러 프로세스 상한 (기본 3)

cd b9
npm install --legacy-peer-deps
./node_modules/.bin/tsx server.ts
```

- 프로덕션 번들: `npm run build && npm run build:server` 후 `NODE_ENV=production node dist-server/server.mjs`
- 기동 확인: `curl -s http://127.0.0.1:7777/api/health` → `{"ok":true,"status":"ready"}`

## 3. 공통 규칙

- 상태 변경 API(`POST` 등, `/api/*`)는 **`X-Requested-With: MultiGrid9` 헤더가 필수**이며 없으면 `403`이 반환된다.
  `GET`/`HEAD`/`OPTIONS`는 헤더 없이 호출할 수 있다.
- `Origin` 헤더를 보내는 경우 같은 호스트(또는 `localhost`/`127.0.0.1`, `APP_URL`)여야 한다.
- 레이트리밋: `/api/browser-frames/*` 변경 요청 분당 600회, 일반 변경 분당 120회, `/api/jobs` 생성 분당 20회.
- URL은 `http(s)` 공개 주소만 허용되며 사설·로컬 IP 및 그 IP로 해석되는 도메인은 차단된다(SSRF 가드).
- 내장 Chromium의 CDP는 `127.0.0.1` 루프백에만 바인딩된다.

## 4. 주요 엔드포인트

### 상태 조회

```bash
curl -s http://127.0.0.1:7777/api/browser-frames/status
# {"available":true,"activeSlots":[1,2,...,9],"engine":"chrome-headless-shell",
#  "maxActivePages":9,"rendererProcessLimit":9}
```

### 9슬롯 부팅 (`boot-all`)

```bash
curl -s -X POST http://127.0.0.1:7777/api/browser-frames/boot-all \
  -H 'Content-Type: application/json' \
  -H 'X-Requested-With: MultiGrid9' \
  -d '{"items":[
        {"slotId":1,"url":"https://example.com"},
        {"slotId":2,"url":"https://www.naver.com"},
        {"slotId":3,"url":"https://ko.wikipedia.org"},
        {"slotId":4,"url":"https://github.com/byjay/b9"},
        {"slotId":5,"url":"https://seastar.work/"},
        {"slotId":6,"url":"https://sedms.app/"},
        {"slotId":7,"url":"https://secms.tech/"},
        {"slotId":8,"url":"https://seastar.work/#core"},
        {"slotId":9,"url":"https://seastar.work/#platform"}
      ],"force":true}'
```

부팅은 `BOOT_CONCURRENCY=2`로 큐에 들어가며, 각 슬롯이 활성화·캡처되면 `activeSlots`에 나타난다.
`MULTIGRID9_MAX_ACTIVE_PAGES`가 9이면 LRU 회수 없이 9개가 모두 유지된다(기본 3이면 오래된 슬롯부터 회수).

### 스크린샷

```bash
# 캐시된 마지막 JPEG 프레임
curl -s http://127.0.0.1:7777/api/browser-frames/1/screenshot -o slot-1.jpg

# 활성 페이지를 즉시 새로 캡처 (?refresh=1) — 로딩/페이드 완료 후 안정된 화면 확보용
curl -s 'http://127.0.0.1:7777/api/browser-frames/1/screenshot?refresh=1' -o slot-1-fresh.jpg
```

- `?refresh=1`은 해당 슬롯이 활성 상태일 때만 `Page.captureScreenshot`을 즉시 1회 수행한 뒤 반환한다.
- 비활성(LRU 회수) 슬롯은 마지막 캡처 JPEG를 그대로 반환한다.

### 개별 슬롯 제어

```bash
H='-H "X-Requested-With: MultiGrid9" -H "Content-Type: application/json"'

# 이동
curl -s -X POST http://127.0.0.1:7777/api/browser-frames/1/navigate \
  -H 'Content-Type: application/json' -H 'X-Requested-With: MultiGrid9' \
  -d '{"url":"https://example.com"}'

# 뒤로/앞으로/새로고침/캡처
curl -s -X POST http://127.0.0.1:7777/api/browser-frames/1/action \
  -H 'Content-Type: application/json' -H 'X-Requested-With: MultiGrid9' \
  -d '{"action":"reload"}'

# 입력 스크롤
curl -s -X POST http://127.0.0.1:7777/api/browser-frames/1/input \
  -H 'Content-Type: application/json' -H 'X-Requested-With: MultiGrid9' \
  -d '{"type":"wheel","nx":0.5,"ny":0.5,"deltaX":0,"deltaY":600}'
```

### 그 외

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| `GET` | `/api/browser-frames/stream` | SSE 실시간 상태(`init`/`update` 이벤트) |
| `POST` | `/api/browser-frames/:slotId/resize` | 뷰포트 크기 변경 (`{"width":720,"height":580}`) |
| `POST` | `/api/browser-frames/:slotId/inspect` | AI 입력창·CAPTCHA·로그인 상태 정밀 검사 |
| `POST` | `/api/browser-frames/:slotId/prompt` | 감지된 AI 입력창에 프롬프트 주입·전송 |
| `POST` | `/api/browser-frames/prompt-all` | 여러 슬롯에 순차 브로드캐스트 |
| `POST` | `/api/browser-frames/emergency-stop` | 진행 중 부팅·일괄 전송 즉시 중단 |

## 5. 실측 결과 (2026-12-30, Linux 컨테이너 4GB RAM, chrome-headless-shell)

| 항목 | 기본값(`3`/`3`) | 확장(`9`/`9`) |
| --- | --- | --- |
| 서버 기동 | ~4.5s | 4.55s |
| 부팅 → 활성 슬롯 | 4슬롯 중 최대 **3** 유지(LRU 회수) | **11.19s에 9/9 활성**, 이후 유지 |
| 슬롯별 프레임 | 4/4 HTTP 200 (회수 슬롯도 마지막 JPEG 보존) | 9/9 HTTP 200, 9장 새 캡처(23~38KB JPEG) |
| 메모리 | — | 시작 사용 2,031MB → 종료 2,721MB, **피크 3,027MB / 3,929MB (최소 여유 902MB)** |
| 슬롯 메타 | — | 9/9 `activePage=true`, `hasFrame=true`, `loading=false`, `error=null` |

재현 스크립트: `work/b9-test-out/run_b9_9active.py`, `work/b9-test-out/run_b9_default_check.py`
(결과 JSON·3×3 격자 이미지 `b9_9active_grid.jpg`는 워크스페이스 테스트 산출물이며 저장소에는 커밋하지 않는다.)
