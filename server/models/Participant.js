const mongoose = require('mongoose');

const participantSchema = new mongoose.Schema(
  {
    nickname: { type: String, required: true, maxlength: 20 },
    content: { type: String, required: true, maxlength: 500 },
    imageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Image', default: null },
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

// imageUrl 은 저장하지 않고 imageId 로부터 만듭니다.
participantSchema.virtual('imageUrl').get(function imageUrl() {
  return this.imageId ? `/api/images/${this.imageId}` : null;
});

module.exports = mongoose.model('Participant', participantSchema);
