// 전화번호 정규화 · 해시 · 암호화 · 마스킹
const crypto = require('crypto');

/**
 * 하이픈·공백·점·괄호를 제거하고 010으로 시작하는 11자리인지 확인합니다.
 * +82 10-xxxx-xxxx 형식도 010 으로 바꿔 받아줍니다.
 * @returns {string|null} '01012345678' 또는 형식이 틀리면 null
 */
function normalizePhone(input) {
  if (typeof input !== 'string') return null;
  let digits = input.replace(/[\s\-().]/g, '');
  if (digits.startsWith('+82')) digits = '0' + digits.slice(3);
  else if (digits.startsWith('82') && digits.length === 12) digits = '0' + digits.slice(2);
  return /^010\d{8}$/.test(digits) ? digits : null;
}

function hashPhone(normalized, salt) {
  return crypto.createHash('sha256').update(`${normalized}:${salt}`).digest('hex');
}

// 암호화 키는 SALT에서 별도로 파생해, 해시와 같은 값을 재사용하지 않습니다.
function deriveKey(salt) {
  return crypto.createHash('sha256').update(`phone-encryption-key:${salt}`).digest();
}

/** AES-256-GCM 암호화. 결과: iv.tag.ciphertext (base64url) */
function encryptPhone(normalized, salt) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(salt), iv);
  const enc = Buffer.concat([cipher.update(normalized, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, enc].map((b) => b.toString('base64url')).join('.');
}

function decryptPhone(payload, salt) {
  try {
    const [iv, tag, enc] = payload.split('.').map((s) => Buffer.from(s, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(salt), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** 01012345678 -> 010-****-5678 */
function maskPhone(normalized) {
  if (!normalized) return '';
  return `${normalized.slice(0, 3)}-****-${normalized.slice(7)}`;
}

/** 01012345678 -> 010-1234-5678 */
function formatPhone(normalized) {
  if (!normalized) return '';
  return `${normalized.slice(0, 3)}-${normalized.slice(3, 7)}-${normalized.slice(7)}`;
}

module.exports = { normalizePhone, hashPhone, encryptPhone, decryptPhone, maskPhone, formatPhone };
