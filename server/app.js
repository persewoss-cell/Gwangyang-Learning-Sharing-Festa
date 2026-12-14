const path = require('path');
const express = require('express');
const helmet = require('helmet');

const { createAuth } = require('./middleware/auth');
const { createPublicRouter } = require('./routes/public');
const { createAdminRouter } = require('./routes/admin');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createApp(config) {
  const app = express();
  const auth = createAuth(config);

  // Render/Railway 는 프록시 1단 뒤에서 동작 → 실제 접속 IP 로 rate limit 하기 위해 필요
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'img-src': ["'self'", 'data:', 'blob:'],
          'script-src': ["'self'"],
          'connect-src': ["'self'"],
          // 휴대폰에서 같은 와이파이의 PC(http://192.168.x.x)로 테스트할 때 깨지지 않도록 끔
          'upgrade-insecure-requests': null,
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );

  app.use(express.json({ limit: '200kb' }));

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  app.use('/api/admin', createAdminRouter(config, auth));
  app.use('/api', createPublicRouter(config));
  app.use('/api', (req, res) => res.status(404).json({ error: '없는 API 입니다.' }));

  // 화면 3개
  const page = (file) => (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, file));
  };
  app.get('/', page('index.html'));
  app.get(['/board', '/board/'], page('board.html'));
  app.get(['/admin', '/admin/'], page('admin.html'));
  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: '5m' }));

  // 에러 처리 (내부 정보는 응답에 넣지 않음)
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: '요청이 너무 큽니다.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: '잘못된 요청 형식입니다.' });
    console.error('[error]', err);
    return res.status(500).json({ error: '서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' });
  });

  return app;
}

module.exports = { createApp };
