import mongoose from 'mongoose';
import { toJSON, paginate } from './plugins/index.js';
import { PROCESS_DEPARTMENTS, PROCESS_MACHINE_TYPES } from './process.model.js';

const machineSchema = mongoose.Schema(
  {
    code: { type: String, required: true, trim: true, uppercase: true },
    machineType: {
      type: String,
      enum: [...PROCESS_MACHINE_TYPES.filter((t) => t !== 'none'), ''],
      default: '',
    },
    makeModel: { type: String, trim: true, default: '' },
    department: {
      type: String,
      enum: [...PROCESS_DEPARTMENTS, ''],
      default: '',
    },
    floor: { type: String, trim: true, default: '' },
    equipmentRole: {
      type: String,
      enum: ['machine', 'table'],
      default: 'machine',
    },
    capacityPerShift: { type: Number, min: 0, default: 0 },
    maintenanceIntervalMonths: { type: Number, min: 0, default: 3 },
    lastMaintenanceDate: { type: Date, default: null },
    nextMaintenanceDate: { type: Date, default: null },
    maintenanceNotes: { type: String, trim: true, default: '' },
    assignedSupervisor: {
      type: mongoose.SchemaTypes.ObjectId,
      ref: 'User',
      default: null,
    },
    assignedOperator: {
      type: mongoose.SchemaTypes.ObjectId,
      ref: 'Worker',
      default: null,
    },
    barcode: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
  },
  { timestamps: true }
);

machineSchema.index({ code: 1 }, { unique: true });
machineSchema.index(
  { barcode: 1 },
  { unique: true, partialFilterExpression: { barcode: { $gt: '' } } }
);

/** Drop legacy `name` if still present on older documents. */
machineSchema.pre('save', function unsetLegacyName(next) {
  if (this._doc && Object.prototype.hasOwnProperty.call(this._doc, 'name')) {
    delete this._doc.name;
  }
  next();
});

/** Production scans use the catalog id when no explicit barcode is set. */
machineSchema.pre('save', function assignScanBarcode(next) {
  if (!this.barcode?.trim()) {
    this.barcode = String(this._id);
  }
  next();
});

machineSchema.plugin(toJSON);
machineSchema.plugin(paginate);

const Machine = mongoose.model('Machine', machineSchema);
export default Machine;
