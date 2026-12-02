import mongoose from 'mongoose';
import { paginate } from '../plugins/index.js';
import whmJson from './json.js';
import { WHM_INWARD_SOURCES, WHM_INWARD_STATUSES } from './constants.js';

const whmInwardSchema = new mongoose.Schema(
  {
    inwardNumber: { type: String, required: true, trim: true, unique: true },
    styleCodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'StyleCode', required: true },
    styleCode: { type: String, required: true, trim: true },
    eanCode: { type: String, trim: true, default: '' },
    brand: { type: String, trim: true, default: '' },
    pack: { type: String, trim: true, default: '' },
    receivedQty: { type: Number, required: true, min: 1 },
    source: { type: String, enum: WHM_INWARD_SOURCES, required: true },
    productionOrderNumber: { type: String, trim: true, default: '' },
    status: { type: String, enum: WHM_INWARD_STATUSES, default: 'pending' },
    creditedQty: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

whmInwardSchema.plugin(whmJson);
whmInwardSchema.plugin(paginate);

const WhmInward = mongoose.model('WhmInward', whmInwardSchema);

export default WhmInward;
