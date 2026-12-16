// 자동 테스트 — 실행: TEST_MONGODB_URI=mongodb://127.0.0.1:27017/festa_test npm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');

const { loadConfig } = require('../server/config');
const { connectDb } = require('../server/db');
const { createApp } = require('../server/app');
const Participant = require('../server/models/Participant');
const Setting = require('../server/models/Setting');

const TEST_URI = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/festa_test';
const PASSWORD = 'test-admin-password';
const SECRET = 'test-secret-0123456789abcdef0123456789';

let config;
let app;
let token;
let deviceSeq = 0;
let nameSeq = 0;

function submit(fields = {}) {
  return request(app)
    .post('/api/participants')
    .set('X-Device-Id', `dev-${deviceSeq++}`)
    .send({
      affiliation: '광양00초등학교',
      position: '교사',
      name: `참가자${nameSeq++}`,
      category: 'r_booth',
      content: '안녕하세요',
      ...fields,
    });
}

const admin = (method, path) => request(app)[method](`/api/admin${path}`).set('Authorization', `Bearer ${token}`);
const setStock = (stock) => admin('put', '/gift').send({ stock }).expect(200);
const confirmGift = (postToken) => request(app).post('/api/my-post/confirm').set('X-Post-Token', postToken);
const stockNow = async () => (await Setting.findById('main').lean()).giftStock;

before(async () => {
  config = {
    ...loadConfig({ MONGODB_URI: TEST_URI, ADMIN_PASSWORD: PASSWORD, PHONE_HASH_SALT: SECRET }),
    submitRateLimitPerMinute: 1000, // 기능 테스트 중엔 제한을 넉넉히 (rate limit 은 별도 테스트)
  };
  await connectDb(TEST_URI);
  await mongoose.connection.dropDatabase();
  await Participant.syncIndexes();
  app = createApp(config);
  const res = await request(app).post('/api/admin/login').send({ password: PASSWORD }).expect(200);
  token = res.body.token;
});

