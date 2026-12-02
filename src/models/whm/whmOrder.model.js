import mongoose from 'mongoose';
import { paginate } from '../plugins/index.js';
import whmJson from './json.js';
import { WHM_FLOW, WHM_FLOW_STATUSES, WHM_ORDER_STATUSES } from './constants.js';

const lineSchema = new mongoose.Schema(
  {
    styleCodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'StyleCode', required: true },
    styleCode: { type: String, required: true, trim: true },
    eanCode: { type: String, trim: true, default: '' },
    brand: { type: String, trim: true, default: '' },
    pack: { type: String, trim: true, default: '' },
    mrp: { type: Number, min: 0, default: 0 },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

const historySchema = new mongoose.Schema(
  {
    from: { type: String, default: '' },
    to: { type: String, required: true },
    byName: { type: String, trim: true, default: '' },
    remarks: { type: String, trim: true, default: '' },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const dispatchSchema = new mongoose.Schema(
  {
    courierName: { type: String, trim: true, default: '' },
    trackingNumber: { type: String, trim: true, default: '' },
    vehicleDetails: { type: String, trim: true, default: '' },
    dispatchDate: { type: Date, default: null },
    boxCount: { type: Number, min: 0, default: 1 },
    shippingRemarks: { type: String, trim: true, default: '' },
    grossWeightKg: { type: Number, min: 0, default: 0 },
    netWeightKg: { type: Number, min: 0, default: 0 },
    dispatchType: { type: String, trim: true, default: '' },
    deliveredDate: { type: Date, default: null },
  },
  { _id: false }
);

const whmOrderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, required: true, trim: true, unique: true },
    clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'WhmClient', required: true },
    clientName: { type: String, trim: true, default: '' },
    clientType: { type: String, trim: true, default: '' },
    orderDate: { type: Date, default: null },
    customerRef: { type: String, trim: true, default: '' },
    lines: { type: [lineSchema], default: [] },
    status: { type: String, enum: WHM_ORDER_STATUSES, default: 'pending' },
    flowStatus: { type: String, enum: WHM_FLOW_STATUSES, default: WHM_FLOW.ORDER_CREATED },
    flowHistory: { type: [historySchema], default: [] },
    dispatch: { type: dispatchSchema, default: () => ({}) },
    invoiceId: { type: mongoose.Schema.Types.ObjectId, ref: 'WhmInvoice', default: null },
    activeBatchId: { type: mongoose.Schema.Types.ObjectId, ref: 'WhmPickBatch', default: null },
  },
  { timestamps: true }
);

whmOrderSchema.plugin(whmJson);
whmOrderSchema.plugin(paginate);

const WhmOrder = mongoose.model('WhmOrder', whmOrderSchema);

export default WhmOrder;
