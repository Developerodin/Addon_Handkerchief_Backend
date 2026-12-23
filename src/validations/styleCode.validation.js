import Joi from 'joi';
import { objectId } from './custom.validation.js';

const baseFields = {
  styleCode: Joi.string().trim().required(),
  eanCode: Joi.string().trim().allow(''),
  mrp: Joi.number().min(0).allow(null, ''),
  brand: Joi.string().trim().allow(''),
  pack: Joi.string().trim().allow(''),
  bundleQty: Joi.number().integer().min(1),
  cartonQty: Joi.number().integer().min(1),
  packingBundleQty: Joi.number().integer().min(60).max(120),
  linkedItem: Joi.string().custom(objectId).allow(null, ''),
  status: Joi.string().valid('active', 'inactive'),
};

const createStyleCode = {
  body: Joi.object().keys(baseFields),
};

const getStyleCodes = {
  query: Joi.object().keys({
    styleCode: Joi.string(),
    eanCode: Joi.string(),
    brand: Joi.string(),
    pack: Joi.string(),
    status: Joi.string().valid('active', 'inactive'),
    search: Joi.string(),
    sortBy: Joi.string(),
    limit: Joi.number().integer(),
    page: Joi.number().integer(),
  }),
};

const getStyleCode = {
  params: Joi.object().keys({
    styleCodeId: Joi.string().custom(objectId),
  }),
};

const updateStyleCode = {
  params: Joi.object().keys({
    styleCodeId: Joi.required().custom(objectId),
  }),
  body: Joi.object()
    .keys({
      styleCode: Joi.string().trim(),
      eanCode: Joi.string().trim().allow(''),
      mrp: Joi.number().min(0).allow(null, ''),
      brand: Joi.string().trim().allow(''),
      pack: Joi.string().trim().allow(''),
      bundleQty: Joi.number().integer().min(1),
      cartonQty: Joi.number().integer().min(1),
      packingBundleQty: Joi.number().integer().min(60).max(120),
      linkedItem: Joi.string().custom(objectId).allow(null, ''),
      status: Joi.string().valid('active', 'inactive'),
    })
    .min(1),
};

const deleteStyleCode = {
  params: Joi.object().keys({
    styleCodeId: Joi.string().custom(objectId),
  }),
};

const bulkImportStyleCodes = {
  body: Joi.object().keys({
    styleCodes: Joi.array()
      .items(
        Joi.object().keys({
          styleCode: Joi.string().trim().required(),
          eanCode: Joi.string().trim().allow(''),
          mrp: Joi.number().min(0).allow(null, ''),
          brand: Joi.string().trim().allow(''),
          pack: Joi.string().trim().allow(''),
          bundleQty: Joi.number().integer().min(1),
          cartonQty: Joi.number().integer().min(1),
          packingBundleQty: Joi.number().integer().min(60).max(120),
          status: Joi.string().valid('active', 'inactive').default('active'),
        })
      )
      .min(1)
      .max(10000)
      .required(),
    batchSize: Joi.number().integer().min(1).max(500).default(50),
  }),
};

const bulkSyncStyleCodes = {
  body: bulkImportStyleCodes.body,
};

const bulkImportBom = {
  body: Joi.object().keys({
    items: Joi.array()
      .items(
        Joi.object().keys({
          styleCodeId: Joi.string().custom(objectId).required(),
          bom: Joi.array()
            .items(
              Joi.object().keys({
                rawMaterial: Joi.string().custom(objectId).required(),
                quantity: Joi.number().min(0).required(),
              })
            )
            .min(1)
            .required(),
        })
      )
      .min(1)
      .max(1000)
      .required(),
    batchSize: Joi.number().integer().min(1).max(100).default(50),
  }),
};

export default {
  createStyleCode,
  getStyleCodes,
  getStyleCode,
  updateStyleCode,
  deleteStyleCode,
  bulkImportStyleCodes,
  bulkSyncStyleCodes,
  bulkImportBom,
};
