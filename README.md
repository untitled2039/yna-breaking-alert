# 🚨 연합뉴스 속보 알림 (Netlify)

> [디스코드 데일리 뉴스봇](https://github.com/untitled2039/discord-news-bot)의 **속보 즉시 알림** 기능을 서버 관리 없이 운영하기 위한 저장소입니다.
> Netlify 예약 함수가 **1분마다** 연합뉴스 속보를 확인하고, 새 속보가 있으면 **디스코드와 휴대폰 알림창**으로 바로 보냅니다.

---

## 왜 별도 저장소인가

| 이유 | 설명 |
|---|---|
| 상시 실행 기기 불필요 | 라즈베리파이 등을 켜 두지 않아도 Netlify가 1분마다 함수를 실행합니다. |
| 배포 크레딧 절약 | 뉴스봇 저장소는 GitHub Actions가 매일 전송 기록을 커밋합니다. 같은 저장소를 Netlify에 연결하면 커밋마다 배포(15 크레딧)가 일어나 무료 한도(월 300 크레딧)를 넘습니다. 이 저장소는 코드를 직접 고칠 때만 배포됩니다. |
| 상태 저장 방식이 다름 | 보낸 속보 기록을 파일이 아닌 **Netlify Blobs**에 저장하므로 실행할 때마다 커밋이 생기지 않습니다. |
| 언어 | Netlify 함수는 Python을 지원하지 않아, 뉴스봇의 `breaking_news.py`와 같은 로직을 JavaScript로 옮겼습니다. |

## 처리 흐름

```mermaid
flowchart TD
    S["⏰ Netlify 예약 함수<br/>1분마다 실행 (최대 30초)"] --> F["📡 연합뉴스 RSS 조회"]
    F --> K["🔎 제목 필터<br/>[속보] · [긴급]으로 시작"]
    K --> N{"이미 보냈거나<br/>30분 지난 속보?"}
    N -->|예| E["종료 → 1분 뒤 다시 실행"]
    N -->|아니오| P["📲 즉시 전송 (LLM 거치지 않음)"]
    P --> D1["디스코드: 일반 텍스트<br/>알림창에 제목 표시"]
    P --> D2["ntfy (선택): 긴급 푸시"]
    D1 --> B[("🗂️ Netlify Blobs<br/>보낸 속보 기록")]
    D2 --> B
    B --> E
```

- **지연:** 속보가 올라온 뒤 최대 약 1분 안에 알림이 갑니다.
- **알림창 표시:** 휴대폰 알림창에는 디스코드 임베드 내용이 보이지 않아, `🚨 [속보] 제목`을 일반 텍스트로 보냅니다. 앱을 열지 않아도 알림창에서 바로 읽을 수 있습니다.
- **첫 실행:** 이미 올라와 있던 속보는 알림 없이 기록만 하고, 이후 새 속보부터 보냅니다.
- **중복·지연 방지:** 보낸 속보는 다시 보내지 않고, 발행 후 30분이 지난 속보는 보내지 않습니다.
- **실패 대비:** 모든 채널 전송이 실패하면 기록하지 않고 1분 뒤 다시 보냅니다. 연합뉴스 접속이 실패해도 다음 실행에서 다시 확인합니다.
- **실행 한도:** 예약 함수는 한 번에 30초까지만 실행됩니다. 22초가 넘으면 남은 속보는 다음 실행으로 넘깁니다.

## 설치 (처음 한 번)

### 1. 저장소 만들기
이 폴더를 새 GitHub 저장소(예: `yna-breaking-alert`)로 올립니다.

### 2. Netlify에 연결
1. 새 Netlify 계정으로 로그인 → **Add new project → Import an existing project → GitHub** → 이 저장소 선택
2. 빌드 설정은 `netlify.toml`에서 자동으로 읽으니 그대로 둡니다.
3. **같은 화면의 Environment variables**에서 아래 값을 미리 넣고 **Deploy** 합니다. 배포 후에 환경 변수를 바꾸면 다시 배포해야 하고, 배포할 때마다 15 크레딧이 듭니다.

| 이름 | 필수 | 설명 |
|---|---|---|
| `BREAKING_WEBHOOK_URL` | ✅ (또는 ntfy) | 속보를 받을 디스코드 채널 웹훅. 속보 전용 채널을 권장합니다. |
| `NTFY_TOPIC` | 선택 | ntfy 푸시용 토픽. 남이 추측하지 못하게 길고 무작위로 정하세요 (예: `news-alert-8f3k2m9q`). |
| `TEST_KEY` | 선택 | 테스트 알림 주소의 비밀 키. 비워두면 테스트 기능이 꺼집니다. |
| `BREAKING_MENTION` | 선택 | `everyone`이면 `@everyone` 멘션. 서버 알림이 "멘션만"이어도 알림이 옵니다. |
| `BREAKING_KEYWORDS` | 선택 | 속보로 인식할 말머리 (기본 `속보,긴급`) |
| `BREAKING_MAX_AGE_MINUTES` | 선택 | 이보다 오래된 속보는 보내지 않음 (기본 30) |

### 3. 휴대폰 알림 설정
- **디스코드:** 속보 채널을 길게 누르기 → 알림 설정 → **모든 메시지**. 휴대폰 설정에서 디스코드 알림이 허용되어 있어야 합니다.
- **ntfy (선택):** 휴대폰에 ntfy 앱(Android/iOS) 설치 → **+** → `NTFY_TOPIC` 값 입력 → 구독.

### 4. 동작 확인
- **알림 테스트:** 브라우저에서 `https://<사이트주소>.netlify.app/.netlify/functions/test-alert?key=<TEST_KEY 값>`을 열면 테스트 속보가 휴대폰 알림창에 떠야 합니다.
- **예약 실행 확인:** Netlify의 **Logs → Functions → breaking-news**에서 1분마다 `새 속보 없음` 또는 `🚨 전송` 로그가 찍히는지 확인합니다. 첫 로그는 `첫 실행 — ...`입니다.

## 💳 크레딧 확인 (꼭 해 주세요)

Netlify 무료 플랜은 **월 300 크레딧**이고, 다 쓰면 계정의 모든 사이트가 다음 달까지 정지됩니다.

| 항목 | 비용 | 이 저장소 예상치 |
|---|---|---|
| 함수 실행 | 10 크레딧 / GB-시간 | 1분마다 실행, 월 약 43,200회 → **약 120~240 크레딧 (추정)** |
| 배포 | 15 크레딧 / 회 | 코드를 고칠 때만 |
| 웹 요청 | 2 크레딧 / 1만 회 | 거의 없음 |

배포하고 **하루 뒤 Netlify 대시보드의 Usage(사용량)** 를 확인하세요. 하루 사용량이 **10 크레딧**(300 ÷ 30일)에 가까우면 `netlify/functions/breaking-news.mjs` 맨 아래 줄을 2분 간격으로 바꿔 사용량을 절반으로 줄입니다.

```js
export const config = { schedule: "*/2 * * * *" };   // 기본값: "* * * * *" (1분마다)
```

## 파일 구성
```
yna-breaking-alert/
├── netlify/functions/
│   ├── breaking-news.mjs   # 1분마다 실행되는 예약 함수 (Netlify Blobs 연결)
│   └── test-alert.mjs      # 휴대폰 알림 확인용 테스트 함수 (TEST_KEY 필요)
├── src/core.mjs            # 핵심 로직: RSS 파싱, 속보 필터, 중복 방지, 디스코드·ntfy 전송
├── test/core.test.mjs      # 모의 테스트 9개 (npm test)
├── public/index.html       # 안내 페이지 (Netlify 사이트 첫 화면)
├── netlify.toml            # Netlify 빌드·함수 설정
└── package.json            # 의존성: @netlify/blobs
```

## 테스트
```bash
npm test
```
연합뉴스 RSS, 디스코드, ntfy, Netlify Blobs를 모두 가짜로 바꿔 네트워크 없이 실행합니다.

| 테스트 | 결과 |
|---|---|
| 말머리 인식: `[속보]` `[ 속보 ]` `(긴급)` `【속보】` `<속보>` 인식 / `속보 …` `[단독]` `[1보]` 제외 | ✅ |
| RSS 파싱: CDATA, HTML 엔티티, `&lt;속보&gt;` 처리 | ✅ |
| 날짜: RFC 822 형식, 시간대 없는 날짜를 KST로 해석 | ✅ |
| 첫 실행: 기존 속보는 알림 없이 기록 | ✅ |
| 새 속보 2건은 오래된 순으로 전송, 일반 기사·40분 지난 속보 제외, 재확인 시 중복 없음 | ✅ |
| 모든 채널 실패 → 기록 안 함, 복구 후 재전송 | ✅ |
| 디스코드만 실패 → ntfy로 전달 후 기록 | ✅ |
| 알림창 메시지 형식 (첫 줄 `🚨 [속보] 제목`, 링크 미리보기 없음, ntfy 긴급 우선순위) | ✅ |
| 테스트 함수: 키 없음 404, 틀린 키 403 | ✅ |

## 보안
- 웹훅 URL, ntfy 토픽, `TEST_KEY`는 저장소에 올리지 말고 **Netlify 환경 변수**로만 설정합니다.
- ntfy 공개 서버는 토픽 이름만 알면 누구나 구독·발송할 수 있으므로 토픽 이름을 길고 무작위로 정합니다.

## 참고 자료 및 출처
| 항목 | 출처 |
|---|---|
| 연합뉴스 RSS | https://www.yna.co.kr/rss/news.xml |
| Netlify 예약 함수 | https://docs.netlify.com/build/functions/scheduled-functions/ |
| Netlify Blobs | https://docs.netlify.com/build/data-and-storage/netlify-blobs/ |
| Netlify 크레딧 요금 | https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/ |
| Discord Webhook | https://discord.com/developers/docs/resources/webhook |
| ntfy | https://docs.ntfy.sh |
| **AI 도구** | **Claude (Anthropic)** — 코드 초안 작성, 테스트 코드 작성, README 구성 보조 |

- 연합뉴스 RSS의 **제목·발췌문·원문 링크**만 개인 용도로 전달하며, 기사 본문은 수집하지 않습니다.
