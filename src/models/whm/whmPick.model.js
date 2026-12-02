import mongoose from 'mongoose';
import { paginate } from '../plugins/index.js';
import whmJson from './json.js';

const whmPickRowSchema = new mongoose.Schema(
  {
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'WhmOrder', required: true, index: true },
    orderNumber: { type: String, trim: true, default: '' },
    styleCodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'StyleCode', required: true },
    styleCode: { type: String, required: true, trim: true },
    eanCode: { type: String, trim: true, default: '' },
    brand: { type: String, trim: true, default: '' },
    pack: { type: String, trim: true, default: '' },
    quantity: { type: Number, required: true, min: 0 },
    pickupQuantity: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

whmPickRowSchema.plugin(whmJson);

const batchItemSchema = new mongoose.Schema(
  {
    itemKey: { type: String, required: true, trim: true },
    styleCode: { type: String, required: true, trim: true },
    eanCode: { type: String, trim: true, default: '' },
    brand: { type: String, trim: true, default: '' },
    pack: { type: String, trim: true, default: '' },
    requiredQty: { type: Number, required: true, min: 0 },
    pickedQty: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const whmPickBatchSchema = new mongoose.Schema(
  {
    batchNumber: { type: String, required: true, trim: true, unique: true },
    orderIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'WhmOrder' }],
    orderNumbers: { type: [String], default: [] },
    clientNames: { type: [String], default: [] },
    status: { type: String, enum: ['active', 'sent-to-scanning'], default: 'active' },
    items: { type: [batchItemSchema], default: [] },
  },
  { timestamps: true }
);

whmPickBatchSchema.plugin(whmJson);
whmPickBatchSchema.plugin(paginate);

const WhmPickRow = mongoose.model('WhmPickRow', whmPickRowSchema);
const WhmPickBatch = mongoose.model('WhmPickBatch', whmPickBatchSchema);

export { WhmPickRow, WhmPickBatch };
