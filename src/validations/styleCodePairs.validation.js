import Joi from 'joi';
import { objectId } from './custom.validation.js';

const bomItemSchema = Joi.object().keys({
  rawMaterial: Joi.string().custom(objectId).required(),
  quantity: Joi.number().min(0).required(),
});

export const createStyleCodePairs = {
  body: Joi.object().keys({
    pairStyleCode: Joi.string().trim().required(),
    eanCode: Joi.string().trim().allow(''),
    mrp: Joi.number().min(0).allow(null, ''),
    pack: Joi.number().integer().min(1).allow(null, ''),
    status: Joi.string().valid('active', 'inactive'),
    styleCodes: Joi.array().items(Joi.string().custom(objectId)),
    bom: Joi.array().items(bomItemSchema),
  }),
};

export const getStyleCodePairsList = {
  query: Joi.object().keys({
    pairStyleCode: Joi.string(),
    eanCode: Joi.string(),
    status: Joi.string().valid('active', 'inactive'),
    search: Joi.string(),
    sortBy: Joi.string(),
    limit: Joi.number().integer().min(1).max(100),
    page: Joi.number().integer().min(1),
  }),
};

export const getStyleCodePairs = {
  params: Joi.object().keys({
    styleCodePairsId: Joi.string().custom(objectId).required(),
  }),
};

export const updateStyleCodePairs = {
  params: Joi.object().keys({
    styleCodePairsId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object()
    .keys({
      pairStyleCode: Joi.string().trim(),
      eanCode: Joi.string().trim().allow(''),
      mrp: Joi.number().min(0).allow(null, ''),
      pack: Joi.number().integer().min(1).allow(null, ''),
      status: Joi.string().valid('active', 'inactive'),
      styleCodes: Joi.array().items(Joi.string().custom(objectId)),
      bom: Joi.array().items(bomItemSchema),
    })
    .min(1),
};

export const deleteStyleCodePairs = {
  params: Joi.object().keys({
    styleCodePairsId: Joi.string().custom(objectId).required(),
  }),
};

export const bulkImportStyleCodePairs = {
  body: Joi.object().keys({
    items: Joi.array()
      .items(
        Joi.object().keys({
          pairStyleCode: Joi.string().trim().required(),
          eanCode: Joi.string().trim().allow(''),
          mrp: Joi.number().min(0).allow(null, ''),
          pack: Joi.number().integer().min(1).allow(null, ''),
          status: Joi.string().valid('active', 'inactive'),
          styleCodes: Joi.array().items(Joi.string()),
          bom: Joi.array().items(bomItemSchema),
        })
      )
      .min(1)
      .max(1000)
      .required(),
    batchSize: Joi.number().integer().min(1).max(100).default(50),
  }),
};

export const bulkImportBom = {
  body: Joi.object().keys({
    items: Joi.array()
      .items(
        Joi.object().keys({
          styleCodePairsId: Joi.string().custom(objectId).required(),
          bom: Joi.array().items(bomItemSchema).min(1).required(),
        })
      )
      .min(1)
      .max(1000)
      .required(),
    batchSize: Joi.number().integer().min(1).max(100).default(50),
  }),
};
