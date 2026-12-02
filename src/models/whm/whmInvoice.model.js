import mongoose from 'mongoose';
import { paginate } from '../plugins/index.js';
import whmJson from './json.js';

const invoiceItemSchema = new mongoose.Schema(
  {
    styleCode: { type: String, required: true, trim: true },
    eanCode: { type: String, trim: true, default: '' },
    brand: { type: String, trim: true, default: '' },
    pack: { type: String, trim: true, default: '' },
    quantity: { type: Number, required: true, min: 0 },
    rate: { type: Number, min: 0, default: 0 },
    amount: { type: Number, min: 0, default: 0 },
  },
  { _id: false }
);

const whmInvoiceSchema = new mongoose.Schema(
  {
    invoiceNumber: { type: String, required: true, trim: true, unique: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'WhmOrder', required: true, index: true },
    orderNumber: { type: String, trim: true, default: '' },
    clientName: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['issued', 'cancelled'], default: 'issued' },
    items: { type: [invoiceItemSchema], default: [] },
    remarks: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

whmInvoiceSchema.plugin(whmJson);
whmInvoiceSchema.plugin(paginate);

const WhmInvoice = mongoose.model('WhmInvoice', whmInvoiceSchema);

export default WhmInvoice;
