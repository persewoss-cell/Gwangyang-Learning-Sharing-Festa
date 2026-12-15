const mongoose = require('mongoose');

// 관리자 화면에서 바꾸는 운영 설정 (문서 1개만 사용)
const settingSchema = new mongoose.Schema({
  _id: { type: String, default: 'main' },
  // 참여 접수 열기/닫기 (수동)
  acceptingOpen: { type: Boolean, default: true },
  // 남은 기념품 개수 — 지급할 때 1씩 원자적으로 줄어듭니다. 관리자 [기념품] 탭에서 수정
  giftStock: { type: Number, default: 0, min: 0 },
});

module.exports = mongoose.model('Setting', settingSchema);
