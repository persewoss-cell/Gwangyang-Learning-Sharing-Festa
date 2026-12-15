const mongoose = require('mongoose');
const { CATEGORIES } = require('../categories');

const participantSchema = new mongoose.Schema(
  {
    affiliation: { type: String, required: true, maxlength: 30 }, // 소속
    position: { type: String, required: true, maxlength: 20 }, // 직위
    name: { type: String, required: true, maxlength: 20 }, // 이름 (게시판에는 가운데를 가려서 표시)
    category: { type: String, required: true, enum: CATEGORIES.map((c) => c.key) }, // 글 유형
    content: { type: String, required: true, maxlength: 500 },
    // SHA-256(정규화한 소속+이름 + 비밀 값). unique 인덱스로 같은 사람의 중복 참여를 막습니다.
    identityHash: { type: String, required: true },
    // 참가자 휴대폰에만 있는 열쇠(토큰)의 해시. 자기 포스트잇 화면을 다시 열고 [운영진 확인]을 누를 때 사용.
    tokenHash: { type: String, required: true },
    hidden: { type: Boolean, default: false },
    giftedAt: { type: Date, default: null }, // 기념품 지급 시각 (null = 미지급)
    giftedBy: { type: String, enum: ['participant', 'admin', null], default: null }, // 참가자 화면 / 관리자 화면
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// 이전 버전 데이터(identityHash 없음)와 충돌하지 않도록 문자열이 있는 문서에만 unique 적용
participantSchema.index(
  { identityHash: 1 },
  { unique: true, partialFilterExpression: { identityHash: { $type: 'string' } } }
);
participantSchema.index({ tokenHash: 1 });
participantSchema.index({ hidden: 1, createdAt: -1 });

module.exports = mongoose.model('Participant', participantSchema);
