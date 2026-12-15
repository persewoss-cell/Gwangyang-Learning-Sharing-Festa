// 같은 사람 판별(소속+이름)과 참가자 화면 열쇠(토큰)
const crypto = require('crypto');

/** 공백·대소문자 차이를 없앤 '소속|이름' */
function normalizeIdentity(affiliation, name) {
  const clean = (s) => String(s || '').normalize('NFC').replace(/\s+/g, '').toLowerCase();
  return `${clean(affiliation)}|${clean(name)}`;
}

function hashIdentity(affiliation, name, secret) {
  return crypto.createHash('sha256').update(`identity:${normalizeIdentity(affiliation, name)}:${secret}`).digest('hex');
}

function newToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(`post-token:${token}`).digest('hex');
}

module.exports = { normalizeIdentity, hashIdentity, newToken, hashToken };
