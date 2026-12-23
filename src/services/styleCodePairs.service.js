import httpStatus from 'http-status';
import mongoose from 'mongoose';
import StyleCodePairs from '../models/styleCodePairs.model.js';
import StyleCode from '../models/styleCode.model.js';
import RawMaterial from '../models/rawMaterial.model.js';
import ApiError from '../utils/ApiError.js';

/**
 * Escape special regex characters in a user-provided string.
 * @param {string} value
 * @returns {string}
 */
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Reject a pair style code that is already stored, ignoring case.
 * @param {string} pairStyleCode
 * @param {string} [excludeId]
 * @returns {Promise<void>}
 */
const assertUniquePairStyleCode = async (pairStyleCode, excludeId) => {
  const code = String(pairStyleCode || '').trim();
  if (!code) return;
  const filter = {
    pairStyleCode: { $regex: `^\\s*${escapeRegex(code)}\\s*$`, $options: 'i' },
  };
  if (excludeId) filter._id = { $ne: excludeId };
  const existing = await StyleCodePairs.findOne(filter).select('_id pairStyleCode').lean();
  if (existing) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Pair style code "${code}" already exists`);
  }
};

/**
 * True when a Mongo duplicate-key error is for pairStyleCode.
 * @param {Error & { code?: number }} error
 * @returns {boolean}
 */
const isDuplicatePairStyleCodeError = (error) =>
  error?.code === 11000 && String(error?.message || '').includes('pairStyleCode');

/**
 * Create a style code pairs record.
 * @param {Object} body
 * @returns {Promise<import('../models/styleCodePairs.model.js').default>}
 */
export const createStyleCodePairs = async (body) => {
  await assertUniquePairStyleCode(body.pairStyleCode);
  try {
    const doc = await StyleCodePairs.create({ ...body, pairStyleCode: String(body.pairStyleCode || '').trim() });
    return doc.populate(['styleCodes', 'bom.rawMaterial']);
  } catch (error) {
    if (isDuplicatePairStyleCodeError(error)) {
      throw new ApiError(httpStatus.BAD_REQUEST, `Pair style code "${String(body.pairStyleCode).trim()}" already exists`);
    }
    throw error;
  }
};

/**
 * Query style code pairs with optional filters and search.
 * @param {Object} filter
 * @param {Object} options
 * @param {string} [search]
 * @returns {Promise<Object>}
 */
export const queryStyleCodePairs = async (filter, options, search) => {
  const query = {};
  const regexMatchFields = ['pairStyleCode', 'eanCode'];
  const orConditions = [];

  regexMatchFields.forEach((field) => {
    if (filter?.[field]) {
      orConditions.push({ [field]: new RegExp(escapeRegex(filter[field]), 'i') });
    }
  });

  if (search && typeof search === 'string' && search.trim()) {
    const searchRegex = new RegExp(escapeRegex(search.trim()), 'i');
    orConditions.push({ pairStyleCode: searchRegex }, { eanCode: searchRegex });
  }

  if (orConditions.length === 1) {
    Object.assign(query, orConditions[0]);
  } else if (orConditions.length > 1) {
    query.$or = orConditions;
  }

  if (filter?.status) {
    query.status = filter.status;
  }

  const paginateOptions = { ...options, populate: 'styleCodes,bom.rawMaterial' };
  return StyleCodePairs.paginate(query, paginateOptions);
};

/**
 * Get style code pairs by id.
 * @param {string} id
 * @returns {Promise<import('../models/styleCodePairs.model.js').default|null>}
 */
export const getStyleCodePairsById = async (id) =>
  StyleCodePairs.findById(id).populate('styleCodes').populate('bom.rawMaterial');

/**
 * Update style code pairs by id.
 * @param {string} styleCodePairsId
 * @param {Object} updateBody
 * @returns {Promise<import('../models/styleCodePairs.model.js').default>}
 */
export const updateStyleCodePairsById = async (styleCodePairsId, updateBody) => {
  const doc = await StyleCodePairs.findById(styleCodePairsId);
  if (!doc) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Style code pairs not found');
  }

  if (updateBody.pairStyleCode) {
    updateBody.pairStyleCode = String(updateBody.pairStyleCode).trim();
    await assertUniquePairStyleCode(updateBody.pairStyleCode, styleCodePairsId);
  }

  Object.assign(doc, updateBody);
  try {
    await doc.save();
  } catch (error) {
    if (isDuplicatePairStyleCodeError(error)) {
      throw new ApiError(httpStatus.BAD_REQUEST, `Pair style code "${doc.pairStyleCode}" already exists`);
    }
    throw error;
  }
  return doc.populate('styleCodes').populate('bom.rawMaterial');
};

/**
 * Delete style code pairs by id.
 * @param {string} styleCodePairsId
 * @returns {Promise<import('../models/styleCodePairs.model.js').default>}
 */
export const deleteStyleCodePairsById = async (styleCodePairsId) => {
  const doc = await StyleCodePairs.findById(styleCodePairsId);
  if (!doc) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Style code pairs not found');
  }
  await doc.deleteOne();
  return doc;
};

/**
 * Bulk import style code pairs (create or update by pairStyleCode).
 * @param {Array} items
 * @param {number} [batchSize=50]
 * @returns {Promise<Object>}
 */
export const bulkImportStyleCodePairs = async (items, batchSize = 50) => {
  const results = {
    total: items.length,
    created: 0,
    updated: 0,
    failed: 0,
    errors: [],
    processingTime: 0,
  };

  const startTime = Date.now();

  const seenInFile = new Set();

  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    const operations = batch.map(async (item, idx) => {
      const globalIndex = i + idx;
      try {
        const payload = {
          pairStyleCode: item.pairStyleCode?.trim(),
          eanCode: item.eanCode?.trim() || '',
          mrp: item.mrp === '' || item.mrp === undefined || item.mrp === null ? null : Number(item.mrp),
          pack: item.pack === '' || item.pack === undefined || item.pack === null ? null : Number(item.pack),
          status: item.status === 'inactive' ? 'inactive' : 'active',
          styleCodes: Array.isArray(item.styleCodes) ? item.styleCodes : [],
        };

        if (!payload.pairStyleCode) {
          throw new Error('pairStyleCode is required');
        }
        if (payload.mrp !== null && Number.isNaN(payload.mrp)) {
          throw new Error('mrp must be a number');
        }
        if (payload.pack !== null && Number.isNaN(payload.pack)) {
          throw new Error('pack must be a number');
        }

        // Only touch BOM when the import row explicitly includes it — avoid wiping on upsert.
        const hasBomField = Object.prototype.hasOwnProperty.call(item, 'bom') && Array.isArray(item.bom);
        if (hasBomField) {
          if (item.bom.length > 0) {
            const rawMaterialIds = item.bom.map((b) => b.rawMaterial);
            const existingRawMaterials = await RawMaterial.find({ _id: { $in: rawMaterialIds } })
              .select('_id')
              .lean();
            const validIds = new Set(existingRawMaterials.map((r) => String(r._id)));
            const invalidIds = rawMaterialIds.filter((id) => !validIds.has(String(id)));
            if (invalidIds.length > 0) {
              throw new Error(`Invalid raw material IDs: ${invalidIds.join(', ')}`);
            }
          }
          payload.bom = item.bom.map((b) => ({
            rawMaterial: new mongoose.Types.ObjectId(b.rawMaterial),
            quantity: Number(b.quantity),
          }));
        }

        if (payload.styleCodes.length > 0) {
          const isObjectId = (v) => /^[a-fA-F0-9]{24}$/.test(v);
          if (isObjectId(payload.styleCodes[0])) {
            payload.styleCodes = payload.styleCodes.map((id) => new mongoose.Types.ObjectId(id));
          } else {
            const uniqueCodes = [...new Set(payload.styleCodes)];
            const styleCodeDocs = await StyleCode.find({ styleCode: { $in: uniqueCodes } })
              .select('_id styleCode')
              .lean();
            const codeToIdMap = new Map(styleCodeDocs.map((d) => [d.styleCode, d._id]));
            const missingCodes = uniqueCodes.filter((code) => !codeToIdMap.has(code));
            if (missingCodes.length > 0) {
              throw new Error(`Invalid style codes not found: ${missingCodes.join(', ')}`);
            }
            payload.styleCodes = payload.styleCodes.map((code) => codeToIdMap.get(code));
          }
        }

        const key = payload.pairStyleCode.toLowerCase();
        if (seenInFile.has(key)) {
          throw new Error(`Pair style code "${payload.pairStyleCode}" is repeated in this import`);
        }
        seenInFile.add(key);

        await assertUniquePairStyleCode(payload.pairStyleCode);
        if (!hasBomField) payload.bom = [];
        try {
          await StyleCodePairs.create(payload);
        } catch (error) {
          if (isDuplicatePairStyleCodeError(error)) {
            throw new Error(`Pair style code "${payload.pairStyleCode}" already exists`);
          }
          throw error;
        }
        results.created += 1;
      } catch (error) {
        results.failed += 1;
        results.errors.push({
          index: globalIndex,
          pairStyleCode: item.pairStyleCode,
          error: error.message,
        });
      }
    });

    await Promise.all(operations);
  }

  results.processingTime = Date.now() - startTime;
  return results;
};

/**
 * Bulk import BOM for style code pairs by ID.
 * @param {Array<{styleCodePairsId: string, bom: Array}>} items
 * @param {number} [batchSize=50]
 * @returns {Promise<Object>}
 */
export const bulkImportBom = async (items, batchSize = 50) => {
  const results = {
    total: items.length,
    updated: 0,
    failed: 0,
    errors: [],
    processingTime: 0,
  };

  const startTime = Date.now();

  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    const operations = batch.map(async (item, idx) => {
      const globalIndex = i + idx;
      try {
        const doc = await StyleCodePairs.findById(item.styleCodePairsId);
        if (!doc) {
          throw new Error('Style code pairs not found');
        }

        const rawMaterialIds = item.bom.map((b) => b.rawMaterial);
        const existingRawMaterials = await RawMaterial.find({ _id: { $in: rawMaterialIds } })
          .select('_id')
          .lean();
        const validIds = new Set(existingRawMaterials.map((r) => String(r._id)));
        const invalidIds = rawMaterialIds.filter((id) => !validIds.has(String(id)));
        if (invalidIds.length > 0) {
          throw new Error(`Invalid raw material IDs: ${invalidIds.join(', ')}`);
        }

        const bomPayload = item.bom.map((b) => ({
          rawMaterial: new mongoose.Types.ObjectId(b.rawMaterial),
          quantity: Number(b.quantity),
        }));

        await StyleCodePairs.updateOne({ _id: item.styleCodePairsId }, { $set: { bom: bomPayload } });
        results.updated += 1;
      } catch (error) {
        results.failed += 1;
        results.errors.push({
          index: globalIndex,
          styleCodePairsId: item.styleCodePairsId,
          error: error.message,
        });
      }
    });

    await Promise.all(operations);
  }

  results.processingTime = Date.now() - startTime;
  return results;
};
