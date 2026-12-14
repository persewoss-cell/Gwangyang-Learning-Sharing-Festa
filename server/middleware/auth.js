// 관리자 인증: 비밀번호 로그인 → 서명된 토큰(HMAC-SHA256) 발급.
// 서버에 세션을 저장하지 않으므로 재시작·재배포 후에도 로그인이 유지되고,
// ADMIN_PASSWORD 를 바꾸면 기존 토큰은 모두 무효가 됩니다.
const crypto = require('crypto');

function createAuth(config) {
  const key = crypto
    .createHash('sha256')
    .update(`admin-token:${config.adminPassword}:${config.phoneHashSalt}`)
    .digest();

  function sign(payload) {
    return crypto.createHmac('sha256', key).update(payload).digest('base64url');
  }

  function issueToken() {
    const exp = Date.now() + config.adminTokenHours * 60 * 60 * 1000;
    const payload = Buffer.from(JSON.stringify({ role: 'admin', exp })).toString('base64url');
    return { token: `${payload}.${sign(payload)}`, expiresAt: exp };
  }

  function verifyToken(token) {
    if (typeof token !== 'string' || !token.includes('.')) return false;
    const [payload, sig] = token.split('.');
    const expected = sign(payload);
    const a = Buffer.from(sig || '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return data.role === 'admin' && typeof data.exp === 'number' && data.exp > Date.now();
    } catch {
      return false;
    }
  }

  function checkPassword(input) {
    if (typeof input !== 'string') return false;
    // 길이 차이로 인한 타이밍 노출을 막기 위해 해시끼리 비교
    const a = crypto.createHash('sha256').update(input).digest();
    const b = crypto.createHash('sha256').update(config.adminPassword).digest();
    return crypto.timingSafeEqual(a, b);
  }

  function requireAdmin(req, res, next) {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!verifyToken(token)) {
      return res.status(401).json({ error: '관리자 로그인이 필요합니다.' });
    }
    return next();
  }

  return { issueToken, verifyToken, checkPassword, requireAdmin };
}

module.exports = { createAuth };
