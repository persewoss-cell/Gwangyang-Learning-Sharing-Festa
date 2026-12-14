const mongoose = require('mongoose');

// 관리자 화면에서 바꾸는 운영 설정 (문서 1개만 사용)
const settingSchema = new mongoose.Schema({
  _id: { type: String, default: 'main' },
  smsTemplate: {
    type: String,
    default: '[광양중동초 부스] 참여해 주셔서 감사합니다! 편의점 상품권: {coupon} / 사용기한: 2027.12.31.',
  },
  // 접수 열기/닫기 (수동)
  acceptingOpen: { type: Boolean, default: true },
  // 쿠폰 소진 시: 'notify' = 접수는 받고 소진 안내 / 'close' = 접수 자체를 닫음
  soldOutMode: { type: String, enum: ['notify', 'close'], default: 'notify' },
  // 사진 첨부 사용 여부
  imagesEnabled: { type: Boolean, default: true },
});

module.exports = mongoose.model('Setting', settingSchema);
