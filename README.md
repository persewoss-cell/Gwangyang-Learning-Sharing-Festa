# 광양 배움나눔 페스타 — 포스트잇 게시판 + 쿠폰 문자 웹앱

학교 행사 부스에서 쓰는 웹앱입니다.

1. 참여자가 휴대폰으로 **닉네임 · 전화번호 · 글(+사진)** 을 올리면
2. 부스 TV의 **포스트잇 게시판**에 새로고침 없이 바로 붙고
3. 운영자가 휴대폰 관리자 화면에서 **[문자 보내기]** 를 누르면 문자앱이 열리며 받는 번호와 쿠폰 문구가 채워집니다.
4. 같은 전화번호는 **한 번만** 참여할 수 있습니다.

| 화면 | 주소 | 용도 |
| --- | --- | --- |
| 참여 | `/` | 참여자 휴대폰 (QR 코드로 안내) |
| 게시판 | `/board` | 부스 모니터·TV |
| 관리자 | `/admin` | 운영자 휴대폰 |

---

## 1. 설계 요약

- **백엔드**: Node.js + Express, MongoDB(mongoose)
- **프런트**: 빌드가 필요 없는 순수 HTML/CSS/JS (`public/`). Express가 그대로 서빙하므로 배포 시 빌드 단계가 없습니다.
- **실시간 갱신**: 게시판이 4초마다 `/api/posts`를 폴링합니다. 새 글만 골라 등장 애니메이션과 함께 붙이고, 숨김 처리된 글은 사라지게 합니다. SSE보다 무료 호스팅의 프록시·슬립 환경에서 끊김에 강합니다.
- **사진 저장 방식: MongoDB에 직접 저장**
  - Render/Railway 무료 플랜의 서버 디스크는 재배포·재시작 때 지워져서 서버 폴더 저장은 쓸 수 없습니다.
  - Cloudinary는 가입과 키 관리가 하나 더 늘어납니다.
  - 그래서 휴대폰에서 사진을 **긴 변 1280px JPEG**로 줄여(장당 약 150~400KB) MongoDB `images` 컬렉션에 저장합니다. Atlas 무료 512MB로도 1,000장 이상 여유가 있습니다.
- **전화번호**
  - `phoneHash` = SHA-256(정규화 번호 + `PHONE_HASH_SALT`)에 **unique 인덱스**를 걸어 중복을 막습니다. 동시 요청이 와도 DB가 한 건만 받아들입니다.
  - `phoneEncrypted` = AES-256-GCM 암호문입니다. 관리자 API에서만 복호화합니다. 키는 `PHONE_HASH_SALT`에서 별도로 파생합니다.
  - 공개 API는 전화번호 필드를 **아예 조회하지 않습니다**(필드 화이트리스트).
- **쿠폰 배정** (`server/routes/admin.js`의 `claimCoupon`)
  1. 참여자 문서에 짧은 잠금을 겁니다. 같은 참여자에 대한 동시 클릭은 하나만 진행합니다.
  2. `Coupon.findOneAndUpdate({status:'available'}, {status:'assigned', ...})`로 쿠폰 1개를 원자적으로 가져옵니다.
  3. 참여자에 연결합니다. 실패하면 쿠폰을 재고로 되돌립니다.
- **관리자 인증**: `ADMIN_PASSWORD` 로그인 → HMAC 서명 토큰(12시간). 서버에 세션을 저장하지 않아 재시작해도 로그인이 유지됩니다.

## 2. 폴더 구조

```
.
├── server/
│   ├── index.js            # 진입점 (DB 연결 → 서버 시작)
│   ├── app.js              # Express 앱 (보안 헤더, 라우트, 화면 3개)
│   ├── config.js           # 환경변수 + 행사 기본값 (글자 수 100, 게시판 60개, 사진 2MB, 분당 5회)
│   ├── db.js               # MongoDB 연결, 인덱스 동기화, 설정 읽기
│   ├── middleware/auth.js  # 관리자 로그인 토큰
│   ├── models/             # Participant, Coupon, Image, Setting
│   ├── routes/public.js    # 참여 제출 · 게시판 · 사진 · 접수 상태
│   ├── routes/admin.js     # 관리자 API 전부 (인증 필수)
│   └── utils/
│       ├── phone.js        # 번호 정규화 · 해시 · 암호화 · 마스킹
│       ├── sms.js          # sms: 링크 (아이폰 &body= / 안드로이드 ?body=)
│       └── filter.js       # 글 정리 + 욕설 필터 훅 (단어 목록·모드 수정 가능)
├── public/
│   ├── index.html  js/join.js   css/join.css    # 참여 화면
│   ├── board.html  js/board.js  css/board.css   # 게시판 화면
│   ├── admin.html  js/admin.js  css/admin.css   # 관리자 화면
│   └── css/common.css
├── test/api.test.js        # 완료 기준 자동 테스트
├── .env.example
├── render.yaml             # Render 자동 배포 설정
└── package.json
```

