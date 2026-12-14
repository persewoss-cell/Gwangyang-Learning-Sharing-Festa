const mongoose = require('mongoose');
const { CATEGORIES } = require('../categories');

const participantSchema = new mongoose.Schema(
  {
    affiliation: { type: String, required: true, maxlength: 30 }, // 소속
    position: { type: String, required: true, maxlength: 20 }, // 직위
    name: { type: String, required: true, maxlength: 20 }, // 이름 (게시판에는 가운데를 가려서 표시)
    category: { type: String, required: true, enum: CATEGORIES.map((c) => c.key) }, // 글 유형
    content: { type: String, required: true, maxlength: 500 },
    // SHA-256(정규화 번호 + SALT). unique 인덱스로 동시 요청에도 중복 저장이 불가능합니다.
    phoneHash: { type: String, required: true },
    // AES-256-GCM 암호문. 관리자 API에서만 복호화합니다.
    phoneEncrypted: { type: String, required: true },
    hidden: { type: Boolean, default: false },
    couponId: { type: mongoose.Schema.Types.ObjectId, ref: 'Coupon', default: null },
    smsStatus: { type: String, enum: ['none', 'pending', 'sent', 'failed'], default: 'none' },
    smsUpdatedAt: { type: Date, default: null },
    // 쿠폰 배정 중 잠금 (같은 참여자에 대한 동시 클릭이 재고를 여러 개 잡지 않게 함)
    assignLock: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

participantSchema.index({ phoneHash: 1 }, { unique: true });
participantSchema.index({ hidden: 1, createdAt: -1 });

module.exports = mongoose.model('Participant', participantSchema);
