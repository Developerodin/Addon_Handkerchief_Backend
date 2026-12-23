import httpStatus from 'http-status';
import mongoose from 'mongoose';
import StyleCode from '../models/styleCode.model.js';
import RawMaterial from '../models/rawMaterial.model.js';
import ApiError from '../utils/ApiError.js';

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Find an existing style code, ignoring case and surrounding spaces.
 * @param {string} styleCode
 * @param {string} [excludeId]
 * @returns {Promise<Object|null>}
 */
const findExistingStyleCode = async (styleCode, excludeId) => {
  const code = String(styleCode || '').trim();
  if (!code) return null;
  const filter = {
    styleCode: { $regex: `^\\s*${escapeRegex(code)}\\s*$`, $options: 'i' },
  };
  if (excludeId) filter._id = { $ne: excludeId };
  return StyleCode.findOne(filter).select('_id styleCode').lean();
};

/**
 * Reject a style code that is already stored.
 * @param {string} styleCode
 * @param {string} [excludeId]
 * @returns {Promise<void>}
 */
const assertUniqueStyleCode = async (styleCode, excludeId) => {
  const existing = await findExistingStyleCode(styleCode, excludeId);
  if (existing) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Style code "${String(styleCode).trim()}" already exists`);
  }
};

/**
 * True when a Mongo duplicate-key error is for styleCode.
 * @param {Error & { code?: number }} error
 * @returns {boolean}
 */
const isDuplicateStyleCodeError = (error) =>
  error?.code === 11000 && String(error?.message || '').includes('styleCode');

/**
 * Create a style code record
 * @param {Object} body
 * @returns {Promise<StyleCode>}
 */
export const createStyleCode = async (body) => {
  await assertUniqueStyleCode(body.styleCode);
  try {
    return await StyleCode.create({ ...body, styleCode: String(body.styleCode || '').trim() });
  } catch (error) {
    if (isDuplicateStyleCodeError(error)) {
      throw new ApiError(httpStatus.BAD_REQUEST, `Style code "${String(body.styleCode).trim()}" already exists`);
    }
    throw error;
  }
};

/**
 * Query style codes with optional fuzzy filters and search
 * @param {Object} filter
 * @param {Object} options
 * @param {string} [search]
 * @returns {Promise<QueryResult>}
 */
export const queryStyleCodes = async (filter, options, search) => {
  const query = {};
  const regexMatchFields = ['styleCode', 'eanCode', 'brand', 'pack'];
  const orConditions = [];

  regexMatchFields.forEach((field) => {
    if (filter?.[field]) {
      orConditions.push({ [field]: new RegExp(escapeRegex(filter[field]), 'i') });
    }
  });

  if (search && typeof search === 'string' && search.trim()) {
    const searchRegex = new RegExp(escapeRegex(search.trim()), 'i');
    orConditions.push(
      { styleCode: searchRegex },
      { eanCode: searchRegex },
      { brand: searchRegex },
      { pack: searchRegex }
    );
  }

  if (orConditions.length === 1) {
    Object.assign(query, orConditions[0]);
  } else if (orConditions.length > 1) {
    query.$or = orConditions;
  }

  if (filter?.status) {
    query.status = filter.status;
  }

  return StyleCode.paginate(query, options);
};

/**
 * Get style code by id
 * @param {ObjectId} id
 * @returns {Promise<StyleCode>}
 */
export const getStyleCodeById = async (id) =>
  StyleCode.findById(id).populate('bom.rawMaterial');

/**
 * Update style code by id
 * @param {ObjectId} styleCodeId
 * @param {Object} updateBody
 * @returns {Promise<StyleCode>}
 */
export const updateStyleCodeById = async (styleCodeId, updateBody) => {
  const styleCode = await getStyleCodeById(styleCodeId);
  if (!styleCode) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Style code not found');
  }

  if (updateBody.styleCode) {
    updateBody.styleCode = String(updateBody.styleCode).trim();
    await assertUniqueStyleCode(updateBody.styleCode, styleCodeId);
  }
  Object.assign(styleCode, updateBody);
  try {
    await styleCode.save();
  } catch (error) {
    if (isDuplicateStyleCodeError(error)) {
      throw new ApiError(httpStatus.BAD_REQUEST, `Style code "${styleCode.styleCode}" already exists`);
    }
    throw error;
  }
  return styleCode;
};

/**
 * Delete style code by id
 * @param {ObjectId} styleCodeId
 * @returns {Promise<StyleCode>}
 */
export const deleteStyleCodeById = async (styleCodeId) => {
  const styleCode = await getStyleCodeById(styleCodeId);
  if (!styleCode) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Style code not found');
  }
  await styleCode.deleteOne();
  return styleCode;
};

/**
 * Bulk import style codes. Existing or repeated style codes are rejected.
 * @param {Array} styleCodes
 * @param {number} batchSize
 * @returns {Promise<Object>}
 */
export const bulkImportStyleCodes = async (styleCodes, batchSize = 50) => {
  const results = {
    total: styleCodes.length,
    created: 0,
    updated: 0,
    failed: 0,
    errors: [],
    processingTime: 0,
  };

  const startTime = Date.now();

  if (!Array.isArray(styleCodes) || styleCodes.length === 0) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'styleCodes array is required');
  }

  const seenInFile = new Set();

  for (let i = 0; i < styleCodes.length; i += batchSize) {
    const batch = styleCodes.slice(i, i + batchSize);
    const operations = batch.map(async (item, idx) => {
      const globalIndex = i + idx;
      try {
        const payload = {
          styleCode: item.styleCode?.trim(),
          eanCode: item.eanCode?.trim() || '',
          mrp: item.mrp === '' || item.mrp === undefined || item.mrp === null ? null : Number(item.mrp),
          brand: item.brand?.trim() || undefined,
          pack: item.pack?.trim() || undefined,
          status: item.status === 'inactive' ? 'inactive' : 'active',
        };

        if (!payload.styleCode) {
          throw new Error('styleCode is required');
        }
        if (payload.mrp !== null && Number.isNaN(payload.mrp)) {
          throw new Error('mrp must be a number');
        }

        const key = payload.styleCode.toLowerCase();
        if (seenInFile.has(key)) {
          throw new Error(`Style code "${payload.styleCode}" is repeated in this import`);
        }
        seenInFile.add(key);

        await assertUniqueStyleCode(payload.styleCode);
        try {
          await StyleCode.create(payload);
        } catch (error) {
          if (isDuplicateStyleCodeError(error)) {
            throw new Error(`Style code "${payload.styleCode}" already exists`);
          }
          throw error;
        }
        results.created += 1;
      } catch (error) {
        results.failed += 1;
        results.errors.push({
          index: globalIndex,
          styleCode: item.styleCode,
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
 * Bulk sync style codes from import: upsert rows like bulk import, then remove any document
 * whose styleCode is not among successfully imported rows (Excel is the source of truth).
 * Deletion runs only if at least one row imported successfully (avoids wiping DB on total failure).
 * @param {Array} styleCodes
 * @param {number} batchSize
 * @returns {Promise<Object>}
 */
export const bulkSyncStyleCodes = async (styleCodes, batchSize = 50) => {
  const results = {
    total: styleCodes.length,
    created: 0,
    updated: 0,
    failed: 0,
    deleted: 0,
    errors: [],
    processingTime: 0,
  };

  const startTime = Date.now();
  const keptStyleCodes = new Set();

  if (!Array.isArray(styleCodes) || styleCodes.length === 0) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'styleCodes array is required');
  }

  for (let i = 0; i < styleCodes.length; i += batchSize) {
    const batch = styleCodes.slice(i, i + batchSize);
    const operations = batch.map(async (item, idx) => {
      const globalIndex = i + idx;
      try {
        const payload = {
          styleCode: item.styleCode?.trim(),
          eanCode: item.eanCode?.trim() || '',
          mrp: item.mrp === '' || item.mrp === undefined || item.mrp === null ? null : Number(item.mrp),
          brand: item.brand?.trim() || undefined,
          pack: item.pack?.trim() || undefined,
          status: item.status === 'inactive' ? 'inactive' : 'active',
        };

        if (!payload.styleCode) {
          throw new Error('styleCode is required');
        }
        if (payload.mrp !== null && Number.isNaN(payload.mrp)) {
          throw new Error('mrp must be a number');
        }

        const existing = await StyleCode.findOne({ styleCode: payload.styleCode }).lean();
        if (existing) {
          await StyleCode.updateOne({ _id: existing._id }, { $set: payload });
          results.updated += 1;
        } else {
          await StyleCode.create(payload);
          results.created += 1;
        }
        keptStyleCodes.add(payload.styleCode);
      } catch (error) {
        results.failed += 1;
        results.errors.push({
          index: globalIndex,
          styleCode: item.styleCode,
          error: error.message,
        });
      }
    });

    await Promise.all(operations);
  }

  if (keptStyleCodes.size > 0) {
    const deleteResult = await StyleCode.deleteMany({
      styleCode: { $nin: [...keptStyleCodes] },
    });
    results.deleted = deleteResult.deletedCount ?? 0;
  }

  results.processingTime = Date.now() - startTime;
  return results;
};

/**
 * Bulk import BOM for style codes
 * @param {Array} items - [{ styleCodeId, bom: [{ rawMaterial, quantity }] }]
 * @param {number} batchSize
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
        const styleCode = await StyleCode.findById(item.styleCodeId);
        if (!styleCode) {
          throw new Error('Style code not found');
        }

        const rawMaterialIds = item.bom.map((b) => b.rawMaterial);
        const existingRawMaterials = await RawMaterial.find({ _id: { $in: rawMaterialIds } }).select('_id').lean();
        const validIds = new Set(existingRawMaterials.map((r) => String(r._id)));
        const invalidIds = rawMaterialIds.filter((id) => !validIds.has(String(id)));
        if (invalidIds.length > 0) {
          throw new Error(`Invalid raw material IDs: ${invalidIds.join(', ')}`);
        }

        const bomPayload = item.bom.map((b) => ({
          rawMaterial: new mongoose.Types.ObjectId(b.rawMaterial),
          quantity: Number(b.quantity),
        }));

        await StyleCode.updateOne({ _id: item.styleCodeId }, { $set: { bom: bomPayload } });
        results.updated += 1;
      } catch (error) {
        results.failed += 1;
        results.errors.push({
          index: globalIndex,
          styleCodeId: item.styleCodeId,
          error: error.message,
        });
      }
    });

    await Promise.all(operations);
  }

  results.processingTime = Date.now() - startTime;
  return results;
};