### 데이터 모델

- **participants**: `nickname`, `content`, `imageId`(→ `imageUrl`), `phoneHash`(unique), `phoneEncrypted`, `hidden`, `couponId`, `smsStatus`(none | pending | sent | failed), `createdAt`
- **coupons**: `code`(unique), `status`(available | assigned | void), `assignedTo`, `assignedAt`
  - `void`는 [재배정] 때 폐기된 쿠폰입니다. 이미 문자로 나갔을 수 있으므로 재고로 되돌리지 않습니다.
- **images**: 사진 바이너리, 형식, 크기
- **settings**: 문자 템플릿, 접수 열기/닫기, 소진 시 동작, 사진 허용 여부

---

## 3. 내 컴퓨터에서 실행하기

필요한 것: **Node.js 18.18 이상** (22 권장), MongoDB 연결 문자열(Atlas 무료 또는 로컬 MongoDB)

```bash
npm install
```

```bash
cp .env.example .env
```

`.env`를 열어 세 값을 채웁니다. `PHONE_HASH_SALT`는 아래 명령으로 만든 값을 쓰세요.

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

```bash
npm start
```

- 참여: http://localhost:3000
- 게시판: http://localhost:3000/board
- 관리자: http://localhost:3000/admin

같은 와이파이의 휴대폰으로 시험하려면 `http://<내 PC의 IP>:3000`으로 접속하세요.

### 테스트 실행

MongoDB가 필요합니다. 테스트는 `festa_test` DB를 만들었다가 지웁니다. **운영 DB 주소를 넣지 마세요.**

```bash
TEST_MONGODB_URI=mongodb://127.0.0.1:27017/festa_test npm test
```

### 완료 기준과 테스트 대응

| # | 완료 기준 | 확인 방법 |
| - | --- | --- |
| 1 | 같은 번호로 두 번 제출하면 두 번째는 거절 | 테스트 1, 1-b (형식이 달라도 같은 번호로 인식, 동시 10건 → 1건만 저장) |
| 2 | 게시판에 전화번호가 어디에도 안 보임 | 테스트 2 (게시판·공개 API·HTML에 번호·해시·암호문이 없는지 검사), 2-b (관리자 API 인증) |
| 3 | 재고 1개일 때 두 명 동시 발송 → 한 명만 배정 | 테스트 3, 3-b (같은 사람 5번 동시 클릭 → 쿠폰 1개만 소비) |
| 4 | 새 글이 새로고침 없이 게시판에 나타남 | 테스트 4 (API 최신순) + 브라우저에서 4초 안에 카드 등장 확인 |
| 5 | 안드로이드·아이폰 모두 문자앱이 올바르게 열림 | 테스트 5 (UA별 `?body=` / `&body=`, 한글 인코딩) — **실기기 확인은 아래 "리허설" 참고** |
| 6 | 숨긴 글이 게시판에서 사라짐 | 테스트 6 (숨김 글과 그 사진이 공개 API에서 사라지고, 다시 보이기 가능) |

이 밖에 XSS, 100자 제한, 욕설 마스킹, 2MB·이미지 형식 검사, 쿠폰 소진 두 가지 모드, 분당 5회 제한, 전체 삭제도 테스트합니다.

---

## 4. 배포: MongoDB Atlas 가입부터 행사 당일까지

### 4-1. MongoDB Atlas (무료 DB) 만들기

1. https://www.mongodb.com/cloud/atlas/register 에서 가입합니다(구글 계정 가능).
2. **Create a cluster → M0 (Free)** 를 고릅니다. 지역은 가까운 **Seoul(ap-northeast-2)** 또는 Tokyo를 고르고 만듭니다.
3. **Database Access → Add New Database User**
   - 아이디와 비밀번호를 정합니다. 비밀번호는 영문+숫자만 쓰면 주소에 넣을 때 편합니다.
   - 권한은 `Read and write to any database`로 둡니다.
4. **Network Access → Add IP Address → `Allow access from anywhere` (0.0.0.0/0)**
   - Render·Railway 서버 IP는 고정되지 않으므로 이렇게 열어야 합니다. 보안은 DB 아이디·비밀번호로 지킵니다.
