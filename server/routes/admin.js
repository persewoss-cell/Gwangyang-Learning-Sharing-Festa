// 관리자 API — 로그인 외 모든 경로는 requireAdmin 으로 보호됩니다.
const express = require('express');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');

const Participant = require('../models/Participant');
const Setting = require('../models/Setting');
const { getSettings } = require('../db');
const { giveGift, cancelGift } = require('../gift');
const { fullAuthor, maskName } = require('../utils/name');
const { categoryInfo, CATEGORY_BY_KEY } = require('../categories');

const WIPE_CONFIRM_TEXT = '전체삭제';
const MAX_STOCK = 100000;

function createAdminRouter(config, auth) {
  const router = express.Router();

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: '로그인 시도가 너무 많습니다. 15분 후 다시 시도해 주세요.' },
  });

  router.post('/login', loginLimiter, (req, res) => {
    const password = req.body && req.body.password;
    if (!auth.checkPassword(password)) {
      return res.status(401).json({ error: '비밀번호가 올바르지 않습니다.' });
    }
    return res.json(auth.issueToken());
  });

  // ↓ 이 아래는 모두 인증 필요
  router.use(auth.requireAdmin);
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.param('id', (req, res, next, id) => {
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ error: '잘못된 ID 입니다.' });
    return next();
  });

  // 관리자 화면에 보내는 참여자 정보 (이름 전체)
  function adminView(p) {
    return {
      id: String(p._id),
      createdAt: p.createdAt,
      affiliation: p.affiliation || '',
      position: p.position || '',
      name: p.name || p.nickname || '',
      author: fullAuthor(p),
      category: categoryInfo(p.category),
      content: p.content,
      hidden: Boolean(p.hidden),
      giftedAt: p.giftedAt || null,
      giftedBy: p.giftedBy || null,
    };
  }

  router.get('/me', (req, res) => res.json({ ok: true }));

  router.get('/summary', async (req, res, next) => {
    try {
      const [participants, gifted, hidden, settings] = await Promise.all([
        Participant.countDocuments({}),
        Participant.countDocuments({ giftedAt: { $ne: null } }),
        Participant.countDocuments({ hidden: true }),
        getSettings(),
      ]);
      res.json({ participants, gifted, notGifted: participants - gifted, hidden, giftStock: settings.giftStock });
    } catch (err) {
      next(err);
    }
  });

  // ── 참여 목록 ───────────────────────────────────────────
  router.get('/participants', async (req, res, next) => {
    try {
      const list = await Participant.find({}).sort({ createdAt: -1 }).lean();
      res.json({ participants: list.map(adminView) });
    } catch (err) {
      next(err);
    }
  });

  // 숨기기/보이기
  router.post('/participants/:id/hidden', async (req, res, next) => {
    try {
      const hidden = Boolean(req.body && req.body.hidden);
      const p = await Participant.findByIdAndUpdate(req.params.id, { $set: { hidden } }, { new: true }).lean();
      if (!p) return res.status(404).json({ error: '참여자를 찾을 수 없습니다.' });
      return res.json({ participant: adminView(p) });
    } catch (err) {
      return next(err);
    }
  });

  // [지급 처리] — 참가자 화면을 못 쓰는 경우 관리자 화면에서 직접 지급
  router.post('/participants/:id/gift', async (req, res, next) => {
    try {
      const r = await giveGift(req.params.id, 'admin');
      if (r.status === 'given') return res.json({ participant: adminView(r.participant), giftStock: r.remaining });
      if (r.status === 'already') return res.status(409).json({ error: '이미 기념품을 받은 참여자입니다.' });
      if (r.status === 'no_stock') {
        return res.status(409).json({ error: '남은 기념품이 없습니다. [기념품] 탭에서 개수를 확인해 주세요.', noStock: true });
      }
      return res.status(404).json({ error: '참여자를 찾을 수 없습니다.' });
    } catch (err) {
      return next(err);
    }
  });

  // [지급 취소] — 잘못 눌렀을 때. 남은 개수가 1 늘어납니다.
  router.post('/participants/:id/ungift', async (req, res, next) => {
    try {
      const r = await cancelGift(req.params.id);
      if (r.status === 'cancelled') return res.json({ participant: adminView(r.participant), giftStock: r.remaining });
      return res.status(400).json({ error: '기념품을 받지 않은 참여자입니다.' });
    } catch (err) {
      return next(err);
    }
  });

  // ── 기념품 개수 ─────────────────────────────────────────
  router.get('/gift', async (req, res, next) => {
    try {
      const [settings, gifted] = await Promise.all([getSettings(), Participant.countDocuments({ giftedAt: { $ne: null } })]);
      res.json({ giftStock: settings.giftStock, gifted });
    } catch (err) {
      next(err);
    }
  });

  // 남은 개수를 직접 정하거나(stock) 더하고 빼기(delta)
  router.put('/gift', async (req, res, next) => {
    try {
      const b = req.body || {};
      await getSettings();
      let settings;
      if (b.stock !== undefined) {
        const stock = Number(b.stock);
        if (!Number.isInteger(stock) || stock < 0 || stock > MAX_STOCK) {
          return res.status(400).json({ error: `남은 개수는 0~${MAX_STOCK} 사이의 정수로 입력해 주세요.` });
        }
        settings = await Setting.findByIdAndUpdate('main', { $set: { giftStock: stock } }, { new: true }).lean();
      } else if (b.delta !== undefined) {
        const delta = Number(b.delta);
        if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > MAX_STOCK) {
          return res.status(400).json({ error: '더하거나 뺄 개수가 올바르지 않습니다.' });
        }
        // 빼는 경우에도 0 아래로 내려가지 않게 조건부로 갱신
        const cond = delta < 0 ? { _id: 'main', giftStock: { $gte: -delta } } : { _id: 'main' };
        settings = await Setting.findOneAndUpdate(cond, { $inc: { giftStock: delta } }, { new: true }).lean();
        if (!settings) return res.status(400).json({ error: '남은 개수보다 많이 뺄 수 없습니다.' });
      } else {
        return res.status(400).json({ error: '바꿀 개수를 입력해 주세요.' });
      }
      return res.json({ giftStock: settings.giftStock });
    } catch (err) {
      return next(err);
    }
  });

  // ── 질문·소감 CSV 내려받기 (이름은 가운데 가림) ─────────────
  router.get('/export.csv', async (req, res, next) => {
    try {
      const list = await Participant.find({}).sort({ createdAt: 1 }).lean();
      const cell = (v) => {
        let s = String(v == null ? '' : v);
        if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // 엑셀 수식 실행 방지
        return `"${s.replace(/"/g, '""')}"`;
      };
      const time = (d) => new Date(d).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
      const rows = [['작성 시각', '구분', '유형', '소속', '직위', '이름', '내용', '기념품 지급', '게시판 숨김']];
      for (const p of list) {
        const c = CATEGORY_BY_KEY.get(p.category);
        rows.push([
          time(p.createdAt),
          c ? c.group : '',
          c ? c.label : '',
          p.affiliation || '',
          p.position || '',
          maskName(p.name || p.nickname || ''),
          p.content,
          p.giftedAt ? time(p.giftedAt) : '',
          p.hidden ? '숨김' : '',
        ]);
      }
      const csv = '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n'); // BOM: 엑셀 한글 깨짐 방지
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="festa-posts.csv"');
      return res.send(csv);
    } catch (err) {
      return next(err);
    }
  });

  // ── 설정 ──────────────────────────────────────────────
  router.get('/settings', async (req, res, next) => {
    try {
      res.json({ settings: await getSettings() });
    } catch (err) {
      next(err);
    }
  });

  router.put('/settings', async (req, res, next) => {
    try {
      const b = req.body || {};
      const $set = {};
      if (typeof b.acceptingOpen === 'boolean') $set.acceptingOpen = b.acceptingOpen;
      await getSettings();
      const settings = await Setting.findByIdAndUpdate('main', { $set }, { new: true }).lean();
      return res.json({ settings });
    } catch (err) {
      return next(err);
    }
  });

  // ── 전체 데이터 삭제 (개인정보 파기) ─────────────────────
  router.post('/wipe', async (req, res, next) => {
    try {
      const b = req.body || {};
      if (b.confirm !== WIPE_CONFIRM_TEXT) {
        return res.status(400).json({ error: `확인 문구 "${WIPE_CONFIRM_TEXT}" 를 정확히 입력해 주세요.` });
      }
      const participants = await Participant.deleteMany({});
      // 이전 버전(쿠폰·사진)에서 남은 데이터도 함께 파기
      const db = mongoose.connection.db;
      await Promise.all([db.collection('coupons').deleteMany({}), db.collection('images').deleteMany({})]);
      return res.json({ deleted: { participants: participants.deletedCount } });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createAdminRouter, WIPE_CONFIRM_TEXT };
