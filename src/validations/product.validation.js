import Joi from 'joi';
import { objectId } from './custom.validation.js';

const productionType = Joi.string().valid('normal', 'embroidery', 'sticker', 'internal', 'outsourced');

const fabricBomItem = Joi.object().keys({
  fabricCatalogId: Joi.string().custom(objectId),
  fabricName: Joi.string().trim().allow(''),
  quantity: Joi.number().min(0),
  piecesPerMeter: Joi.number().min(0),
  sizeLabel: Joi.string().trim().allow(''),
  uom: Joi.string().trim().allow(''),
  unitCost: Joi.number().min(0),
  bomLineId: Joi.string().allow(''),
  // Legacy yarn keys accepted and mapped in service
  yarnCatalogId: Joi.string().custom(objectId),
  yarnName: Joi.string().trim().allow(''),
});

const packagingBomItem = Joi.object().keys({
  rawMaterialId: Joi.string().custom(objectId),
  quantity: Joi.number().min(0),
  unitCost: Joi.number().min(0),
  materialRole: Joi.string().valid('sewing-thread', 'embroidery-thread', 'packing'),
  bomLineId: Joi.string().allow(''),
});

const itemStyleSort = Joi.object().keys({
  styleCode: Joi.string().custom(objectId),
  styleCodeId: Joi.string().custom(objectId),
  sortNo: Joi.number().integer().min(1).allow(null, ''),
});

const createProduct = {
  body: Joi.object().keys({
    name: Joi.string().trim().allow('', null).optional().default(''),
    softwareCode: Joi.string().allow(''),
    internalCode: Joi.string().allow(''),
    articleName: Joi.string().allow(''),
    vendorCode: Joi.string().allow(''),
    vendorName: Joi.string().allow(''),
    piecesPerCut: Joi.number().valid(3, 4),
    factoryCode: Joi.string().trim().allow('', null).optional().default(''),
    knittingCode: Joi.string().optional().allow('').default(''),
    materialCode: Joi.string().trim().min(1).required().messages({
      'any.required': 'Material Code is required',
      'string.empty': 'Material Code is required',
      'string.min': 'Material Code is required',
    }),
    hsnCode: Joi.string().allow(''),
    gst: Joi.string().allow(''),
    styleCodes: Joi.array().items(Joi.string().custom(objectId)),
    styleCodeSorts: Joi.array().items(itemStyleSort),
    productionType: productionType.default('normal'),
    description: Joi.string().allow(''),
    category: Joi.string().custom(objectId),
    image: Joi.string().allow(''),
    attributes: Joi.object().pattern(Joi.string(), Joi.string()),
    bom: Joi.array().items(fabricBomItem),
    processes: Joi.array().items(
      Joi.object().keys({
        processId: Joi.string().custom(objectId),
      })
    ),
    rawMaterials: Joi.array().items(packagingBomItem),
    unitCost: Joi.number().min(0),
    status: Joi.string().valid('active', 'inactive'),
  }),
};

const getProducts = {
  query: Joi.object().keys({
    name: Joi.string(),
    softwareCode: Joi.string(),
    internalCode: Joi.string(),
    vendorCode: Joi.string(),
    factoryCode: Joi.string(),
    knittingCode: Joi.string(),
    materialCode: Joi.string(),
    styleCode: Joi.string(),
    eanCode: Joi.string(),
    brand: Joi.string(),
    pack: Joi.string(),
    category: Joi.string().custom(objectId),
    status: Joi.string().valid('active', 'inactive'),
    productionType,
    sortBy: Joi.string(),
    limit: Joi.number().integer(),
    page: Joi.number().integer(),
    populate: Joi.string().allow(''),
    select: Joi.string().allow(''),
    search: Joi.string(),
  }),
};

const getProduct = {
  params: Joi.object().keys({
    productId: Joi.string().custom(objectId),
  }),
};

const updateProduct = {
  params: Joi.object().keys({
    productId: Joi.required().custom(objectId),
  }),
  body: Joi.object()
    .keys({
      name: Joi.string().trim().allow('', null).optional(),
      softwareCode: Joi.string().allow(''),
      internalCode: Joi.string().allow(''),
      articleName: Joi.string().allow(''),
      vendorCode: Joi.string().allow(''),
      vendorName: Joi.string().allow(''),
      piecesPerCut: Joi.number().valid(3, 4),
      factoryCode: Joi.string().trim().allow('', null).optional(),
      knittingCode: Joi.string().allow(''),
      /** When sent on update, Material Code cannot be cleared */
      materialCode: Joi.string().trim().min(1).optional().messages({
        'string.empty': 'Material Code is required',
        'string.min': 'Material Code is required',
      }),
      hsnCode: Joi.string().allow(''),
      gst: Joi.string().allow(''),
      styleCodes: Joi.array().items(Joi.string().custom(objectId)),
      styleCodeSorts: Joi.array().items(itemStyleSort),
      productionType,
      description: Joi.string().allow(''),
      category: Joi.string().custom(objectId),
      image: Joi.string().allow(''),
      attributes: Joi.object().pattern(Joi.string(), Joi.string()),
      bom: Joi.array().items(fabricBomItem),
      processes: Joi.array().items(
        Joi.object().keys({
          processId: Joi.string().custom(objectId),
        })
      ),
      rawMaterials: Joi.array().items(packagingBomItem),
      unitCost: Joi.number().min(0),
      status: Joi.string().valid('active', 'inactive'),
    })
    .min(1),
};

const deleteProduct = {
  params: Joi.object().keys({
    productId: Joi.string().custom(objectId),
  }),
};

