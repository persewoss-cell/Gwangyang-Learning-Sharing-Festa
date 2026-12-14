// 완료 기준(README "테스트 항목") 자동 검증
// 실행: MongoDB 가 필요합니다.  TEST_MONGODB_URI=mongodb://127.0.0.1:27017/festa_test npm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');

const { loadConfig } = require('../server/config');
const { connectDb } = require('../server/db');
const { createApp } = require('../server/app');
const Participant = require('../server/models/Participant');
const Coupon = require('../server/models/Coupon');
const Image = require('../server/models/Image');
const Setting = require('../server/models/Setting');

const TEST_URI = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/festa_test';
const PASSWORD = 'test-admin-password';
const SALT = 'test-salt-0123456789abcdef0123456789';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

let config;
let app;
let token;
let deviceSeq = 0;

// 1x1 PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function submit(fields, { image, ua } = {}) {
  let req = request(app)
    .post('/api/participants')
    .set('X-Device-Id', `dev-${deviceSeq++}`);
  if (ua) req = req.set('User-Agent', ua);
  const data = { nickname: '테스터', content: '안녕하세요', consent: 'true', ...fields };
  for (const [k, v] of Object.entries(data)) req = req.field(k, v);
  if (image) req = req.attach('image', image.buffer, { filename: image.name, contentType: image.type });
  return req;
}

const admin = (method, path) => request(app)[method](`/api/admin${path}`).set('Authorization', `Bearer ${token}`);

before(async () => {
  config = {
    ...loadConfig({ MONGODB_URI: TEST_URI, ADMIN_PASSWORD: PASSWORD, PHONE_HASH_SALT: SALT }),
    submitRateLimitPerMinute: 1000, // 기능 테스트 중엔 제한을 넉넉히 (rate limit 은 별도 테스트)
  };
  await connectDb(TEST_URI);
  await mongoose.connection.dropDatabase();
  await Promise.all([Participant.syncIndexes(), Coupon.syncIndexes(), Image.syncIndexes()]);
  app = createApp(config);
  const res = await request(app).post('/api/admin/login').send({ password: PASSWORD }).expect(200);
  token = res.body.token;
});

