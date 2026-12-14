const mongoose = require('mongoose');

// 사진은 MongoDB 에 바이너리로 저장합니다.
// (Render/Railway 무료 플랜의 서버 디스크는 재배포·재시작 시 지워지므로 서버 폴더 저장은 부적합.
//  휴대폰에서 1280px JPEG 로 줄여 올리므로 장당 약 150~400KB, Atlas 무료 512MB 로 1,000장 이상 여유)
const imageSchema = new mongoose.Schema(
  {
    data: { type: Buffer, required: true },
    contentType: { type: String, required: true },
    size: { type: Number, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

module.exports = mongoose.model('Image', imageSchema);
