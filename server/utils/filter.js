// 글 내용 정리 + 간단한 욕설 필터 "훅"
//
// - sanitizeText: 제어문자 제거, 공백 정리. (HTML 이스케이프는 화면에 그릴 때
//   textContent 로 처리하므로 DB에는 원문을 저장합니다. 어떤 화면도 innerHTML 을 쓰지 않습니다.)
// - checkProfanity: BLOCKED_WORDS 에 단어를 추가하거나, 이 함수를 원하는 로직으로 바꾸면 됩니다.
//   mode 를 'mask' 로 두면 욕설을 ***로 가려서 등록하고, 'reject' 면 등록을 거절합니다.

const MODE = 'mask'; // 'mask' | 'reject'

// 필요에 따라 단어를 추가하세요. (공백·특수문자를 끼워 넣은 변형도 잡도록 비교 시 제거합니다)
const BLOCKED_WORDS = [
  '시발', '씨발', 'ㅅㅂ', 'ㅆㅂ', '병신', 'ㅂㅅ', '개새끼', '좆', '존나', 'ㅈㄴ',
  '지랄', '미친놈', '미친년', '닥쳐', '꺼져', 'fuck', 'shit',
];

function sanitizeText(input, maxLength) {
  if (typeof input !== 'string') return '';
  const cleaned = input
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return Array.from(cleaned).slice(0, maxLength).join('');
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 단어 사이에 공백/특수문자가 끼어 있어도 잡는 정규식
const patterns = BLOCKED_WORDS.map(
  (w) => new RegExp(Array.from(w).map(escapeRegExp).join('[\\s._\\-*~!@#]*'), 'gi')
);

/**
 * @returns {{ ok: boolean, text: string, reason?: string }}
 */
function checkProfanity(text) {
  let found = false;
  let result = text;
  for (const re of patterns) {
    re.lastIndex = 0;
    if (re.test(result)) {
      found = true;
      re.lastIndex = 0;
      result = result.replace(re, (m) => '*'.repeat(Array.from(m).length));
    }
  }
  if (found && MODE === 'reject') {
    return { ok: false, text, reason: '바르고 고운 말을 사용해 주세요.' };
  }
  return { ok: true, text: result };
}

module.exports = { sanitizeText, checkProfanity, BLOCKED_WORDS };
