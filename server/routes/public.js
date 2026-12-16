// 공개 API — 참여 제출, 내 포스트잇(운영진 확인), 게시판 글 목록, 접수 상태.
// ⚠️ 게시판 응답에는 이름 전체를 넣지 않습니다(가운데 가림). 이름 전체는 작성자 본인 화면과 관리자 화면에만.
const express = require('express');
const rateLimit = require('express-rate-limit');

const Participant = require('../models/Participant');
const { getSettings } = require('../db');
const { giveGift } = require('../gift');
const { CATEGORY_GROUPS, categoryInfo } = require('../categories');
const { sanitizeText, checkProfanity } = require('../utils/filter');
const { publicAuthor, fullAuthor } = require('../utils/name');
const { hashIdentity, newToken, hashToken } = require('../utils/identity');

const MESSAGES = {
  success: '등록되었습니다! 운영진에게 보여주시고 기념품을 수령하세요.',
  successSoldOut: '등록되었습니다! 참여해 주셔서 감사합니다.', // 소진 뒤에는 기념품 언급 없음
  duplicate: '이미 참여하셨습니다',
  closed: '지금은 참여 접수를 받지 않습니다.',
  giftGiven: '기념품 수령 완료! 참여해 주셔서 감사합니다.',
  giftAlready: '이미 기념품을 받으셨습니다.',
  noStock: '기념품이 모두 소진되었습니다.',
};

const FIELD_LIMITS = { affiliation: 30, position: 20, name: 20 };

// 게시판에 내보내는 필드 화이트리스트 (이름은 가운데를 가림)
function toPublicPost(p) {
  return {
    id: String(p._id),
    author: publicAuthor(p),
    category: categoryInfo(p.category),
    content: p.content,
    createdAt: p.createdAt,
  };
}

// 작성자 본인 휴대폰에 보여 주는 내 포스트잇 (운영진이 누구인지 확인할 수 있게 이름 전체)
function toOwnPost(p, settings) {
  return {
    id: String(p._id),
    author: fullAuthor(p),
    category: categoryInfo(p.category),
    content: p.content,
    createdAt: p.createdAt,
    giftedAt: p.giftedAt || null,
    giftAvailable: settings.giftStock > 0,
  };
}

