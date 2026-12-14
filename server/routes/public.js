// 공개 API — 참여 제출, 게시판 글 목록, 사진, 접수 상태.
// ⚠️ 이 파일의 어떤 응답에도 전화번호(원문·해시·암호문)를 넣지 않습니다.
const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');

const Participant = require('../models/Participant');
const Coupon = require('../models/Coupon');
const Image = require('../models/Image');
const { getSettings } = require('../db');
const { normalizePhone, hashPhone, encryptPhone } = require('../utils/phone');
const { sanitizeText, checkProfanity } = require('../utils/filter');

const MESSAGES = {
  success: '등록되었습니다. 운영진이 확인 후 쿠폰 문자를 보내드려요',
  successSoldOut: '등록되었습니다. 다만 쿠폰이 모두 소진되었습니다.',
  duplicate: '이미 참여하셨습니다',
  soldOutClosed: '쿠폰이 모두 소진되어 참여 접수를 마감했습니다.',
  closed: '지금은 참여 접수를 받지 않습니다.',
};

// 게시판에 내보내는 필드 화이트리스트
function toPublicPost(p) {
  return {
    id: String(p._id),
    nickname: p.nickname,
    content: p.content,
    imageUrl: p.imageId ? `/api/images/${p.imageId}` : null,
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

/** 파일 앞부분(매직 바이트)으로 실제 이미지인지 확인 */
function detectImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.slice(0, 6).toString('ascii') === 'GIF87a' || buf.slice(0, 6).toString('ascii') === 'GIF89a') return 'image/gif';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

function createPublicRouter(config) {
  const router = express.Router();

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxImageBytes, files: 1, fields: 10, fieldSize: 10 * 1024 },
    fileFilter(req, file, cb) {
      if (!/^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)) {
        const err = new Error('사진은 JPG, PNG, WEBP, GIF 형식만 올릴 수 있어요.');
        err.status = 400;
        return cb(err);
      }
      return cb(null, true);
    },
  });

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
        imagesEnabled: settings.imagesEnabled,
        maxContentLength: config.maxContentLength,
        maxImageBytes: config.maxImageBytes,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/participants',
    perIpLimiter,
    perDeviceLimiter,
    (req, res, next) => {
      upload.single('image')(req, res, (err) => {
        if (!err) return next();
        if (err instanceof multer.MulterError) {
          const msg = err.code === 'LIMIT_FILE_SIZE' ? '사진은 2MB 이하만 올릴 수 있어요.' : '업로드 형식이 올바르지 않습니다.';
          return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: msg });
        }
        return res.status(err.status || 400).json({ error: err.message });
      });
    },
    async (req, res, next) => {
      try {
        const settings = await getSettings();
        if (!settings.acceptingOpen) return res.status(403).json({ error: MESSAGES.closed, closed: true });

        const body = req.body || {};
        if (String(body.consent) !== 'true') {
          return res.status(400).json({ error: '개인정보 수집·이용에 동의해 주세요.' });
        }

        const phone = normalizePhone(body.phone);
        if (!phone) return res.status(400).json({ error: '전화번호를 010으로 시작하는 11자리로 입력해 주세요.' });

        let nickname = sanitizeText(body.nickname, 20).replace(/\n/g, ' ');
        let content = sanitizeText(body.content, 10_000);
        if (!nickname) return res.status(400).json({ error: '닉네임을 입력해 주세요.' });
        if (!content) return res.status(400).json({ error: '글 내용을 입력해 주세요.' });
        if (Array.from(content).length > config.maxContentLength) {
          return res.status(400).json({ error: `글은 ${config.maxContentLength}자 이내로 써 주세요.` });
        }

        const nickCheck = checkProfanity(nickname);
        const contentCheck = checkProfanity(content);
        if (!nickCheck.ok || !contentCheck.ok) {
          return res.status(400).json({ error: nickCheck.reason || contentCheck.reason });
        }
        nickname = nickCheck.text;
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

        let imageDoc = null;
        if (req.file && settings.imagesEnabled) {
          const type = detectImageType(req.file.buffer);
          if (!type) return res.status(400).json({ error: '이미지 파일만 올릴 수 있어요.' });
          imageDoc = await Image.create({ data: req.file.buffer, contentType: type, size: req.file.size });
        }

        try {
          await Participant.create({
            nickname,
            content,
            imageId: imageDoc ? imageDoc._id : null,
            phoneHash,
            phoneEncrypted: encryptPhone(phone, config.phoneHashSalt),
          });
        } catch (err) {
          if (imageDoc) await Image.deleteOne({ _id: imageDoc._id });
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
    }
  );

  // 게시판: 숨김 아닌 글을 최신순으로 최대 60개
  router.get('/posts', async (req, res, next) => {
    try {
      const posts = await Participant.find({ hidden: false })
        .sort({ createdAt: -1, _id: -1 })
        .limit(config.boardLimit)
        .select({ nickname: 1, content: 1, imageId: 1, createdAt: 1 }) // 전화번호 필드는 아예 조회하지 않음
        .lean();
      res.set('Cache-Control', 'no-store');
      res.json({ posts: posts.map(toPublicPost) });
    } catch (err) {
      next(err);
    }
  });

  // 공개 사진: 숨김 처리되지 않은 글의 사진만 제공
  router.get('/images/:id', async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!mongoose.isValidObjectId(id)) return res.status(404).end();
      const visible = await Participant.exists({ imageId: id, hidden: false });
      if (!visible) return res.status(404).end();
      const img = await Image.findById(id).lean();
      if (!img) return res.status(404).end();
      res.set('Content-Type', img.contentType);
      res.set('Cache-Control', 'public, max-age=60');
      res.set('X-Content-Type-Options', 'nosniff');
      return res.send(img.data.buffer ? Buffer.from(img.data.buffer) : img.data);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createPublicRouter, computeSoldOut, detectImageType, MESSAGES };
