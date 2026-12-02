import mongoose from 'mongoose';
import { paginate } from '../plugins/index.js';
import whmJson from './json.js';

const whmStockSchema = new mongoose.Schema(
  {
    styleCodeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'StyleCode',
      required: true,
      unique: true,
    },
    styleCode: { type: String, required: true, trim: true, unique: true },
    eanCode: { type: String, trim: true, default: '' },
    brand: { type: String, trim: true, default: '' },
    pack: { type: String, trim: true, default: '' },
    mrp: { type: Number, min: 0, default: 0 },
    totalQuantity: { type: Number, required: true, default: 0, min: 0 },
    blockedQuantity: { type: Number, required: true, default: 0, min: 0 },
    availableQuantity: { type: Number, required: true, default: 0, min: 0 },
    damagedQuantity: { type: Number, required: true, default: 0, min: 0 },
  },
  { timestamps: true, collection: 'whmStocks' }
);

whmStockSchema.pre('validate', function checkBlocked(next) {
  if ((this.blockedQuantity ?? 0) > (this.totalQuantity ?? 0)) {
    this.invalidate('blockedQuantity', 'cannot exceed totalQuantity');
  }
  next();
});

whmStockSchema.pre('save', function syncAvailable(next) {
  this.availableQuantity = Math.max(0, (this.totalQuantity ?? 0) - (this.blockedQuantity ?? 0));
  next();
});

whmStockSchema.plugin(whmJson);
whmStockSchema.plugin(paginate);

const whmStockLogSchema = new mongoose.Schema(
  {
    stockId: { type: mongoose.Schema.Types.ObjectId, ref: 'WhmStock', required: true, index: true },
    styleCode: { type: String, required: true, trim: true },
    action: { type: String, required: true, trim: true },
    message: { type: String, trim: true, default: '' },
    quantityDelta: { type: Number, default: 0 },
    blockedDelta: { type: Number, default: 0 },
    totalQuantityAfter: { type: Number, default: 0 },
    blockedQuantityAfter: { type: Number, default: 0 },
    availableQuantityAfter: { type: Number, default: 0 },
    damagedQuantityAfter: { type: Number, default: 0 },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

whmStockLogSchema.plugin(whmJson);
whmStockLogSchema.plugin(paginate);

const WhmStock = mongoose.model('WhmStock', whmStockSchema);
const WhmStockLog = mongoose.model('WhmStockLog', whmStockLogSchema);

export { WhmStock, WhmStockLog };
