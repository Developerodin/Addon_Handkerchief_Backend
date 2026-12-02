import mongoose from 'mongoose';
import { paginate } from '../plugins/index.js';
import whmJson from './json.js';
import { WHM_CLIENT_TYPES } from './constants.js';

const addressSchema = new mongoose.Schema(
  {
    line1: { type: String, trim: true, default: '' },
    line2: { type: String, trim: true, default: '' },
    city: { type: String, trim: true, default: '' },
    state: { type: String, trim: true, default: '' },
    pincode: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

const whmClientSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, trim: true, unique: true },
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: WHM_CLIENT_TYPES, required: true },
    phone: { type: String, trim: true, default: '' },
    gstin: { type: String, trim: true, default: '' },
    billingAddress: { type: addressSchema, default: () => ({}) },
    shippingAddress: { type: addressSchema, default: () => ({}) },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
  },
  { timestamps: true }
);

whmClientSchema.plugin(whmJson);
whmClientSchema.plugin(paginate);

const WhmClient = mongoose.model('WhmClient', whmClientSchema);

export default WhmClient;
