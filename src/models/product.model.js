import mongoose from 'mongoose';
import { toJSON, paginate } from './plugins/index.js';

const fabricBomItemSchema = mongoose.Schema({
  fabricCatalogId: {
    type: mongoose.SchemaTypes.ObjectId,
    ref: 'FabricCatalog',
    required: false,
  },
  fabricName: {
    type: String,
    trim: true,
    required: false,
  },
  /** Metres per piece. Derived from piecesPerMeter when that field is set. */
  quantity: {
    type: Number,
    required: false,
    min: 0,
  },
  /** Pieces of finished goods yielded by one metre of this fabric. */
  piecesPerMeter: {
    type: Number,
    required: false,
    min: 0,
  },
  /** Finished size label, for example 47*47. */
  sizeLabel: {
    type: String,
    trim: true,
    default: '',
  },
  /** Unit for the size label. Sheet values use CM. */
  uom: {
    type: String,
    trim: true,
    default: 'CM',
  },
  unitCost: {
    type: Number,
    min: 0,
    default: 0,
  },
  /** Stable line id. Kept across edits so imports do not match by row position. */
  bomLineId: {
    type: String,
    trim: true,
    default: '',
  },
});

const processItemSchema = mongoose.Schema({
  processId: {
    type: mongoose.SchemaTypes.ObjectId,
    ref: 'Process',
  },
});

const packagingBomItemSchema = mongoose.Schema({
  rawMaterialId: {
    type: mongoose.SchemaTypes.ObjectId,
    ref: 'RawMaterial',
  },
  quantity: {
    type: Number,
    min: 0,
    default: 0,
  },
  unitCost: {
    type: Number,
    min: 0,
    default: 0,
  },
  materialRole: {
    type: String,
    enum: ['sewing-thread', 'embroidery-thread', 'packing'],
    default: 'packing',
  },
  /** Stable line id so two packing rows with the same material/role stay distinct. */
  bomLineId: {
    type: String,
    trim: true,
    default: '',
  },
});

const productSchema = mongoose.Schema(
  {
    /** Optional product name. Material Code is the required identifier. */
    name: {
      type: String,
      required: false,
      trim: true,
      default: '',
    },
    softwareCode: {
      type: String,
      required: false,
      trim: true,
      unique: true,
      sparse: true,
    },
    internalCode: {
      type: String,
      required: false,
      trim: true,
    },
    articleName: {
      type: String,
      trim: true,
      default: '',
    },
    vendorCode: {
      type: String,
      required: false,
      trim: true,
    },
    vendorName: {
      type: String,
      trim: true,
      default: '',
    },
    /** Optional factory code */
    factoryCode: {
      type: String,
      required: false,
      trim: true,
      default: '',
    },
    hsnCode: {
      type: String,
      trim: true,
      default: '',
    },
    gst: {
      type: String,
      trim: true,
      default: '',
    },
    /** Legacy knitting field kept optional */
    knittingCode: {
      type: String,
      required: false,
      trim: true,
      default: '',
    },
    /**
     * Free-text material code entered on the item general form.
     * Required by the product API on create. Schema stays optional so legacy rows can still be saved.
     */
    materialCode: {
      type: String,
      required: false,
      trim: true,
      default: '',
    },
    styleCodes: [
      {
        type: mongoose.SchemaTypes.ObjectId,
        ref: 'StyleCode',
        required: false,
      },
    ],
    /** Per-item style order. Sort No 1 is the newest style for this item. */
    styleCodeSorts: [
      {
        styleCode: {
          type: mongoose.SchemaTypes.ObjectId,
          ref: 'StyleCode',
          required: true,
        },
        sortNo: {
          type: Number,
          required: true,
          min: 1,
        },
        _id: false,
      },
    ],
    productionType: {
      type: String,
      enum: ['normal', 'embroidery', 'sticker', 'internal', 'outsourced'],
      default: 'normal',
      required: true,
    },
    /** Pieces cut from one roll. 3 or 4. */
    piecesPerCut: {
      type: Number,
      enum: [3, 4],
      default: 3,
    },
    description: {
      type: String,
      required: false,
      trim: true,
      default: '',
    },
    category: {
      type: mongoose.SchemaTypes.ObjectId,
      ref: 'Category',
      required: true,
    },
    image: {
      type: String,
      trim: true,
    },
    attributes: {
      type: Map,
      of: String,
      default: {},
    },
    bom: [fabricBomItemSchema],
    processes: [processItemSchema],
    rawMaterials: [packagingBomItemSchema],
    unitCost: {
      type: Number,
      min: 0,
      default: 0,
    },
    status: {
      type: String,
      enum: ['active', 'inactive'],
      default: 'active',
    },
  },
  {
    timestamps: true,
  }
);

productSchema.pre('save', async function syncBomNames(next) {
  const FabricCatalog = mongoose.models.FabricCatalog;
  if (FabricCatalog && this.bom && Array.isArray(this.bom)) {
    for (const bomItem of this.bom) {
      if (!bomItem.fabricCatalogId) continue;
      try {
        const fabric = await FabricCatalog.findById(bomItem.fabricCatalogId).select('name rate').lean();
        if (fabric?.name) bomItem.fabricName = fabric.name;
        if (!bomItem.unitCost && fabric?.rate) bomItem.unitCost = fabric.rate;
      } catch (error) {
        console.error('Error syncing fabricName from fabricCatalogId:', error);
      }
    }
  }

  let rollup = 0;
  for (const bomItem of this.bom || []) {
    rollup += (Number(bomItem.quantity) || 0) * (Number(bomItem.unitCost) || 0);
  }
  for (const line of this.rawMaterials || []) {
    rollup += (Number(line.quantity) || 0) * (Number(line.unitCost) || 0);
  }
  this.unitCost = Math.round(rollup * 100) / 100;
  next();
});

/** Search / picker indexes — keep list+search fast at 10k+ products */
/** Material Code is the factory's unique item key. Blank legacy codes are ignored. */
productSchema.index(
  { materialCode: 1 },
  {
    unique: true,
    name: 'materialCode_unique',
    collation: { locale: 'en', strength: 2 },
    partialFilterExpression: { materialCode: { $gt: '' } },
  }
);
productSchema.index({ factoryCode: 1 });
productSchema.index({ name: 1 });
productSchema.index({ knittingCode: 1 });
productSchema.index({ softwareCode: 1 });
productSchema.index({ status: 1, factoryCode: 1 });
productSchema.index({ status: 1, materialCode: 1 });

productSchema.plugin(toJSON);
productSchema.plugin(paginate);

const Product = mongoose.model('Product', productSchema);

export default Product;