beforeEach(async () => {
  await Promise.all([Participant.deleteMany({}), Coupon.deleteMany({}), Image.deleteMany({}), Setting.deleteMany({})]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

// ── 1. 같은 번호 중복 참여 거절 ─────────────────────────────
test('1. 같은 번호로 두 번 제출하면 두 번째는 거절된다 (형식이 달라도 같은 번호로 인식)', async () => {
  await Coupon.create({ code: 'C-1' });
  const first = await submit({ phone: '010-1234-5678' }).expect(201);
  assert.equal(first.body.ok, true);
  assert.match(first.body.message, /등록되었습니다/);

  const second = await submit({ phone: '010 1234 5678', content: '두 번째' }).expect(409);
  assert.equal(second.body.error, '이미 참여하셨습니다');
  await submit({ phone: '+82 10-1234-5678' }).expect(409);
  assert.equal(await Participant.countDocuments(), 1);
});

test('1-b. 같은 번호로 동시에 10번 요청해도 1건만 저장된다', async () => {
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => submit({ phone: i % 2 ? '01099998888' : '010-9999-8888' }))
  );
  const statuses = results.map((r) => r.status).sort();
  assert.equal(statuses.filter((s) => s === 201).length, 1, `응답: ${statuses}`);
  assert.equal(statuses.filter((s) => s === 409).length, 9);
  assert.equal(await Participant.countDocuments(), 1);
});

test('1-c. 전화번호 형식 검증과 동의 체크', async () => {
  await submit({ phone: '01112345678' }).expect(400);
  await submit({ phone: '010-1234-567' }).expect(400);
  const r = await submit({ phone: '01012340000', consent: 'false' }).expect(400);
  assert.match(r.body.error, /동의/);
  assert.equal(await Participant.countDocuments(), 0);
});

// ── 2. 전화번호 비노출 ───────────────────────────────────
test('2. 게시판·공개 API·화면 어디에도 전화번호가 없다', async () => {
  await submit({ phone: '010-5555-1234', nickname: '번호숨김', content: '내 번호는 안 보여야 해' }, {
    image: { buffer: PNG, name: 'a.png', type: 'image/png' },
  }).expect(201);
  const p = await Participant.findOne().lean();

  const responses = [
    await request(app).get('/api/posts').expect(200),
    await request(app).get('/api/status').expect(200),
    await request(app).get('/board').expect(200),
    await request(app).get('/').expect(200),
  ];
  const forbidden = ['01055551234', '010-5555-1234', '5555-1234', '55551234', p.phoneHash, p.phoneEncrypted];
  for (const r of responses) {
    for (const f of forbidden) assert.ok(!r.text.includes(f), `${r.req.path} 응답에 "${f}" 포함`);
    assert.ok(!/phone/i.test(r.req.path === '/api/posts' ? JSON.stringify(r.body) : ''), 'posts 에 phone 필드');
  }
  const post = responses[0].body.posts[0];
  assert.deepEqual(Object.keys(post).sort(), ['content', 'createdAt', 'id', 'imageUrl', 'nickname']);
});

test('2-b. 관리자 API는 인증 없이 접근할 수 없다', async () => {
  for (const [m, path] of [
    ['get', '/participants'],
    ['get', '/summary'],
    ['get', '/coupons'],
    ['post', '/coupons'],
    ['get', '/settings'],
    ['post', '/wipe'],
    ['post', '/participants/000000000000000000000000/send'],
    ['get', '/participants/000000000000000000000000/phone'],
  ]) {
    await request(app)[m](`/api/admin${path}`).expect(401);
    await request(app)[m](`/api/admin${path}`).set('Authorization', 'Bearer forged.token').expect(401);
  }
  await request(app).post('/api/admin/login').send({ password: 'wrong' }).expect(401);
});

test('2-c. 관리자 목록은 마스킹, [번호 보기]로만 전체 번호', async () => {
  await submit({ phone: '010-2222-3333' }).expect(201);
  const list = await admin('get', '/participants').expect(200);
  const p = list.body.participants[0];
  assert.equal(p.phoneMasked, '010-****-3333');
  assert.ok(!JSON.stringify(list.body).includes('2222'));
  const full = await admin('get', `/participants/${p.id}/phone`).expect(200);
  assert.equal(full.body.phone, '010-2222-3333');
});

// ── 3. 쿠폰 원자적 배정 ─────────────────────────────────
test('3. 쿠폰 재고 1개일 때 두 명이 동시에 [문자 보내기]를 눌러도 한 명만 배정된다', async () => {
  await Coupon.create({ code: 'ONLY-ONE' });
  await submit({ phone: '01011110001', nickname: 'A' }).expect(201);
  await submit({ phone: '01011110002', nickname: 'B' }).expect(201);
  const [a, b] = await Participant.find().lean();

  const [ra, rb] = await Promise.all([admin('post', `/participants/${a._id}/send`), admin('post', `/participants/${b._id}/send`)]);
  const statuses = [ra.status, rb.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const loser = ra.status === 409 ? ra : rb;
  assert.match(loser.body.error, /재고가 없습니다/);

  const withCoupon = await Participant.find({ couponId: { $ne: null } }).lean();
  assert.equal(withCoupon.length, 1);
  assert.equal(withCoupon[0].smsStatus, 'pending');
  const coupon = await Coupon.findOne().lean();
  assert.equal(coupon.status, 'assigned');
  assert.equal(String(coupon.assignedTo), String(withCoupon[0]._id));
});

test('3-b. 같은 참여자 버튼을 여러 번 동시에 눌러도 쿠폰은 1개만 소비된다', async () => {
  await Coupon.insertMany([{ code: 'X1' }, { code: 'X2' }, { code: 'X3' }]);
  await submit({ phone: '01011110003' }).expect(201);
  const p = await Participant.findOne().lean();
  const rs = await Promise.all(Array.from({ length: 5 }, () => admin('post', `/participants/${p._id}/send`)));
  assert.ok(rs.every((r) => r.status === 200));
  const codes = new Set(rs.map((r) => r.body.participant.coupon.code));
  assert.equal(codes.size, 1, '모든 응답이 같은 쿠폰');
  assert.equal(await Coupon.countDocuments({ status: 'assigned' }), 1);
  assert.equal(await Coupon.countDocuments({ status: 'available' }), 2);
});

test('3-c. 발송 완료 / 실패 / 재시도 / 재배정 흐름', async () => {
  await Coupon.insertMany([
    { code: 'R1', createdAt: new Date(1) },
    { code: 'R2', createdAt: new Date(2) },
  ]);
  await submit({ phone: '01011110004' }).expect(201);
  const p = await Participant.findOne().lean();

  const s1 = await admin('post', `/participants/${p._id}/send`).expect(200);
  assert.equal(s1.body.participant.coupon.code, 'R1');
  await admin('post', `/participants/${p._id}/failed`).expect(200);
  assert.equal((await Participant.findById(p._id)).smsStatus, 'failed');

  // 재시도: 같은 쿠폰, 상태는 다시 대기
  const s2 = await admin('post', `/participants/${p._id}/send`).expect(200);
  assert.equal(s2.body.participant.coupon.code, 'R1');
  assert.equal(s2.body.participant.smsStatus, 'pending');

  // 재배정: R1 폐기, R2 배정
  const s3 = await admin('post', `/participants/${p._id}/reassign`).expect(200);
  assert.equal(s3.body.participant.coupon.code, 'R2');
  assert.equal((await Coupon.findOne({ code: 'R1' })).status, 'void');

  await admin('post', `/participants/${p._id}/sent`).expect(200);
  assert.equal((await Participant.findById(p._id)).smsStatus, 'sent');

  // 재고 없음 → 재배정 거절, 기존 쿠폰 유지
  await admin('post', `/participants/${p._id}/reassign`).expect(409);
  assert.equal((await Participant.findById(p._id).populate('couponId')).couponId.code, 'R2');
});

test('3-d. 쿠폰 일괄 등록: 한 줄에 하나, 중복·빈 줄 제외, 붙여넣은 순서대로 배정', async () => {
  const r = await admin('post', '/coupons').send({ text: 'AAA\n\n BBB \nAAA\nCCC\r\n' }).expect(200);
  assert.equal(r.body.inserted, 3);
  assert.equal(r.body.available, 3);
  const again = await admin('post', '/coupons').send({ text: 'CCC\nDDD' }).expect(200);
  assert.equal(again.body.inserted, 1);

  await submit({ phone: '01011110005' }).expect(201);
  const p = await Participant.findOne().lean();
  const s = await admin('post', `/participants/${p._id}/send`).expect(200);
  assert.equal(s.body.participant.coupon.code, 'AAA');
});

// ── 4. 새 글 실시간 반영 (폴링 API) ─────────────────────────
test('4. 새 글이 등록 즉시 게시판 API 최신순 맨 앞에 나타난다 (최대 60개)', async () => {
  const before = await request(app).get('/api/posts').expect(200);
  assert.equal(before.body.posts.length, 0);
  await submit({ phone: '01020000001', content: '첫 글' }).expect(201);
  await submit({ phone: '01020000002', content: '둘째 글' }).expect(201);
  const r = await request(app).get('/api/posts').expect(200);
  assert.deepEqual(
    r.body.posts.map((p) => p.content),
    ['둘째 글', '첫 글']
  );
  assert.equal(r.headers['cache-control'], 'no-store');

  // 60개 제한
  const docs = Array.from({ length: 65 }, (_, i) => ({
    nickname: `n${i}`,
    content: `c${i}`,
    phoneHash: `h${i}`,
    phoneEncrypted: 'x',
  }));
  await Participant.insertMany(docs);
  const many = await request(app).get('/api/posts').expect(200);
  assert.equal(many.body.posts.length, 60);
});

// ── 5. sms: 링크 형식 ───────────────────────────────────
test('5. [문자 보내기] 링크: 아이폰은 &body=, 안드로이드는 ?body=, 한글은 URL 인코딩', async () => {
  await Coupon.create({ code: 'PIN 1234&5678' });
  await submit({ phone: '010-7777-8888' }).expect(201);
  const p = await Participant.findOne().lean();
  await admin('put', '/settings').send({ smsTemplate: '[광양중동초 부스] 감사합니다! 상품권: {coupon} / 기한: 12.31' }).expect(200);

  const android = await admin('post', `/participants/${p._id}/send`).set('User-Agent', ANDROID_UA).expect(200);
  const iphone = await admin('post', `/participants/${p._id}/send`).set('User-Agent', IPHONE_UA).expect(200);

  const body = '[광양중동초 부스] 감사합니다! 상품권: PIN 1234&5678 / 기한: 12.31';
  assert.equal(android.body.sms.url, `sms:01077778888?body=${encodeURIComponent(body)}`);
  assert.equal(iphone.body.sms.url, `sms:01077778888&body=${encodeURIComponent(body)}`);
  assert.ok(!/[가-힣 &]/.test(android.body.sms.url.split('body=')[1]), '본문이 인코딩되어야 함');
  assert.equal(decodeURIComponent(iphone.body.sms.url.split('body=')[1]), body);

  // 템플릿에는 {coupon} 이 반드시 있어야 함
  await admin('put', '/settings').send({ smsTemplate: '쿠폰 없음' }).expect(400);
});

// ── 6. 숨김 ─────────────────────────────────────────────
test('6. 숨김 처리한 글은 게시판과 공개 사진에서 사라지고, 다시 보이게 할 수 있다', async () => {
  await submit({ phone: '01030000001', content: '숨길 글' }, { image: { buffer: PNG, name: 'a.png', type: 'image/png' } }).expect(201);
  await submit({ phone: '01030000002', content: '남을 글' }).expect(201);
  const target = await Participant.findOne({ content: '숨길 글' }).lean();
  const imgUrl = `/api/images/${target.imageId}`;
  await request(app).get(imgUrl).expect(200).expect('Content-Type', 'image/png');

  await admin('post', `/participants/${target._id}/hidden`).send({ hidden: true }).expect(200);
  const r = await request(app).get('/api/posts').expect(200);
  assert.deepEqual(r.body.posts.map((p) => p.content), ['남을 글']);
  await request(app).get(imgUrl).expect(404);
  await admin('get', `/images/${target.imageId}`).expect(200); // 관리자는 볼 수 있음

  await admin('post', `/participants/${target._id}/hidden`).send({ hidden: false }).expect(200);
  const r2 = await request(app).get('/api/posts').expect(200);
  assert.equal(r2.body.posts.length, 2);
});

// ── 기타 보안·운영 ───────────────────────────────────────
test('XSS: 스크립트가 들어간 글도 문자열로만 저장·반환된다 (화면은 textContent 로 출력)', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  await submit({ phone: '01040000001', content: evil, nickname: '<b>x</b>' }).expect(201);
  const r = await request(app).get('/api/posts').expect(200);
  assert.equal(r.body.posts[0].content, evil);
  assert.match(r.headers['content-type'], /application\/json/);
  assert.match(r.headers['content-security-policy'], /script-src 'self'/);
});

test('글 길이 제한(100자)과 욕설 마스킹', async () => {
  await submit({ phone: '01040000002', content: '가'.repeat(101) }).expect(400);
  await submit({ phone: '01040000003', content: '가'.repeat(100) }).expect(201);
  await submit({ phone: '01040000004', content: '정말 씨 발 짜증나', nickname: '병신' }).expect(201);
  const p = await Participant.findOne({ phoneHash: { $exists: true }, content: /짜증/ }).lean();
  assert.ok(!p.content.includes('씨 발'));
  assert.ok(p.content.includes('*'));
  assert.equal(p.nickname, '**');
});

test('사진: 2MB 초과·이미지 아닌 파일은 거절', async () => {
  const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]);
  await submit({ phone: '01050000001' }, { image: { buffer: big, name: 'big.png', type: 'image/png' } }).expect(413);
  await submit({ phone: '01050000002' }, { image: { buffer: Buffer.from('hello'), name: 'a.txt', type: 'text/plain' } }).expect(400);
  // 확장자/타입만 이미지로 속인 파일
  await submit({ phone: '01050000003' }, {
    image: { buffer: Buffer.from('<script>alert(1)</script>xxxxxxxx'), name: 'a.png', type: 'image/png' },
  }).expect(400);
  assert.equal(await Participant.countDocuments(), 0);
  assert.equal(await Image.countDocuments(), 0);
});

