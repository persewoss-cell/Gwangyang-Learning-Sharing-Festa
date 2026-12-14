const mongoose = require('mongoose');

// status
//   available : 재고
//   assigned  : 참여자에게 배정됨
//   void      : [재배정] 시 폐기된 쿠폰 (이미 노출됐을 수 있으므로 재고로 되돌리지 않음)
const couponSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, trim: true },
    status: { type: String, enum: ['available', 'assigned', 'void'], default: 'available' },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'Participant', default: null },
    assignedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

couponSchema.index({ code: 1 }, { unique: true });
couponSchema.index({ status: 1, createdAt: 1 });

module.exports = mongoose.model('Coupon', couponSchema);
