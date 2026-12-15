// 기념품 지급/취소 — 재고는 Setting.giftStock 하나로 관리합니다.
const Participant = require('./models/Participant');
const Setting = require('./models/Setting');
const { getSettings } = require('./db');

/**
 * 1) 참여자를 '지급됨'으로 원자적으로 표시 (giftedAt: null 인 경우만) → 같은 사람 두 번 지급 불가
 * 2) 재고를 원자적으로 1 감소 (giftStock > 0 인 경우만) → 재고가 음수가 될 수 없음
 *    재고가 없으면 1)을 되돌림
 * @returns {Promise<{status:'given'|'already'|'no_stock'|'not_found', participant?, remaining?}>}
 */
async function giveGift(participantId, by) {
  await getSettings(); // 설정 문서가 없으면 만들어 둠
  const now = new Date();
  const p = await Participant.findOneAndUpdate(
    { _id: participantId, giftedAt: null },
    { $set: { giftedAt: now, giftedBy: by } },
    { new: true }
  ).lean();
  if (!p) {
    const existing = await Participant.findById(participantId).lean();
    return existing ? { status: 'already', participant: existing } : { status: 'not_found' };
  }
  const s = await Setting.findOneAndUpdate(
    { _id: 'main', giftStock: { $gt: 0 } },
    { $inc: { giftStock: -1 } },
    { new: true }
  ).lean();
  if (!s) {
    await Participant.updateOne({ _id: participantId, giftedAt: now }, { $set: { giftedAt: null, giftedBy: null } });
    return { status: 'no_stock' };
  }
  return { status: 'given', participant: p, remaining: s.giftStock };
}

/** 지급 취소: 참여자를 미지급으로 되돌리고 재고 +1 */
async function cancelGift(participantId) {
  await getSettings();
  const p = await Participant.findOneAndUpdate(
    { _id: participantId, giftedAt: { $ne: null } },
    { $set: { giftedAt: null, giftedBy: null } },
    { new: true }
  ).lean();
  if (!p) return { status: 'not_given' };
  const s = await Setting.findOneAndUpdate({ _id: 'main' }, { $inc: { giftStock: 1 } }, { new: true }).lean();
  return { status: 'cancelled', participant: p, remaining: s.giftStock };
}

module.exports = { giveGift, cancelGift };
