// 환경변수와 행사 기본값을 한곳에서 관리합니다.
require('dotenv').config();

function required(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`환경변수 ${name} 이(가) 설정되지 않았습니다. .env.example 을 참고하세요.`);
  }
  return value.trim();
}

function loadConfig(overrides = {}) {
  const env = { ...process.env, ...overrides };
  const get = (name) => (overrides[name] !== undefined ? String(overrides[name]) : required(name));

  const config = {
    port: Number(env.PORT) || 3000,
    mongodbUri: get('MONGODB_URI'),
    adminPassword: get('ADMIN_PASSWORD'),
    // 이름 중복 확인·참가자 화면 열쇠·관리자 로그인 서명에 쓰는 비밀 값 (환경변수 이름은 이전 버전과 같게 유지)
    secret: get('PHONE_HASH_SALT'),

    // 행사 기본값 (관리자 화면의 '설정'에서 대부분 바꿀 수 있습니다)
    maxContentLength: 100, // 글 최대 글자 수
    boardLimit: 60, // 게시판에 표시할 최대 카드 수
    submitRateLimitPerMinute: 5, // 같은 IP+기기에서 분당 제출 횟수
    submitRateLimitPerIpPerMinute: 300, // 같은 IP 전체 분당 제출 수 (행사장 와이파이·프록시로 여러 명이 한 IP를 쓰는 경우 대비)
    adminTokenHours: 12, // 관리자 로그인 유지 시간
  };

  if (config.secret.length < 16) {
    throw new Error('PHONE_HASH_SALT 는 최소 16자 이상이어야 합니다 (32자 이상 권장).');
  }
  return config;
}

module.exports = { loadConfig };