test('쿠폰 소진: notify 모드는 접수 + 안내, close 모드는 접수 거절', async () => {
  // 쿠폰 1개, 첫 참여자가 가져가면 소진
  await Coupon.create({ code: 'S1' });
  const r1 = await submit({ phone: '01060000001' }).expect(201);
  assert.equal(r1.body.soldOut, false);
  const r2 = await submit({ phone: '01060000002' }).expect(201);
  assert.equal(r2.body.soldOut, true);
  assert.match(r2.body.message, /쿠폰이 모두 소진되었습니다/);

  await admin('put', '/settings').send({ soldOutMode: 'close' }).expect(200);
  const status = await request(app).get('/api/status').expect(200);
  assert.equal(status.body.acceptingOpen, false);
  const r3 = await submit({ phone: '01060000003' }).expect(403);
  assert.match(r3.body.error, /소진/);

  // 쿠폰을 더 넣으면 다시 열림
  await admin('post', '/coupons').send({ text: 'S2\nS3' }).expect(200);
  await submit({ phone: '01060000003' }).expect(201);

  // 수동으로 접수 닫기
  await admin('put', '/settings').send({ acceptingOpen: false }).expect(200);
  await submit({ phone: '01060000004' }).expect(403);
});

test('rate limit: 같은 기기에서 분당 5회 초과 제출은 429', async () => {
  const limitedApp = createApp({ ...config, submitRateLimitPerMinute: 5 });
  const codes = [];
  for (let i = 0; i < 7; i++) {
    const r = await request(limitedApp)
      .post('/api/participants')
      .set('X-Device-Id', 'same-device')
      .field('nickname', 'x')
      .field('content', 'y')
      .field('consent', 'true')
      .field('phone', `0107000000${i}`);
    codes.push(r.status);
  }
  assert.deepEqual(codes.slice(0, 5), [201, 201, 201, 201, 201]);
  assert.deepEqual(codes.slice(5), [429, 429]);
});

test('전체 데이터 삭제: 확인 문구가 있어야 하고, 참여자·사진을 모두 지운다', async () => {
  await Coupon.create({ code: 'W1' });
  await submit({ phone: '01080000001' }, { image: { buffer: PNG, name: 'a.png', type: 'image/png' } }).expect(201);
  const p = await Participant.findOne().lean();
  await admin('post', `/participants/${p._id}/send`).expect(200);

  await admin('post', '/wipe').send({}).expect(400);
  const r = await admin('post', '/wipe').send({ confirm: '전체삭제' }).expect(200);
  assert.deepEqual(r.body.deleted, { participants: 1, images: 1, coupons: 0 });
  assert.equal(await Participant.countDocuments(), 0);
  assert.equal(await Image.countDocuments(), 0);
  const c = await Coupon.findOne().lean();
  assert.equal(c.assignedTo, null, '쿠폰과 참여자 연결도 끊김');

  await admin('post', '/wipe').send({ confirm: '전체삭제', includeCoupons: true }).expect(200);
  assert.equal(await Coupon.countDocuments(), 0);
});
