import mongoose from 'mongoose';
import { toJSON, paginate } from './plugins/index.js';

/** Primary types (match Containers Master). Legacy kept for existing floor docs. */
export const CONTAINER_TYPES = [
  'bag',
  'container',
  'trolley',
  'bundle',
  'carton',
  'crate',
  'pieces',
];

export const CONTAINER_TYPE_TEAR_WEIGHT_DEFAULTS = {
  bag: 0.412,
  container: 1.98,
  trolley: 4.12,
};

const NAME_PREFIX = {
  bag: 'Bag',
  container: 'Container',
  trolley: 'Trolley',
  bundle: 'Container',
  carton: 'Carton',
  crate: 'Crate',
  pieces: 'Bag',
};

const containerSchema = mongoose.Schema(
  {
    code: { type: String, trim: true, uppercase: true, default: '' },
    name: { type: String, trim: true, default: '' },
    type: {
      type: String,
      enum: CONTAINER_TYPES,
      default: 'container',
    },
    /** Tear weight in kg (same role as Containers Master). */
    tearWeight: { type: Number, min: 0, default: 0 },
    capacity: { type: Number, min: 0, default: 0 },
    barcode: { type: String, trim: true, default: '' },
    department: { type: String, trim: true, default: '' },
    floor: { type: String, trim: true, default: '' },
    reusable: { type: Boolean, default: true },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
  },
  { timestamps: true }
);

containerSchema.index({ code: 1 }, { unique: true, sparse: true });
containerSchema.index(
  { barcode: 1 },
  { unique: true, partialFilterExpression: { barcode: { $gt: '' } } }
);

/**
 * Next auto display name for a type, e.g. `Bag 3` / `Trolley 1`.
 * @param {import('mongoose').Model} Model
 * @param {string} type
 */
export async function nextContainerAutoName(Model, type) {
  const key = type || 'container';
  const prefix = NAME_PREFIX[key] || 'Container';
  const filter =
    key === 'trolley'
      ? { type: 'trolley' }
      : key === 'bag' || key === 'pieces'
        ? { type: { $in: ['bag', 'pieces'] } }
        : { type: { $in: ['container', 'bundle', 'carton', 'crate'] } };
  const rows = await Model.find(filter).select('name').lean();
  let max = 0;
  const re = new RegExp(`^${prefix}\\s+(\\d+)$`, 'i');
  for (const row of rows) {
    const match = String(row.name || '').match(re);
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  if (max === 0) max = rows.length;
  return `${prefix} ${max + 1}`;
}

/** Auto name (if empty) + code/barcode from Mongo id. */
containerSchema.pre('save', async function assignIdentity(next) {
  try {
    if (this.isNew && !String(this.name || '').trim()) {
      this.name = await nextContainerAutoName(this.constructor, this.type || 'container');
    }
    if (this.isNew && (this.tearWeight == null || this.tearWeight === 0)) {
      const defaults = CONTAINER_TYPE_TEAR_WEIGHT_DEFAULTS[this.type];
      if (defaults != null) this.tearWeight = defaults;
    }
    const id = String(this._id);
    if (!String(this.code || '').trim()) this.code = id;
    if (!String(this.barcode || '').trim()) this.barcode = id;
    next();
  } catch (err) {
    next(err);
  }
});

containerSchema.plugin(toJSON);
containerSchema.plugin(paginate);

const Container = mongoose.model('Container', containerSchema);
export default Container;