beforeEach(async () => {
  await Promise.all([Participant.deleteMany({}), Setting.deleteMany({})]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

// ── 참여 ───────────────────────────────────────────────
test('참여하면 내 포스트잇(이름 전체)과 휴대폰 열쇠가 돌아오고, 안내 문구가 나온다', async () => {
  await setStock(5);
  const r = await submit({ name: '김민수', category: 'q_2030', content: '질문 있어요' }).expect(201);
  assert.ok(r.body.token && r.body.token.length >= 20);
  assert.equal(r.body.message, '등록되었습니다! 운영진에게 보여주시고 기념품을 수령하세요.');
  assert.equal(r.body.post.author, '광양00초등학교 교사 김민수');
  assert.equal(r.body.post.content, '질문 있어요');
  assert.equal(r.body.post.category.key, 'q_2030');
  assert.equal(r.body.post.giftedAt, null);
  assert.equal(r.body.post.giftAvailable, true);

  // DB 에는 열쇠 원문이 아니라 해시만
  const p = await Participant.findOne().lean();
  assert.notEqual(p.tokenHash, r.body.token);
  assert.ok(!JSON.stringify(p).includes(r.body.token));
});

test('같은 소속+이름은 한 번만 (띄어쓰기·대소문자가 달라도 같은 사람)', async () => {
  await submit({ affiliation: '광양00초등학교', name: '김민수' }).expect(201);
  const r = await submit({ affiliation: '광양00 초등학교', name: '김 민수', content: '두 번째' }).expect(409);
  assert.equal(r.body.error, '이미 참여하셨습니다');
  await submit({ affiliation: '광양00초등학교', name: '김민서' }).expect(201); // 다른 사람
  await submit({ affiliation: '다른학교', name: '김민수' }).expect(201); // 소속이 다르면 다른 사람
  assert.equal(await Participant.countDocuments(), 3);
});

test('같은 사람이 동시에 10번 제출해도 1건만 저장된다', async () => {
  const rs = await Promise.all(Array.from({ length: 10 }, () => submit({ affiliation: 'A학교', name: '동시' })));
  const statuses = rs.map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 201).length, 1, `응답: ${statuses}`);
  assert.equal(statuses.filter((s) => s === 409).length, 9);
});

test('소속·직위·이름·유형은 필수, 유형은 목록에 있는 값만', async () => {
  for (const [field, msg] of [
    ['affiliation', /소속/],
    ['position', /직위/],
    ['name', /이름/],
  ]) {
    const r = await submit({ [field]: '   ' }).expect(400);
    assert.match(r.body.error, msg);
  }
  await submit({ category: '' }).expect(400);
  await submit({ category: 'hacker' }).expect(400);
  await submit({ content: '' }).expect(400);
  assert.equal(await Participant.countDocuments(), 0);
});

test('유형 목록 10가지(질문 맨 위에 한지샘)가 /api/status 로 제공된다', async () => {
  const r = await request(app).get('/api/status').expect(200);
  assert.deepEqual(r.body.categoryGroups.map((g) => g.label), ['궁금한 점 질문하기', '소감·의견 나누기', '기타']);
  const keys = r.body.categoryGroups.flatMap((g) => g.items.map((i) => i.key));
  assert.deepEqual(keys, ['h_q', 'q_2030', 'q_school', 'q_join', 'q_material', 'r_booth', 'r_apply', 'r_future', 'r_cheer', 'etc']);
});

test('한지샘 궁금해요는 분홍 테마 + 질문으로 분류, 다른 유형은 테마 없음', async () => {
  await submit({ name: '이한지', category: 'h_q', content: '한자 수업 몇 학년부터?' }).expect(201);
  await submit({ name: '박한자', category: 'h_apply', content: '없어진 유형' }).expect(400);
  await submit({ name: '김민수', category: 'q_2030', content: '2030 질문' }).expect(201);
  const r = await request(app).get('/api/posts').expect(200);
  const q = r.body.posts.find((p) => p.category.key === 'h_q');
  const o = r.body.posts.find((p) => p.category.key === 'q_2030');
  assert.equal(q.category.theme, 'hanji');
  assert.equal(q.category.isQuestion, true);
  assert.equal(o.category.theme, null);
});

test('창을 닫았다 열어도 열쇠로 내 포스트잇을 다시 볼 수 있고, 열쇠가 틀리면 못 본다', async () => {
  const r = await submit({ name: '홍길동', content: '내 글' }).expect(201);
  const mine = await request(app).get('/api/my-post').set('X-Post-Token', r.body.token).expect(200);
  assert.equal(mine.body.post.content, '내 글');
  assert.equal(mine.body.post.author, '광양00초등학교 교사 홍길동');
  await request(app).get('/api/my-post').set('X-Post-Token', 'wrong-token-wrong-token-1234').expect(404);
  await request(app).get('/api/my-post').expect(404);
});

// ── 운영진 확인 → 기념품 지급 ────────────────────────────
test('[운영진 확인]을 누르면 지급 처리되고 남은 기념품이 1 줄어든다', async () => {
  await setStock(3);
  const r = await submit({ name: '김민수' }).expect(201);
  const c = await confirmGift(r.body.token).expect(200);
  assert.ok(c.body.post.giftedAt);
  assert.equal(c.body.message, '기념품 수령 완료! 참여해 주셔서 감사합니다.');
  assert.equal(await stockNow(), 2);

  // 다시 눌러도 두 번 지급되지 않음
  const again = await confirmGift(r.body.token).expect(409);
  assert.equal(again.body.error, '이미 기념품을 받으셨습니다.');
  assert.equal(await stockNow(), 2);

  const p = await Participant.findOne().lean();
  assert.equal(p.giftedBy, 'participant');
});

test('같은 사람 버튼을 동시에 5번 눌러도 기념품은 1개만 줄어든다', async () => {
  await setStock(10);
  const r = await submit().expect(201);
  const rs = await Promise.all(Array.from({ length: 5 }, () => confirmGift(r.body.token)));
  assert.equal(rs.filter((x) => x.status === 200).length, 1);
  assert.equal(await stockNow(), 9);
});

test('기념품이 1개 남았을 때 두 사람이 동시에 확인을 눌러도 한 명만 받는다', async () => {
  await setStock(1);
  const a = await submit({ name: 'A' }).expect(201);
  const b = await submit({ name: 'B' }).expect(201);
  const [ra, rb] = await Promise.all([confirmGift(a.body.token), confirmGift(b.body.token)]);
  assert.deepEqual([ra.status, rb.status].sort(), [200, 409]);
  const loser = ra.status === 409 ? ra : rb;
  assert.equal(loser.body.error, '기념품이 모두 소진되었습니다.');
  assert.equal(await stockNow(), 0);
  assert.equal(await Participant.countDocuments({ giftedAt: { $ne: null } }), 1);
});

test('기념품이 0개면: 글은 접수되고 소진 안내, 확인을 눌러도 지급되지 않음', async () => {
  await setStock(0);
  const status = await request(app).get('/api/status').expect(200);
  assert.equal(status.body.acceptingOpen, true);
  assert.equal(status.body.giftAvailable, false);

  const r = await submit().expect(201);
  assert.equal(r.body.message, '등록되었습니다! 참여해 주셔서 감사합니다.');
  assert.doesNotMatch(r.body.message, /기념품/);
  assert.equal((await request(app).get('/api/posts').expect(200)).body.giftAvailable, false);
  assert.equal(r.body.post.giftAvailable, false);
  const c = await confirmGift(r.body.token).expect(409);
  assert.equal(c.body.noStock, true);
  assert.equal(await stockNow(), 0);
  assert.equal((await Participant.findOne().lean()).giftedAt, null);
});

// ── 관리자: 기념품 개수, 지급 내역, 지급 처리/취소 ─────────────
test('관리자: 남은 개수 직접 입력 / 더하기·빼기 (0 아래로는 못 내려감)', async () => {
  let r = await admin('put', '/gift').send({ stock: 100 }).expect(200);
  assert.equal(r.body.giftStock, 100);
  r = await admin('put', '/gift').send({ delta: 10 }).expect(200);
  assert.equal(r.body.giftStock, 110);
  r = await admin('put', '/gift').send({ delta: -1 }).expect(200);
  assert.equal(r.body.giftStock, 109);
  await admin('put', '/gift').send({ delta: -200 }).expect(400);
  await admin('put', '/gift').send({ stock: -1 }).expect(400);
  await admin('put', '/gift').send({ stock: 1.5 }).expect(400);
  await admin('put', '/gift').send({ stock: 'abc' }).expect(400);
  await admin('put', '/gift').send({}).expect(400);
  assert.equal(await stockNow(), 109);
});

test('관리자: 누가 언제 받았는지, 몇 개 남았는지 확인 + 관리자 화면에서 지급·취소', async () => {
  await setStock(5);
  const a = await submit({ name: '김민수' }).expect(201);
  await submit({ name: '이서연' }).expect(201);
  await confirmGift(a.body.token).expect(200);

  let summary = await admin('get', '/summary').expect(200);
  assert.deepEqual(
    { participants: summary.body.participants, gifted: summary.body.gifted, notGifted: summary.body.notGifted, giftStock: summary.body.giftStock },
    { participants: 2, gifted: 1, notGifted: 1, giftStock: 4 }
  );

  const list = (await admin('get', '/participants').expect(200)).body.participants;
  const kim = list.find((p) => p.name === '김민수');
  const lee = list.find((p) => p.name === '이서연');
  assert.ok(kim.giftedAt);
  assert.equal(kim.giftedBy, 'participant');
  assert.equal(lee.giftedAt, null);

  // 관리자 화면에서 지급
  const g = await admin('post', `/participants/${lee.id}/gift`).expect(200);
  assert.equal(g.body.giftStock, 3);
  assert.equal(g.body.participant.giftedBy, 'admin');
  await admin('post', `/participants/${lee.id}/gift`).expect(409); // 두 번은 안 됨

  // 지급 취소 → 개수 복구
  const u = await admin('post', `/participants/${kim.id}/ungift`).expect(200);
  assert.equal(u.body.giftStock, 4);
  assert.equal(u.body.participant.giftedAt, null);
  await admin('post', `/participants/${kim.id}/ungift`).expect(400);

  summary = await admin('get', '/summary').expect(200);
  assert.equal(summary.body.gifted, 1);
  assert.equal(summary.body.giftStock, 4);
});

test('관리자: 재고 0이면 관리자 화면 지급도 막힌다', async () => {
  await setStock(0);
  await submit().expect(201);
  const p = await Participant.findOne().lean();
  const r = await admin('post', `/participants/${p._id}/gift`).expect(409);
  assert.equal(r.body.noStock, true);
});

test('관리자 API는 인증 없이 접근할 수 없다', async () => {
  for (const [m, path] of [
    ['get', '/participants'],
    ['get', '/summary'],
    ['get', '/gift'],
    ['put', '/gift'],
    ['get', '/settings'],
    ['post', '/wipe'],
    ['get', '/export.csv'],
    ['post', '/participants/000000000000000000000000/gift'],
    ['post', '/participants/000000000000000000000000/ungift'],
  ]) {
    await request(app)[m](`/api/admin${path}`).expect(401);
    await request(app)[m](`/api/admin${path}`).set('Authorization', 'Bearer forged.token').expect(401);
  }
  await request(app).post('/api/admin/login').send({ password: 'wrong' }).expect(401);
});

// ── 게시판 ───────────────────────────────────────────────
test('게시판에는 이름 가운데가 가려지고, 열쇠·해시는 어디에도 없다', async () => {
  const r = await submit({ name: '홍길동', category: 'q_school', content: '연구학교 질문' }).expect(201);
  const p = await Participant.findOne().lean();
  const responses = [
    await request(app).get('/api/posts').expect(200),
    await request(app).get('/api/status').expect(200),
    await request(app).get('/board').expect(200),
  ];
  for (const res of responses) {
    for (const f of ['홍길동', r.body.token, p.tokenHash, p.identityHash]) {
      assert.ok(!res.text.includes(f), `${res.req.path} 응답에 "${f}" 포함`);
    }
  }
  const post = responses[0].body.posts[0];
  assert.deepEqual(Object.keys(post).sort(), ['author', 'category', 'content', 'createdAt', 'id']);
  assert.equal(post.author, '광양00초등학교 교사 홍○동');
});

test('새 글이 등록 즉시 게시판 API 맨 앞에 나타나고, 최대 60개', async () => {
  await submit({ content: '첫 글' }).expect(201);
  await submit({ content: '둘째 글' }).expect(201);
  const r = await request(app).get('/api/posts').expect(200);
  assert.deepEqual(r.body.posts.map((p) => p.content), ['둘째 글', '첫 글']);
  assert.equal(r.headers['cache-control'], 'no-store');

  await Participant.insertMany(
    Array.from({ length: 65 }, (_, i) => ({
      affiliation: 'a',
      position: 'p',
      name: `n${i}`,
      category: 'r_cheer',
      content: `c${i}`,
      identityHash: `h${i}`,
      tokenHash: `t${i}`,
    }))
  );
  const many = await request(app).get('/api/posts').expect(200);
  assert.equal(many.body.posts.length, 60);
});

test('숨김 처리한 글은 게시판에서 사라지고, 다시 보이게 할 수 있다', async () => {
  await submit({ content: '숨길 글' }).expect(201);
  await submit({ content: '남을 글' }).expect(201);
  const target = await Participant.findOne({ content: '숨길 글' }).lean();
  await admin('post', `/participants/${target._id}/hidden`).send({ hidden: true }).expect(200);
  let r = await request(app).get('/api/posts').expect(200);
  assert.deepEqual(r.body.posts.map((p) => p.content), ['남을 글']);
  await admin('post', `/participants/${target._id}/hidden`).send({ hidden: false }).expect(200);
  r = await request(app).get('/api/posts').expect(200);
  assert.equal(r.body.posts.length, 2);
});

test('게시판 QR 코드: 접속 주소로 SVG 를 만든다', async () => {
  const r = await request(app).get('/qr.svg').set('Host', 'festa.example.com').expect(200);
  assert.match(r.headers['content-type'], /image\/svg\+xml/);
  const svg = r.text || Buffer.from(r.body).toString('utf8');
  assert.match(svg, /^<svg/);
});

// ── 기타 보안·운영 ───────────────────────────────────────
test('XSS: 스크립트가 들어간 글도 문자열로만 저장·반환된다', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  await submit({ content: evil, affiliation: '<b>x</b>' }).expect(201);
  const r = await request(app).get('/api/posts').expect(200);
  assert.equal(r.body.posts[0].content, evil);
  assert.match(r.headers['content-security-policy'], /script-src 'self'/);
});

