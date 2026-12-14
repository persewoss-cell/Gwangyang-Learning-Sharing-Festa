// sms: 링크 생성 — 아이폰과 안드로이드의 형식이 다릅니다.
//   안드로이드: sms:01012345678?body=내용
//   아이폰:     sms:01012345678&body=내용

function isIOS(userAgent = '') {
  // iPadOS 13+ 사파리는 'Macintosh' 로 보고하지만 터치를 지원하므로 클라이언트에서 별도 보정합니다.
  return /iPhone|iPad|iPod/i.test(userAgent);
}

function fillTemplate(template, coupon) {
  return String(template).split('{coupon}').join(coupon);
}

/**
 * @param {string} phone 정규화된 번호 (01012345678)
 * @param {string} body  문자 내용 (한글·특수문자는 여기서 URL 인코딩)
 * @param {string} userAgent 요청한 기기의 User-Agent
 */
function buildSmsUrl(phone, body, userAgent) {
  const separator = isIOS(userAgent) ? '&' : '?';
  return `sms:${phone}${separator}body=${encodeURIComponent(body)}`;
}

module.exports = { isIOS, fillTemplate, buildSmsUrl };
