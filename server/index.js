const { loadConfig } = require('./config');
const { connectDb } = require('./db');
const { createApp } = require('./app');

async function main() {
  const config = loadConfig();
  await connectDb(config.mongodbUri);
  console.log('[db] MongoDB 연결됨');

  const app = createApp(config);
  app.listen(config.port, () => {
    console.log(`[server] http://localhost:${config.port}`);
    console.log('  참여 화면  /');
    console.log('  게시판     /board');
    console.log('  관리자     /admin');
  });
}

main().catch((err) => {
  console.error('[fatal]', err.message);
  process.exit(1);
});
