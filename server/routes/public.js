// 공개 API — 참여 제출, 게시판 글 목록, 접수 상태.
// ⚠️ 이 파일의 어떤 응답에도 전화번호(원문·해시·암호문)와 이름 전체를 넣지 않습니다.
const express = require('express');
const rateLimit = require('express-rate-limit');

const Participant = require('../models/Participant');
const Coupon = require('../models/Coupon');
const { getSettings } = require('../db');
const { CATEGORY_GROUPS, categoryInfo } = require('../categories');
const { normalizePhone, hashPhone, encryptPhone } = require('../utils/phone');
const { sanitizeText, checkProfanity } = require('../utils/filter');
const { publicAuthor } = require('../utils/name');

const MESSAGES = {
  success: '등록되었습니다. 운영진이 확인 후 쿠폰 문자를 보내드려요',
  successSoldOut: '등록되었습니다. 다만 쿠폰이 모두 소진되었습니다.',
  duplicate: '이미 참여하셨습니다',
  soldOutClosed: '쿠폰이 모두 소진되어 참여 접수를 마감했습니다.',
  closed: '지금은 참여 접수를 받지 않습니다.',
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

/** 남은 쿠폰 수 - 아직 쿠폰을 받지 못한 (숨김 아닌) 대기자 수 */
async function computeSoldOut() {
  const [available, waiting] = await Promise.all([
    Coupon.countDocuments({ status: 'available' }),
    Participant.countDocuments({ couponId: null, hidden: false }),
  ]);
  return { soldOut: available - waiting <= 0, available, waiting };
}

function createPublicRouter(config) {
  const router = express.Router();

  // 같은 IP+기기: 분당 5회 / 같은 IP 전체: 분당 60회 (학교 와이파이처럼 여럿이 IP를 공유하는 경우 대비)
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
    limit: config.submitRateLimitPerMinute * 12,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: tooMany,
  });

  router.get('/status', async (req, res, next) => {
    try {
      const settings = await getSettings();
      const { soldOut } = await computeSoldOut();
      const closedBySoldOut = soldOut && settings.soldOutMode === 'close';
      res.set('Cache-Control', 'no-store');
      res.json({
        acceptingOpen: settings.acceptingOpen && !closedBySoldOut,
        soldOut,
        closedMessage: !settings.acceptingOpen ? MESSAGES.closed : closedBySoldOut ? MESSAGES.soldOutClosed : null,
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
      if (body.consent !== true && String(body.consent) !== 'true') {
        return res.status(400).json({ error: '개인정보 수집·이용에 동의해 주세요.' });
      }

      const phone = normalizePhone(body.phone);
      if (!phone) return res.status(400).json({ error: '전화번호를 010으로 시작하는 11자리로 입력해 주세요.' });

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

      const phoneHash = hashPhone(phone, config.phoneHashSalt);

      // 빠른 중복 확인 (최종 보장은 아래 unique 인덱스)
      if (await Participant.exists({ phoneHash })) {
        return res.status(409).json({ error: MESSAGES.duplicate, duplicate: true });
      }

      const { soldOut } = await computeSoldOut();
      if (soldOut && settings.soldOutMode === 'close') {
        return res.status(403).json({ error: MESSAGES.soldOutClosed, soldOut: true, closed: true });
      }

      try {
        await Participant.create({
          ...fields,
          category: category.key,
          content,
          phoneHash,
          phoneEncrypted: encryptPhone(phone, config.phoneHashSalt),
        });
      } catch (err) {
        if (err && err.code === 11000) {
          // 동시에 들어온 같은 번호 요청 — 하나만 저장되고 나머지는 여기로 옵니다.
          return res.status(409).json({ error: MESSAGES.duplicate, duplicate: true });
        }
        throw err;
      }

      return res.status(201).json({
        ok: true,
        soldOut,
        message: soldOut ? MESSAGES.successSoldOut : MESSAGES.success,
      });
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
        // 전화번호 필드는 아예 조회하지 않음
        .select({ affiliation: 1, position: 1, name: 1, nickname: 1, category: 1, content: 1, createdAt: 1 })
        .lean();
      res.set('Cache-Control', 'no-store');
      res.json({ posts: posts.map(toPublicPost) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createPublicRouter, computeSoldOut, MESSAGES, FIELD_LIMITS };