5. **Database → Connect → Drivers** 에서 연결 문자열을 복사합니다.
   ```
   mongodb+srv://아이디:<password>@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority
   ```
   - `<password>`를 실제 비밀번호로 바꿉니다.
   - `.net/` 뒤에 DB 이름 `festa`를 넣습니다: `...mongodb.net/festa?retryWrites=true&w=majority`
   - 이것이 `MONGODB_URI` 입니다.

### 4-2. Render에 배포 (권장)

1. https://render.com 에 GitHub 계정으로 가입합니다.
2. **New → Blueprint** 를 누르고 이 저장소를 고릅니다. `render.yaml`이 자동으로 읽힙니다.
3. 환경변수 입력 칸에 두 값을 넣습니다.
   - `MONGODB_URI`: 위에서 만든 주소
   - `ADMIN_PASSWORD`: 관리자 비밀번호 (길고 추측하기 어렵게)
   - `PHONE_HASH_SALT`는 Render가 자동으로 만들어 줍니다.
4. **Apply**를 누르고 몇 분 기다리면 `https://gwangyang-festa.onrender.com` 같은 주소가 생깁니다.

Blueprint 없이 직접 만들 때는 **New → Web Service**를 고르고 아래처럼 설정합니다.
- Build Command: `npm ci --omit=dev`
- Start Command: `npm start`
- 환경변수 세 개 입력 (`PHONE_HASH_SALT`는 위 명령으로 생성)

> ⚠️ **Render 무료 플랜은 15분 동안 접속이 없으면 잠듭니다.** 깨어나는 데 30초~1분이 걸립니다. 행사 시작 10분 전에 게시판(`/board`)을 TV에 띄워 두세요. 게시판이 4초마다 서버에 요청하므로 행사 내내 잠들지 않습니다.

### 4-3. Railway에 배포 (대안)

1. https://railway.app 에 GitHub로 가입합니다.
2. **New Project → Deploy from GitHub repo** 를 누르고 이 저장소를 고릅니다.
3. **Variables** 탭에 `MONGODB_URI`, `ADMIN_PASSWORD`, `PHONE_HASH_SALT` 세 개를 넣습니다.
4. **Settings → Networking → Generate Domain** 으로 주소를 만듭니다.
   - 시작 명령은 `package.json`의 `npm start`가 자동으로 쓰입니다.
   - Railway는 무료 체험 크레딧 방식이니 요금 정책을 미리 확인하세요.

### 4-4. 행사 전 준비 (전날까지)

1. **관리자 로그인**: 운영자 휴대폰으로 `https://내주소/admin`에 들어가 로그인합니다. 홈 화면에 추가해 두면 편합니다.
2. **쿠폰 등록**: [쿠폰] 탭에 핀번호나 쿠폰 URL을 **한 줄에 하나씩** 붙여넣고 [등록하기]를 누릅니다. 상단에 재고 수가 나옵니다.
   - 쿠폰을 먼저 등록하세요. 재고가 0이면 "쿠폰이 모두 소진" 상태로 판단합니다.
3. **설정** 탭
   - **문자 템플릿**: `[사용기한]`을 실제 날짜로 바꿉니다. `{coupon}` 자리에 쿠폰이 들어갑니다.
   - **쿠폰이 소진되면**: "접수는 받고 안내" 또는 "접수 자체를 닫기" 중 하나를 고릅니다.
   - **사진 첨부 허용**: 사진을 받을지 정합니다.
4. **QR 코드**: 참여 주소(`https://내주소/`)로 QR 코드를 만들어 부스에 붙입니다. 네이버 QR이나 아무 QR 생성기를 쓰면 됩니다.
5. **리허설 (완료 기준 5 실기기 확인)**
   - 안드로이드 폰과 아이폰에서 각각 본인 번호로 참여합니다.
   - 관리자 화면에서 [문자 보내기]를 눌러 **문자앱에 번호와 내용이 채워지는지** 확인합니다.
   - 테스트 쿠폰 대신 가짜 코드(`TEST-1`)를 등록해서 해 보세요.
   - 확인이 끝나면 [설정] → [전체 데이터 삭제] (쿠폰 목록도 함께 삭제 체크) 후 진짜 쿠폰을 등록합니다.

### 4-5. 행사 당일 사용법

