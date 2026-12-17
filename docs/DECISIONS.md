# MultiWeb Grid 9 — 설계 결정 기록 (DECISIONS.md)

- `D-001` 웹 브라우저 제어 창 방식: 내장 웹뷰(Electron/WebView2) 대신 실제 설치된 크로미움 브라우저를 슬롯별 독립 `--user-data-dir` 프로세스로 실행하여 로그인 차단을 회피한다.
- `D-002` Chrome 136+ CDP 정책 대응: 기본 프로필 폴더는 `--remote-debugging-port`가 무시되므로 `%LOCALAPPDATA%\MultiGrid9\profiles\slot-XX-<browserId>` 전용 프로필 경로만 허용한다.
- `D-003` Firefox 처리: Gecko 엔진은 크로미움 CDP(`connectOverCDP`)를 지원하지 않으므로 v1에서는 탐지 목록에만 표시하고 슬롯 선택을 비활성화(사유 툴팁 제공)한다.
- `D-004` 실사이트 셀렉터 비하드코딩 원칙: `config/sites/*.json`의 초기 셀렉터는 빈 문자열로 유지하고 보정 모드 또는 자동탐지 승인 결과만 저장한다.
- `D-005` 웹 샌드박스 관제 환경 호환: 로컬 데스크톱 실행용 `start.bat`/CDP 인자·`config/app.json`·`config/sites/*.json` 번들을 즉시 생성·내보내기하며, 웹 관제 환경에서는 서버 측 Gemini Interactions API(`gemini-4-hydrogen`) 및 오프라인 Mock 채팅 픽스처로 5가지 오케스트레이션 모드를 실시간 검증할 수 있게 구현한다.
- `D-006` 보안 및 약관 가드레일: 루프백(`127.0.0.1`) 전용 CDP 바인딩을 강제하고, 비밀번호·OTP 저장을 금지하며, 최초 실행 시 약관 및 계정 제재 위험 동의(`tosAccepted`) 전에는 웹 모드 자동 전송을 차단한다.
- `D-007` 데이터 영속성: SQLite 스키마(`slots`, `jobs`, `tasks`, `events`, `slot_stats`)와 동일한 구조로 로컬 파일 저장소(`data/multigrid9.json`)에 WAL-안전 원자적 쓰기(temp file rename)로 영속화하여 네이티브 컴파일 의존성 없이 즉시 구동된다.
