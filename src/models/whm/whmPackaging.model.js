import mongoose from 'mongoose';
import { paginate } from '../plugins/index.js';
import whmJson from './json.js';

const balanceSchema = new mongoose.Schema(
  {
    rawMaterialId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RawMaterial',
      required: true,
      unique: true,
    },
    onHand: { type: Number, required: true, default: 0, min: 0 },
  },
  { timestamps: true }
);

balanceSchema.plugin(whmJson);

const requisitionSchema = new mongoose.Schema(
  {
    requisitionNumber: { type: String, trim: true, default: '' },
    rawMaterialId: { type: mongoose.Schema.Types.ObjectId, ref: 'RawMaterial', required: true },
    materialName: { type: String, required: true, trim: true },
    qty: { type: Number, required: true, min: 1 },
    liveInventory: { type: Number, default: 0, min: 0 },
    minimumStock: { type: Number, default: 0, min: 0 },
    priority: { type: String, enum: ['urgent', 'medium', 'low'], default: 'medium' },
    workflowStage: {
      type: String,
      enum: ['in_requisition', 'sent_to_draft', 'order_created', 'dismissed'],
      default: 'in_requisition',
    },
  },
  { timestamps: true }
);

requisitionSchema.plugin(whmJson);
requisitionSchema.plugin(paginate);

const WhmPackagingBalance = mongoose.model('WhmPackagingBalance', balanceSchema);
const WhmRequisition = mongoose.model('WhmRequisition', requisitionSchema);

export { WhmPackagingBalance, WhmRequisition };
