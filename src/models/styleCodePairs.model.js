import mongoose from 'mongoose';
import { toJSON, paginate } from './plugins/index.js';

const styleCodePairsSchema = mongoose.Schema(
  {
    pairStyleCode: {
      type: String,
      required: true,
      trim: true,
    },
    eanCode: {
      type: String,
      required: false,
      trim: true,
      default: '',
    },
    mrp: {
      type: Number,
      required: false,
      min: 0,
      default: null,
    },
    pack: {
      type: Number,
      required: false,
      min: 1,
      default: null,
      validate: {
        validator: (value) => value == null || Number.isInteger(value),
        message: 'pack must be an integer',
      },
    },
    status: {
      type: String,
      enum: ['active', 'inactive'],
      default: 'active',
    },
    styleCodes: [{ type: mongoose.Schema.Types.ObjectId, ref: 'StyleCode' }],
    bom: [
      {
        rawMaterial: { type: mongoose.Schema.Types.ObjectId, ref: 'RawMaterial', required: false },
        quantity: { type: Number, required: false, min: 0 },
      },
    ],
  },
  {
    timestamps: true,
  }
);

styleCodePairsSchema.index(
  { pairStyleCode: 1 },
  {
    unique: true,
    name: 'pairStyleCode_unique',
    collation: { locale: 'en', strength: 2 },
  }
);

styleCodePairsSchema.plugin(toJSON);
styleCodePairsSchema.plugin(paginate);

/**
 * Style Code Pairs master catalog model.
 */
const StyleCodePairs = mongoose.model('StyleCodePairs', styleCodePairsSchema);

export default StyleCodePairs;