1. **TV/모니터**: 노트북 브라우저로 `/board`를 열고 [전체 화면]을 누릅니다. 오른쪽 위 점이 초록색이면 정상 연결, 빨간색이면 끊긴 상태입니다(자동 재시도).
2. **참여자**: QR → 닉네임·번호·글(·사진) 입력 → 동의 체크 → [등록하기]. 몇 초 안에 TV에 포스트잇이 붙습니다.
3. **운영자 휴대폰** (`/admin`, 8초마다 자동 갱신)
   1. [미발송] 필터를 눌러 대기자를 봅니다.
   2. **[📩 문자 보내기]** 를 누르면 쿠폰 1개가 배정되고 상태가 "발송 대기"가 되며 문자앱이 열립니다. 번호와 내용이 채워져 있으니 **전송**만 누르면 됩니다.
      - 문자앱이 자동으로 안 열리면 아래 시트의 [문자앱 열기]를 누르세요.
   3. 관리자 화면으로 돌아와 **[✅ 발송 완료]** 를 누릅니다.
   4. 문자가 안 갔으면 [발송 실패]를 누르고, 나중에 [문자 보내기 (재시도)]를 누릅니다. **같은 쿠폰**으로 다시 엽니다.
   5. 쿠폰 번호 자체가 잘못됐을 때만 **[재배정]** 을 누르세요. 기존 쿠폰은 폐기되고 새 쿠폰이 배정됩니다.
4. **부적절한 글**: [숨기기]를 누르면 4초 안에 TV에서 사라집니다. 사진도 공개 주소에서 차단됩니다. [보이기]로 되돌릴 수 있습니다.
5. **전화번호 확인**: 목록에는 `010-****-5678`처럼 가려져 보이고, [번호 보기]를 눌러야 전체가 보입니다.
6. **쿠폰이 다 떨어지면**: 설정에 따라 "쿠폰이 모두 소진되었습니다" 안내가 나오거나 접수가 닫힙니다. 쿠폰을 더 등록하면 바로 다시 열립니다. [설정]에서 접수를 수동으로 닫을 수도 있습니다.

### 4-6. 행사 종료 후 (개인정보 파기)

1. 모든 문자 발송을 마쳤는지 [발송 대기] / [실패] 필터로 확인합니다.
2. [설정] → **[전체 데이터 삭제]** → 확인창 → `전체삭제` 입력.
   - 참여자 글·사진·전화번호(암호문·해시)가 모두 지워집니다.
   - 쿠폰 목록은 체크하면 함께 지워지고, 안 하면 남지만 참여자와의 연결은 끊깁니다.
3. 필요하면 Atlas 클러스터와 Render 서비스도 삭제합니다.

---

## 5. 보안·개인정보 정리

- 전화번호는 공개 API(`/api/posts`, `/api/status`, `/api/images/*`)에서 **조회조차 하지 않습니다.** 관리자 API도 목록은 마스킹하고, [번호 보기] 요청 때만 복호화합니다.
- 관리자 API(`/api/admin/*`)는 로그인을 빼고 모두 토큰이 필요합니다. 로그인 시도는 15분에 10회로 제한됩니다.
- **제출 횟수 제한**: 같은 IP+기기는 분당 5회, 같은 IP 전체는 분당 60회입니다. 학교 와이파이처럼 여러 명이 한 IP를 쓰는 경우를 고려했습니다.
- **XSS**: 모든 화면이 사용자 글을 `textContent`로만 그립니다(HTML로 해석하지 않음). 또 보안 헤더(CSP)로 외부·인라인 스크립트 실행을 막습니다. 제어문자는 제거하고, 길이는 서버에서도 100자로 제한합니다.
- **욕설 필터**: `server/utils/filter.js`
  - `BLOCKED_WORDS`에 단어를 추가하세요.
  - `MODE`를 `'reject'`로 바꾸면 가리지 않고 등록을 거절합니다.
- **사진**
  - 2MB 제한, JPG/PNG/WEBP/GIF만 허용합니다.
  - 확장자가 아니라 **파일 내용(매직 바이트)** 으로 형식을 확인합니다.
  - 휴대폰에서 미리 1280px로 줄여서 올립니다.
- 비밀 값 세 개는 모두 환경변수로만 받습니다. `.env`는 `.gitignore`에 들어 있어 저장소에 올라가지 않습니다.
- ⚠️ `PHONE_HASH_SALT`를 행사 도중에 바꾸면 중복 확인과 번호 복호화가 깨집니다. **절대 바꾸지 마세요.**

## 6. 자주 바꾸는 값

| 항목 | 위치 |
| --- | --- |
| 글 최대 글자 수(100), 게시판 카드 수(60), 사진 용량(2MB), 분당 제출 횟수(5) | `server/config.js` |
| 문자 템플릿, 접수 열기/닫기, 소진 시 동작, 사진 허용 | 관리자 화면 [설정] |
| 동의 문구, 안내 문구 | `public/index.html`, `server/routes/public.js`의 `MESSAGES` |
| 게시판 색상·기울기·갱신 주기(4초) | `public/js/board.js` 위쪽 상수, `public/css/board.css` |