test('글 길이 제한(100자)과 욕설 마스킹', async () => {
  await submit({ content: '가'.repeat(101) }).expect(400);
  await submit({ content: '가'.repeat(100) }).expect(201);
  await submit({ content: '정말 씨 발 짜증나', name: '병신' }).expect(201);
  const p = await Participant.findOne({ content: /짜증/ }).lean();
  assert.ok(!p.content.includes('씨 발'));
  assert.equal(p.name, '**');
});

test('접수 닫기: 관리자가 닫으면 새 글을 받지 않는다', async () => {
  await admin('put', '/settings').send({ acceptingOpen: false }).expect(200);
  const s = await request(app).get('/api/status').expect(200);
  assert.equal(s.body.acceptingOpen, false);
  const r = await submit().expect(403);
  assert.equal(r.body.closed, true);
  await admin('put', '/settings').send({ acceptingOpen: true }).expect(200);
  await submit().expect(201);
});

test('rate limit: 같은 기기에서 분당 5회 초과 제출은 429', async () => {
  const limitedApp = createApp({ ...config, submitRateLimitPerMinute: 5 });
  const codes = [];
  for (let i = 0; i < 7; i++) {
    const r = await request(limitedApp)
      .post('/api/participants')
      .set('X-Device-Id', 'same-device')
      .send({ affiliation: 'a', position: 'b', name: `c${i}`, category: 'r_cheer', content: 'y' });
    codes.push(r.status);
  }
  assert.deepEqual(codes, [201, 201, 201, 201, 201, 429, 429]);
});