function createPublicRouter(config) {
  const router = express.Router();

  // 같은 IP+기기: 분당 5회 / 같은 IP 전체: 분당 300회 (행사장 와이파이처럼 여럿이 IP를 공유하는 경우 대비)
  const tooMany = { error: '잠시 후 다시 시도해 주세요. (너무 많은 요청)' };
  const perDeviceLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: config.submitRateLimitPerMinute,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `${req.ip}|${String(req.get('x-device-id') || '').slice(0, 64)}`,
    message: tooMany,
  });
  const perIpLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: config.submitRateLimitPerIpPerMinute || 300,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: tooMany,
  });

  // 참가자 휴대폰의 열쇠(토큰)로 본인 글 찾기
  async function findOwnPost(req) {
    const token = String(req.get('x-post-token') || '');
    if (token.length < 20 || token.length > 100) return null;
    return Participant.findOne({ tokenHash: hashToken(token) }).lean();
  }

  router.get('/status', async (req, res, next) => {
    try {
      const settings = await getSettings();
      res.set('Cache-Control', 'no-store');
      res.json({
        acceptingOpen: settings.acceptingOpen,
        closedMessage: settings.acceptingOpen ? null : MESSAGES.closed,
        giftAvailable: settings.giftStock > 0,
        maxContentLength: config.maxContentLength,
        fieldLimits: FIELD_LIMITS,
        categoryGroups: CATEGORY_GROUPS,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/participants', perIpLimiter, perDeviceLimiter, async (req, res, next) => {
    try {
      const settings = await getSettings();
      if (!settings.acceptingOpen) return res.status(403).json({ error: MESSAGES.closed, closed: true });

      const body = req.body || {};
      const fields = {};
      const fieldNames = { affiliation: '소속', position: '직위', name: '이름' };
      for (const [key, label] of Object.entries(fieldNames)) {
        const value = sanitizeText(body[key], FIELD_LIMITS[key]).replace(/\n/g, ' ');
        if (!value) return res.status(400).json({ error: `${label}을(를) 입력해 주세요.` });
        fields[key] = value;
      }

      const category = categoryInfo(body.category);
      if (!category) return res.status(400).json({ error: '글 유형을 선택해 주세요.' });

      let content = sanitizeText(body.content, 10_000);
      if (!content) return res.status(400).json({ error: '글 내용을 입력해 주세요.' });
      if (Array.from(content).length > config.maxContentLength) {
        return res.status(400).json({ error: `글은 ${config.maxContentLength}자 이내로 써 주세요.` });
      }

      // 욕설 필터 (모드에 따라 *** 로 가리거나 거절)
      for (const key of Object.keys(fieldNames)) {
        const r = checkProfanity(fields[key]);
        if (!r.ok) return res.status(400).json({ error: r.reason });
        fields[key] = r.text;
      }
      const contentCheck = checkProfanity(content);
      if (!contentCheck.ok) return res.status(400).json({ error: contentCheck.reason });
      content = contentCheck.text;

      // 같은 소속+이름은 한 번만 (최종 보장은 unique 인덱스)
      const identityHash = hashIdentity(fields.affiliation, fields.name, config.secret);
      if (await Participant.exists({ identityHash })) {
        return res.status(409).json({ error: MESSAGES.duplicate, duplicate: true });
      }

      const token = newToken();
      let created;
      try {
        created = await Participant.create({
          ...fields,
          category: category.key,
          content,
          identityHash,
          tokenHash: hashToken(token),
        });
      } catch (err) {
        if (err && err.code === 11000) {
          // 동시에 들어온 같은 사람 요청 — 하나만 저장되고 나머지는 여기로 옵니다.
          return res.status(409).json({ error: MESSAGES.duplicate, duplicate: true });
        }
        throw err;
      }

      const giftAvailable = settings.giftStock > 0;
      return res.status(201).json({
        ok: true,
        token, // 참가자 휴대폰에만 저장 (서버에는 해시만 보관)
        post: toOwnPost(created.toObject(), settings),
        message: giftAvailable ? MESSAGES.success : MESSAGES.successSoldOut,
      });
    } catch (err) {
      return next(err);
    }
  });

  // 내 포스트잇 다시 보기 (창을 닫았다 열어도 같은 화면)
  router.get('/my-post', async (req, res, next) => {
    try {
      const p = await findOwnPost(req);
      res.set('Cache-Control', 'no-store');
      if (!p) return res.status(404).json({ error: '등록된 글을 찾을 수 없습니다.' });
      return res.json({ post: toOwnPost(p, await getSettings()) });
    } catch (err) {
      return next(err);
    }
  });

  // [운영진 확인] — 기념품 지급 처리
  router.post('/my-post/confirm', async (req, res, next) => {
    try {
      const p = await findOwnPost(req);
      if (!p) return res.status(404).json({ error: '등록된 글을 찾을 수 없습니다.' });
      const result = await giveGift(p._id, 'participant');
      const settings = await getSettings();
      if (result.status === 'given') {
        return res.json({ ok: true, message: MESSAGES.giftGiven, post: toOwnPost(result.participant, settings) });
      }
      if (result.status === 'already') {
        return res.status(409).json({ error: MESSAGES.giftAlready, post: toOwnPost(result.participant, settings) });
      }
      if (result.status === 'no_stock') {
        return res.status(409).json({ error: MESSAGES.noStock, noStock: true, post: toOwnPost(p, settings) });
      }
      return res.status(404).json({ error: '등록된 글을 찾을 수 없습니다.' });
    } catch (err) {
      return next(err);
    }
  });

  // 게시판: 숨김 아닌 글을 최신순으로 최대 60개
  router.get('/posts', async (req, res, next) => {
    try {
      const posts = await Participant.find({ hidden: false })
        .sort({ createdAt: -1, _id: -1 })
        .limit(config.boardLimit)
        .select({ affiliation: 1, position: 1, name: 1, nickname: 1, category: 1, content: 1, createdAt: 1 })
        .lean();
      res.set('Cache-Control', 'no-store');
      const settings = await getSettings();
      // giftAvailable: 소진되면 게시판의 '기념품을 드려요' 문구를 숨김
      res.json({ posts: posts.map(toPublicPost), giftAvailable: settings.giftStock > 0 });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createPublicRouter, MESSAGES, FIELD_LIMITS };
