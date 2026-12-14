const mongoose = require('mongoose');
const Participant = require('./models/Participant');
const Coupon = require('./models/Coupon');
const Image = require('./models/Image');
const Setting = require('./models/Setting');

async function connectDb(uri) {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  // unique 인덱스가 반드시 존재해야 중복 방지가 보장되므로, 시작 시 인덱스를 맞춰 둡니다.
  await Promise.all([Participant.syncIndexes(), Coupon.syncIndexes(), Image.syncIndexes()]);
  return mongoose.connection;
}

async function getSettings() {
  return Setting.findOneAndUpdate(
    { _id: 'main' },
    { $setOnInsert: { _id: 'main' } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();
}

module.exports = { connectDb, getSettings };
