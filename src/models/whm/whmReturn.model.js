import mongoose from 'mongoose';
import { paginate } from '../plugins/index.js';
import whmJson from './json.js';
import { WHM_RETURN_DISPOSITIONS } from './constants.js';

const returnItemSchema = new mongoose.Schema(
  {
    styleCode: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 1 },
    disposition: { type: String, enum: WHM_RETURN_DISPOSITIONS, required: true },
  },
  { _id: false }
);

const whmReturnSchema = new mongoose.Schema(
  {
    returnNumber: { type: String, required: true, trim: true, unique: true },
    invoiceId: { type: mongoose.Schema.Types.ObjectId, ref: 'WhmInvoice', required: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'WhmOrder', required: true },
    status: { type: String, enum: ['open', 'verified'], default: 'open' },
    items: { type: [returnItemSchema], default: [] },
    remarks: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

whmReturnSchema.plugin(whmJson);
whmReturnSchema.plugin(paginate);

const WhmReturn = mongoose.model('WhmReturn', whmReturnSchema);

export default WhmReturn;
