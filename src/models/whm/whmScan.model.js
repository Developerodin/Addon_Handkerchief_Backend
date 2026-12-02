import mongoose from 'mongoose';
import whmJson from './json.js';

const scanItemSchema = new mongoose.Schema(
  {
    styleCode: { type: String, required: true, trim: true },
    eanCode: { type: String, trim: true, default: '' },
    brand: { type: String, trim: true, default: '' },
    pack: { type: String, trim: true, default: '' },
    expectedQty: { type: Number, required: true, min: 0 },
    scannedQty: { type: Number, default: 0, min: 0 },
  },
  { _id: true }
);

const whmScanSessionSchema = new mongoose.Schema(
  {
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'WhmOrder', required: true, index: true },
    status: { type: String, enum: ['open', 'completed', 'cancelled'], default: 'open' },
    items: { type: [scanItemSchema], default: [] },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

whmScanSessionSchema.plugin(whmJson);

const WhmScanSession = mongoose.model('WhmScanSession', whmScanSessionSchema);

export default WhmScanSession;