test('rate limit: 행사장 와이파이처럼 같은 IP에서 100명이 몰려도 거절하지 않는다', async () => {
  const sharedApp = createApp({ ...config, submitRateLimitPerMinute: 5, submitRateLimitPerIpPerMinute: 300 });
  const codes = await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      request(sharedApp)
        .post('/api/participants')
        .set('X-Device-Id', `wifi-${i}`)
        .send({ affiliation: '와이파이초', position: '교사', name: `w${i}`, category: 'r_cheer', content: 'y' })
        .then((r) => r.status)
    )
  );
  assert.equal(codes.filter((c) => c === 201).length, 100);
});

test('관리자 CSV: 이름은 가운데 가림, 지급 시각 포함, 엑셀 수식 방지', async () => {
  await setStock(2);
  const a = await submit({ name: '홍길동', category: 'q_2030', content: '=HYPERLINK("x")' }).expect(201);
  await submit({ name: '이몽룡', category: 'etc', content: '기타 의견, "따옴표"' }).expect(201);
  await confirmGift(a.body.token).expect(200);
  const r = await admin('get', '/export.csv').expect(200);
  assert.match(r.headers['content-type'], /text\/csv/);
  assert.ok(r.text.startsWith('﻿'));
  assert.ok(r.text.includes('"기념품 지급"'));
  assert.ok(!r.text.includes('홍길동') && !r.text.includes('이몽룡'));
  assert.ok(r.text.includes('"홍○동"') && r.text.includes('"궁금한 점 질문하기"') && r.text.includes('"기타"'));
  assert.ok(r.text.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(r.text.includes('"기타 의견, ""따옴표"""'));
  const lines = r.text.split('\r\n');
  assert.match(lines[1].split('","')[7], /^\d{4}\. /, '홍길동 행에 지급 시각');
});

test('전체 데이터 삭제: 확인 문구가 있어야 하고, 참여자를 지우며 기념품 개수는 그대로', async () => {
  await setStock(7);
  await mongoose.connection.db.collection('coupons').insertOne({ old: true }); // 이전 버전 데이터
  const r1 = await submit().expect(201);
  await admin('post', '/wipe').send({}).expect(400);
  const r = await admin('post', '/wipe').send({ confirm: '전체삭제' }).expect(200);
  assert.equal(r.body.deleted.participants, 1);
  assert.equal(await Participant.countDocuments(), 0);
  assert.equal(await mongoose.connection.db.collection('coupons').countDocuments(), 0);
  assert.equal(await stockNow(), 7);
  // 삭제 후에는 휴대폰 열쇠로도 글을 찾을 수 없음 → 참여 화면이 처음 상태로
  await request(app).get('/api/my-post').set('X-Post-Token', r1.body.token).expect(404);
});
