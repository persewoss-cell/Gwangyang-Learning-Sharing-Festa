// 관리자 API — 로그인 외 모든 경로는 requireAdmin 으로 보호됩니다.
const express = require('express');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');

const Participant = require('../models/Participant');
const Coupon = require('../models/Coupon');
const Setting = require('../models/Setting');
const { getSettings } = require('../db');
const { decryptPhone, maskPhone, formatPhone } = require('../utils/phone');
const { fillTemplate, buildSmsUrl } = require('../utils/sms');
const { fullAuthor, maskName } = require('../utils/name');
const { categoryInfo, CATEGORY_BY_KEY } = require('../categories');

const WIPE_CONFIRM_TEXT = '전체삭제';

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

  // :id 검증
  router.param('id', (req, res, next, id) => {
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ error: '잘못된 ID 입니다.' });
    return next();
  });

  const phoneOf = (p) => decryptPhone(p.phoneEncrypted, config.phoneHashSalt);

  // 관리자 화면에 보내는 참여자 정보 (전화번호는 마스킹, 이름은 전체)
  function adminFields(p, coupon) {
    return {
      id: String(p._id),
      createdAt: p.createdAt,
      affiliation: p.affiliation || '',
      position: p.position || '',
      name: p.name || p.nickname || '',
      author: fullAuthor(p),
      category: categoryInfo(p.category),
      content: p.content,
      phoneMasked: maskPhone(phoneOf(p)),
      hidden: p.hidden,
      smsStatus: p.smsStatus,
      smsUpdatedAt: p.smsUpdatedAt,
      coupon: coupon ? { id: String(coupon._id), code: coupon.code } : null,
    };
  }

  async function toAdminView(p) {
    const coupon = p.couponId ? await Coupon.findById(p.couponId).lean() : null;
    return adminFields(p, coupon);
  }

  router.get('/me', (req, res) => res.json({ ok: true }));

  router.get('/summary', async (req, res, next) => {
    try {
      const [participants, hidden, available, assigned, voided, pending, sent, failed] = await Promise.all([
        Participant.countDocuments({}),
        Participant.countDocuments({ hidden: true }),
        Coupon.countDocuments({ status: 'available' }),
        Coupon.countDocuments({ status: 'assigned' }),
        Coupon.countDocuments({ status: 'void' }),
        Participant.countDocuments({ smsStatus: 'pending' }),
        Participant.countDocuments({ smsStatus: 'sent' }),
        Participant.countDocuments({ smsStatus: 'failed' }),
      ]);
      res.json({
        participants,
        hidden,
        coupons: { available, assigned, void: voided, total: available + assigned + voided },
        sms: { pending, sent, failed },
      });
    } catch (err) {
      next(err);
    }
  });

  // ── 참여 목록 ───────────────────────────────────────────
  router.get('/participants', async (req, res, next) => {
    try {
      const list = await Participant.find({}).sort({ createdAt: -1 }).lean();
      const coupons = await Coupon.find({ _id: { $in: list.map((p) => p.couponId).filter(Boolean) } }).lean();
      const codeById = new Map(coupons.map((c) => [String(c._id), c]));
      res.json({
        participants: list.map((p) => {
          const c = p.couponId ? codeById.get(String(p.couponId)) : null;
          return adminFields(p, c);
        }),
      });
    } catch (err) {
      next(err);
    }
  });

  // 마스킹 해제
  router.get('/participants/:id/phone', async (req, res, next) => {
    try {
      const p = await Participant.findById(req.params.id).lean();
      if (!p) return res.status(404).json({ error: '참여자를 찾을 수 없습니다.' });
      return res.json({ phone: formatPhone(phoneOf(p)) });
    } catch (err) {
      return next(err);
    }
  });

  // 숨기기/보이기
  router.post('/participants/:id/hidden', async (req, res, next) => {
    try {
      const hidden = Boolean(req.body && req.body.hidden);
      const p = await Participant.findByIdAndUpdate(req.params.id, { $set: { hidden } }, { new: true }).lean();
      if (!p) return res.status(404).json({ error: '참여자를 찾을 수 없습니다.' });
      return res.json({ participant: await toAdminView(p) });
    } catch (err) {
      return next(err);
    }
  });

  // ── 쿠폰 배정 & 문자 ───────────────────────────────────
  const LOCK_STALE_MS = 15 * 1000;

  /**
   * 재고에서 쿠폰 1개를 원자적으로 가져와 참여자에게 붙입니다.
   * 0) 참여자 잠금: findOneAndUpdate({_id, couponId: expected, 잠금 없음}) — 같은 참여자에 대한
   *    동시 클릭 중 하나만 진행 (나머지는 'conflict' → 끝날 때까지 기다렸다가 같은 쿠폰 사용)
   * 1) Coupon.findOneAndUpdate({status:'available'}) — 같은 쿠폰이 두 사람에게 갈 수 없음
   * 2) 잠금을 확인하며 참여자에 쿠폰 연결 (실패하면 1의 쿠폰을 재고로 되돌림)
   * @param expectedCouponId 현재 참여자의 couponId (신규 배정이면 null, 재배정이면 기존 쿠폰 ID)
   * @returns {Promise<'assigned'|'no_stock'|'conflict'>}
   */
  async function claimCoupon(participantId, expectedCouponId) {
    const lockAt = new Date();
    const locked = await Participant.findOneAndUpdate(
      {
        _id: participantId,
        couponId: expectedCouponId,
        $or: [{ assignLock: null }, { assignLock: { $lt: new Date(Date.now() - LOCK_STALE_MS) } }],
      },
      { $set: { assignLock: lockAt } },
      { new: true }
    ).lean();
    if (!locked) return 'conflict';

    try {
      const coupon = await Coupon.findOneAndUpdate(
        { status: 'available' },
        { $set: { status: 'assigned', assignedTo: participantId, assignedAt: lockAt } },
        { sort: { createdAt: 1, _id: 1 }, new: true }
      ).lean();
      if (!coupon) return 'no_stock';

      const updated = await Participant.findOneAndUpdate(
        { _id: participantId, couponId: expectedCouponId, assignLock: lockAt },
        { $set: { couponId: coupon._id, smsStatus: 'pending', smsUpdatedAt: new Date() } },
        { new: true }
      ).lean();
      if (!updated) {
        await Coupon.updateOne(
          { _id: coupon._id, assignedTo: participantId },
          { $set: { status: 'available', assignedTo: null, assignedAt: null } }
        );
        return 'conflict';
      }
      return 'assigned';
    } finally {
      await Participant.updateOne({ _id: participantId, assignLock: lockAt }, { $set: { assignLock: null } });
    }
  }

  /** 다른 요청이 같은 참여자에게 배정 중이면 끝날 때까지(최대 약 5초) 기다린 뒤 참여자를 돌려줍니다. */
  async function waitForAssignment(participantId) {
    for (let i = 0; i < 50; i++) {
      const p = await Participant.findById(participantId).lean();
      if (!p || !p.assignLock) return p;
      await new Promise((r) => setTimeout(r, 100));
    }
    return Participant.findById(participantId).lean();
  }

  async function smsPayload(req, participantId) {
    const p = await Participant.findById(participantId).lean();
    const coupon = await Coupon.findById(p.couponId).lean();
    const settings = await getSettings();
    const phone = phoneOf(p);
    const body = fillTemplate(settings.smsTemplate, coupon.code);
    return {
      participant: await toAdminView(p),
      sms: { phone: formatPhone(phone), body, url: buildSmsUrl(phone, body, req.get('user-agent')) },
    };
  }

  // [문자 보내기] — 쿠폰이 없으면 배정(발송 대기), 이미 있으면 같은 쿠폰으로 문자 링크만 다시 만듦(재시도)
  router.post('/participants/:id/send', async (req, res, next) => {
    try {
      const { id } = req.params;
      let p = await Participant.findById(id).lean();
      if (!p) return res.status(404).json({ error: '참여자를 찾을 수 없습니다.' });

      if (!p.couponId) {
        let result = await claimCoupon(p._id, null);
        if (result === 'conflict') {
          // 다른 클릭/관리자가 같은 참여자에게 배정 중 → 끝나길 기다렸다가 그 쿠폰을 사용
          p = await waitForAssignment(id);
          if (!p.couponId) result = await claimCoupon(p._id, null);
        }
        p = await Participant.findById(id).lean();
        if (!p.couponId) {
          if (result === 'no_stock') {
            return res
              .status(409)
              .json({ error: '배정할 쿠폰 재고가 없습니다. 쿠폰을 먼저 등록해 주세요.', noStock: true });
          }
          return res.status(409).json({ error: '다른 곳에서 처리 중입니다. 잠시 후 다시 눌러 주세요.' });
        }
      } else if (p.smsStatus === 'failed' || p.smsStatus === 'none') {
        // 재시도: 같은 쿠폰으로 다시 발송 대기
        await Participant.updateOne({ _id: id }, { $set: { smsStatus: 'pending', smsUpdatedAt: new Date() } });
      }
      return res.json(await smsPayload(req, p._id));
    } catch (err) {
      return next(err);
    }
  });

  // [재배정] — 기존 쿠폰은 폐기(void)하고 새 쿠폰 배정
  router.post('/participants/:id/reassign', async (req, res, next) => {
    try {
      const { id } = req.params;
      const p = await Participant.findById(id).lean();
      if (!p) return res.status(404).json({ error: '참여자를 찾을 수 없습니다.' });
      if (!p.couponId) return res.status(400).json({ error: '아직 배정된 쿠폰이 없습니다. [문자 보내기]를 눌러 주세요.' });

      const oldCouponId = p.couponId;
      const result = await claimCoupon(p._id, oldCouponId);
      if (result === 'no_stock') return res.status(409).json({ error: '재배정할 쿠폰 재고가 없습니다.', noStock: true });
      if (result === 'conflict') return res.status(409).json({ error: '다른 곳에서 이미 변경되었습니다. 목록을 새로고침해 주세요.' });

      await Coupon.updateOne({ _id: oldCouponId }, { $set: { status: 'void' } });
      return res.json(await smsPayload(req, p._id));
    } catch (err) {
      return next(err);
    }
  });

  // [발송 완료] / [발송 실패]
  for (const [path, status] of [['sent', 'sent'], ['failed', 'failed']]) {
    router.post(`/participants/:id/${path}`, async (req, res, next) => {
      try {
        const p = await Participant.findOneAndUpdate(
          { _id: req.params.id, couponId: { $ne: null } },
          { $set: { smsStatus: status, smsUpdatedAt: new Date() } },
          { new: true }
        ).lean();
        if (!p) return res.status(400).json({ error: '쿠폰이 배정된 참여자만 상태를 바꿀 수 있습니다.' });
        return res.json({ participant: await toAdminView(p) });
      } catch (err) {
        return next(err);
      }
    });
  }

  // ── 질문·소감 CSV 내려받기 (전화번호 제외, 이름은 가운데 가림) ──
  router.get('/export.csv', async (req, res, next) => {
    try {
      const list = await Participant.find({}).sort({ createdAt: 1 }).lean();
      const cell = (v) => {
        let s = String(v == null ? '' : v);
        if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // 엑셀 수식 실행 방지
        return `"${s.replace(/"/g, '""')}"`;
      };
      const rows = [['작성 시각', '구분', '유형', '소속', '직위', '이름', '내용', '게시판 숨김']];
      for (const p of list) {
        const c = CATEGORY_BY_KEY.get(p.category);
        rows.push([
          new Date(p.createdAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }),
          c ? c.group : '',
          c ? c.label : '',
          p.affiliation || '',
          p.position || '',
          maskName(p.name || p.nickname || ''),
          p.content,
          p.hidden ? '숨김' : '',
        ]);
      }
      const csv = '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n'); // BOM: 엑셀 한글 깨짐 방지
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="festa-posts.csv"');
      return res.send(csv);
    } catch (err) {
      return next(err);
    }
  });

  // ── 쿠폰 관리 ─────────────────────────────────────────
  router.get('/coupons', async (req, res, next) => {
    try {
      const coupons = await Coupon.find({}).sort({ createdAt: 1, _id: 1 }).lean();
      const owners = await Participant.find({ _id: { $in: coupons.map((c) => c.assignedTo).filter(Boolean) } })
        .select({ affiliation: 1, position: 1, name: 1, nickname: 1 })
        .lean();
      const nickById = new Map(owners.map((o) => [String(o._id), fullAuthor(o)]));
      res.json({
        coupons: coupons.map((c) => ({
          id: String(c._id),
          code: c.code,
          status: c.status,
          assignedTo: c.assignedTo ? nickById.get(String(c.assignedTo)) || '(삭제됨)' : null,
          assignedAt: c.assignedAt,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // 일괄 등록 (한 줄에 하나)
  router.post('/coupons', async (req, res, next) => {
    try {
      const text = String((req.body && req.body.text) || '');
      const lines = text
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const unique = [...new Set(lines)].filter((c) => c.length <= 500);
      if (unique.length === 0) return res.status(400).json({ error: '등록할 쿠폰이 없습니다.' });
      if (unique.length > 5000) return res.status(400).json({ error: '한 번에 5,000개까지 등록할 수 있습니다.' });

      const existing = await Coupon.find({ code: { $in: unique } }).select({ code: 1 }).lean();
      const existingSet = new Set(existing.map((c) => c.code));
      const fresh = unique.filter((c) => !existingSet.has(c));
      let inserted = 0;
      if (fresh.length) {
        const base = Date.now();
        try {
          // createdAt 을 1ms씩 늘려 붙여넣은 순서대로 배정되게 함
          const r = await Coupon.insertMany(
            fresh.map((code, i) => ({ code, createdAt: new Date(base + i) })),
            { ordered: false }
          );
          inserted = r.length;
        } catch (err) {
          if (err.code !== 11000 && !(err.writeErrors && err.writeErrors.length)) throw err;
          inserted = err.insertedDocs ? err.insertedDocs.length : fresh.length - err.writeErrors.length;
        }
      }
      return res.json({
        inserted,
        skippedDuplicates: lines.length - inserted,
        available: await Coupon.countDocuments({ status: 'available' }),
      });
    } catch (err) {
      return next(err);
    }
  });

  // 재고 쿠폰 삭제 (잘못 붙여넣은 경우)
  router.delete('/coupons/:id', async (req, res, next) => {
    try {
      const r = await Coupon.deleteOne({ _id: req.params.id, status: 'available' });
      if (!r.deletedCount) return res.status(400).json({ error: '재고(미배정) 쿠폰만 삭제할 수 있습니다.' });
      return res.json({ ok: true });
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
      if (typeof b.smsTemplate === 'string') {
        const t = b.smsTemplate.trim();
        if (!t.includes('{coupon}')) return res.status(400).json({ error: '문자 템플릿에 {coupon} 이 꼭 들어가야 합니다.' });
        if (t.length > 1000) return res.status(400).json({ error: '문자 템플릿이 너무 깁니다.' });
        $set.smsTemplate = t;
      }
      if (typeof b.acceptingOpen === 'boolean') $set.acceptingOpen = b.acceptingOpen;
      if (b.soldOutMode === 'notify' || b.soldOutMode === 'close') $set.soldOutMode = b.soldOutMode;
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
      // 이전 버전에서 사진 기능을 쓴 적이 있으면 그 사진도 함께 파기
      const images = await mongoose.connection.db.collection('images').deleteMany({});
      let coupons = { deletedCount: 0 };
      if (b.includeCoupons === true) {
        coupons = await Coupon.deleteMany({});
      } else {
        // 쿠폰은 남기되 참여자와의 연결(개인 식별 가능 정보)은 끊음
        await Coupon.updateMany({ assignedTo: { $ne: null } }, { $set: { assignedTo: null } });
      }
      return res.json({
        deleted: {
          participants: participants.deletedCount,
          images: images.deletedCount,
          coupons: coupons.deletedCount,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createAdminRouter, WIPE_CONFIRM_TEXT };