const bulkImportProducts = {
  body: Joi.object().keys({
    products: Joi.array()
      .items(
        Joi.object().keys({
          id: Joi.string().custom(objectId).optional(),
          name: Joi.string().optional().allow('', null).default(''),
          styleCodes: Joi.array().items(Joi.string().custom(objectId)),
          styleCodeSorts: Joi.array().items(itemStyleSort),
          internalCode: Joi.string().optional().allow('').default(''),
          articleName: Joi.string().optional().allow(''),
          vendorCode: Joi.string().optional().allow('').default(''),
          vendorName: Joi.string().optional().allow(''),
          piecesPerCut: Joi.number().valid(3, 4).optional(),
          factoryCode: Joi.string().optional().allow('', null),
          knittingCode: Joi.string().optional().allow('').default(''),
          /** Required on create — enforced in service when `id` is absent */
          materialCode: Joi.string().optional().allow(''),
          hsnCode: Joi.string().optional().allow(''),
          gst: Joi.string().optional().allow(''),
          description: Joi.string().optional().allow('').default(''),
          category: Joi.string().custom(objectId).optional().allow(null, ''),
          softwareCode: Joi.string().optional().allow(''),
          productionType: productionType.optional(),
          rawMaterials: Joi.array().items(packagingBomItem),
          bom: Joi.array().items(fabricBomItem),
          processes: Joi.array().items(
            Joi.object().keys({
              processId: Joi.string().custom(objectId),
            })
          ),
          attributes: Joi.object().pattern(Joi.string(), Joi.string()).optional(),
        })
      )
      .min(1)
      .max(10000),
    batchSize: Joi.number().integer().min(1).max(100).default(50),
  }),
};

const bulkUpsertProducts = {
  body: Joi.object().keys({
    products: Joi.array()
      .items(
        Joi.object()
          .keys({
            id: Joi.string().custom(objectId).optional(),
            name: Joi.string().optional().allow('', null).default(''),
            knittingCode: Joi.string().optional().allow(''),
            factoryCode: Joi.string().optional().allow('', null),
            materialCode: Joi.string().optional().allow(''),
            'Knitting Code': Joi.string().optional().allow(''),
            'Factory Code': Joi.string().optional().allow('', null),
            'Material Code': Joi.string().optional().allow(''),
            Needles: Joi.string().optional().allow(''),
            styleCodeId1: Joi.alternatives().try(Joi.string().custom(objectId), Joi.string()).optional().allow(''),
            styleCodeId2: Joi.alternatives().try(Joi.string().custom(objectId), Joi.string()).optional().allow(''),
            styleCodeId3: Joi.alternatives().try(Joi.string().custom(objectId), Joi.string()).optional().allow(''),
            styleCodeId4: Joi.alternatives().try(Joi.string().custom(objectId), Joi.string()).optional().allow(''),
            styleCodeId5: Joi.alternatives().try(Joi.string().custom(objectId), Joi.string()).optional().allow(''),
            styleCodeId6: Joi.alternatives().try(Joi.string().custom(objectId), Joi.string()).optional().allow(''),
            styleCodeId7: Joi.alternatives().try(Joi.string().custom(objectId), Joi.string()).optional().allow(''),
            styleCodeId8: Joi.alternatives().try(Joi.string().custom(objectId), Joi.string()).optional().allow(''),
            styleCodeId9: Joi.alternatives().try(Joi.string().custom(objectId), Joi.string()).optional().allow(''),
            styleCodeId10: Joi.alternatives().try(Joi.string().custom(objectId), Joi.string()).optional().allow(''),
            description: Joi.string().optional().allow(''),
            category: Joi.string().custom(objectId).optional(),
          })
          .unknown(true)
      )
      .min(1)
      .max(10000),
    batchSize: Joi.number().integer().min(1).max(100).default(50),
  }),
};

const bulkExportProducts = {
  query: Joi.object().keys({
    name: Joi.string(),
    softwareCode: Joi.string(),
    internalCode: Joi.string(),
    vendorCode: Joi.string(),
    factoryCode: Joi.string(),
    knittingCode: Joi.string(),
    materialCode: Joi.string(),
    styleCode: Joi.string(),
    eanCode: Joi.string(),
    brand: Joi.string(),
    pack: Joi.string(),
    category: Joi.string().custom(objectId),
    status: Joi.string().valid('active', 'inactive'),
    productionType,
    sortBy: Joi.string(),
    limit: Joi.number().integer().min(1).max(10000),
    page: Joi.number().integer().min(1),
    search: Joi.string(),
  }),
};

const getProductByCode = {
  query: Joi.object()
    .keys({
      factoryCode: Joi.string().trim().optional(),
      internalCode: Joi.string().trim().optional(),
    })
    .or('factoryCode', 'internalCode')
    .messages({
      'object.missing': 'Either factoryCode or internalCode must be provided',
    }),
};

const getProductsByFactoryCodes = {
  body: Joi.object().keys({
    factoryCodes: Joi.array().items(Joi.string().trim()).min(1).max(500).required(),
  }),
};

const getStyleCodesByVendorCode = {
  query: Joi.object().keys({
    vendorCode: Joi.string().trim().required(),
  }),
};

export default {
  createProduct,
  getProducts,
  getProduct,
  updateProduct,
  deleteProduct,
  bulkImportProducts,
  bulkUpsertProducts,
  bulkExportProducts,
  getProductByCode,
  getProductsByFactoryCodes,
  getStyleCodesByVendorCode,
};
