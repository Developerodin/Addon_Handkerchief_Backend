import httpStatus from 'http-status';
import mongoose from 'mongoose';
import Product from '../models/product.model.js';
import StyleCode from '../models/styleCode.model.js';
import ApiError from '../utils/ApiError.js';
import { publishItemDefinition } from './catalogPublish.service.js';
import { loadProcessMasters, resolveItemProcesses } from './itemProcessRoutes.js';
import { resolveItemStyleSorts, styleSortsFromExcel } from './itemStyleSort.service.js';

const MATERIAL_ROLES = new Set(['sewing-thread', 'embroidery-thread', 'packing']);

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Pull a Mongo id string out of a raw id, populated doc, or { id/_id } object.
 * @param {unknown} value
 * @returns {string}
 */
const toObjectIdString = (value) => {
  if (value == null || value === '') return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  if (typeof value === 'object') {
    const asString = typeof value.toString === 'function' ? String(value) : '';
    if (/^[a-fA-F0-9]{24}$/.test(asString)) return asString;
    const nested = value._id != null && value._id !== value ? value._id : value.id != null && value.id !== value ? value.id : null;
    if (nested == null) return '';
    if (typeof nested === 'string' || typeof nested === 'number') return String(nested).trim();
    const nestedString = typeof nested.toString === 'function' ? String(nested) : '';
    return /^[a-fA-F0-9]{24}$/.test(nestedString) ? nestedString : '';
  }
  return '';
};

const normalizeProductionType = (value) => {
  if (value === 'embroidery') return 'embroidery';
  if (value === 'sticker') return 'sticker';
  if (value === 'outsourced') return 'outsourced';
  if (value === 'internal') return 'normal';
  if (value === 'normal') return 'normal';
  return 'normal';
};

/**
 * Accept only 3 or 4 pieces per cut. Empty means leave the model default.
 * @param {number|string|undefined|null} value
 * @returns {3|4|undefined}
 */
const normalizePiecesPerCut = (value) => {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  if (parsed !== 3 && parsed !== 4) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'piecesPerCut must be 3 or 4');
  }
  return parsed;
};

/**
 * Metres of fabric per finished piece from pieces yielded by one metre.
 * @param {number} piecesPerMeter
 * @returns {number}
 */
const metresFromPiecesPerMeter = (piecesPerMeter) => {
  if (!Number.isFinite(piecesPerMeter) || piecesPerMeter <= 0) return 0;
  return Number((1 / piecesPerMeter).toFixed(6));
};

/**
 * Optional non-negative number. Missing or blank stays undefined.
 * @param {unknown} value
 * @returns {number|undefined}
 */
const optionalNonNegative = (value) => {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : parseFloat(String(value));
  if (!Number.isFinite(parsed)) return undefined;
  return parsed < 0 ? 0 : parsed;
};

/**
 * Normalize fabric BOM lines. piecesPerMeter above zero overwrites quantity (metres per piece).
 * @param {Array<Object>|undefined} bom
 * @returns {Array<Object>}
 */
const mapBomItems = (bom) =>
  (Array.isArray(bom) ? bom : [])
    .map((item) => {
      const normalizedId = toObjectIdString(
        item?.fabricCatalogId || item?.fabricCatalog || item?.yarnCatalogId || item?.yarnCatalog
      );
      if (!normalizedId || !mongoose.Types.ObjectId.isValid(normalizedId)) return null;
      const quantity = item?.quantity;
      const parsedQty = typeof quantity === 'number' ? quantity : quantity !== undefined ? parseFloat(quantity) || 0 : 0;
      const unitCost =
        typeof item?.unitCost === 'number' ? item.unitCost : item?.unitCost !== undefined ? parseFloat(item.unitCost) || 0 : 0;
      const bomLineId = item?.bomLineId ? String(item.bomLineId).trim() : new mongoose.Types.ObjectId().toString();
      const piecesPerMeter = optionalNonNegative(item?.piecesPerMeter);
      const sizeLabel = item?.sizeLabel != null ? String(item.sizeLabel).trim() : '';
      const uom = item?.uom != null && String(item.uom).trim() ? String(item.uom).trim() : 'CM';
      const storedPieces = piecesPerMeter !== undefined && piecesPerMeter > 0 ? piecesPerMeter : undefined;
      return {
        fabricCatalogId: normalizedId,
        fabricName: item?.fabricName || item?.yarnName || '',
        quantity: storedPieces ? metresFromPiecesPerMeter(storedPieces) : parsedQty < 0 ? 0 : parsedQty,
        ...(storedPieces ? { piecesPerMeter: storedPieces } : {}),
        sizeLabel,
        uom,
        unitCost: unitCost < 0 ? 0 : unitCost,
        bomLineId,
      };
    })
    .filter(Boolean);

/**
 * Keep packaging-line role. Unknown roles become packing.
 * Each line gets a stable bomLineId so versioning can tell two packing rows apart.
 * @param {Array<Object>|undefined} lines
 * @returns {Array<{rawMaterialId: string, quantity: number, unitCost: number, materialRole: string, bomLineId: string}>}
 */
const mapRawMaterialItems = (lines) =>
  (Array.isArray(lines) ? lines : [])
    .map((item) => {
      const normalizedId = toObjectIdString(item?.rawMaterialId || item?.rawMaterial);
      if (!normalizedId || !mongoose.Types.ObjectId.isValid(normalizedId)) return null;
      const quantity = item?.quantity;
      const parsedQty = typeof quantity === 'number' ? quantity : quantity !== undefined ? parseFloat(quantity) || 0 : 0;
      const unitCost =
        typeof item?.unitCost === 'number' ? item.unitCost : item?.unitCost !== undefined ? parseFloat(item.unitCost) || 0 : 0;
      const materialRole = MATERIAL_ROLES.has(item?.materialRole) ? item.materialRole : 'packing';
      const bomLineId = item?.bomLineId ? String(item.bomLineId).trim() : new mongoose.Types.ObjectId().toString();
      return {
        rawMaterialId: normalizedId,
        quantity: parsedQty < 0 ? 0 : parsedQty,
        unitCost: unitCost < 0 ? 0 : unitCost,
        materialRole,
        bomLineId,
      };
    })
    .filter(Boolean);

const normalizeStyleCodeIds = (styleCodeIds) => {
  if (!Array.isArray(styleCodeIds)) {
    return [];
  }
  const uniqueIds = new Set();
  styleCodeIds.forEach((id) => {
    const normalized = String(id || '').trim();
    if (normalized) {
      uniqueIds.add(normalized);
    }
  });
  return Array.from(uniqueIds);
};

/** Extract ObjectId from cell value (e.g. "168 6990090b7cd417242c5e848f" → "6990090b7cd417242c5e848f") */
const extractObjectId = (value) => {
  if (!value) return '';
  const str = String(value).trim();
  const match = str.match(/[a-fA-F0-9]{24}/);
  return match ? match[0] : str;
};

const normalizeStyleCodeIdsForExcel = (ids) => {
  const uniqueIds = new Set();
  (ids || []).forEach((id) => {
    const extracted = extractObjectId(id);
    if (extracted && mongoose.Types.ObjectId.isValid(extracted)) uniqueIds.add(extracted);
  });
  return Array.from(uniqueIds);
};

const STANDARD_PRODUCT_KEYS = new Set([
  'id', 'name', 'softwareCode', 'internalCode', 'articleName', 'vendorCode', 'vendorName', 'factoryCode', 'knittingCode',
  'materialCode', 'hsnCode', 'gst',
  'piecesPerCut',
  'Factory Code', 'Knitting Code', 'Material Code', 'Article Name', 'Vendor Code', 'Vendor Name',
  'HSN Code', 'GST', 'Pieces per Cut', 'Production Type',
  'factory_code', 'knitting_code', 'material_code',
  'styleCodes', 'styleCodeSorts', 'styleCodeId1', 'styleCodeId2', 'styleCodeId3', 'styleCodeId4', 'styleCodeId5',
  'styleCodeId6', 'styleCodeId7', 'styleCodeId8', 'styleCodeId9', 'styleCodeId10',
  'description', 'category', 'image', 'attributes', 'bom', 'processes', 'rawMaterials',
  'productionType', 'status',
]);

const collectStyleCodeIdsForExcel = (productData) => {
  const ids = [];
  if (Array.isArray(productData.styleCodes)) productData.styleCodes.forEach((id) => ids.push(id));
  Object.keys(productData || {})
    .map((key) => {
      const match = key.match(/^styleCodeId(\d+)$/i);
      return match ? Number(match[1]) : 0;
    })
    .filter((n) => n > 0)
    .sort((a, b) => a - b)
    .forEach((n) => {
      const val = productData[`styleCodeId${n}`];
      if (val !== undefined && val !== null && String(val).trim() !== '') ids.push(val);
    });
  return normalizeStyleCodeIdsForExcel(ids);
};

/** Treat Excel "na", "N/A", "n/a" as empty - return trimmed value or empty string */
const normalizeExcelValue = (val) => {
  if (val === undefined || val === null) return '';
  const s = String(val).trim().toLowerCase();
  if (s === '' || s === 'na' || s === 'n/a') return '';
  return String(val).trim();
};

/** Needles - only this header is accepted and stored in attributes (same as PATCH edit API) */
const NEEDLES_KEY = 'Needles';

/**
 * Reads a material code from an Excel row or API payload.
 * Accepts materialCode, "Material Code", and material_code.
 * @param {Object} productData
 * @returns {string|null} Trimmed code, or null when the field was not sent
 */
const readMaterialCode = (productData) => {
  if (!productData || typeof productData !== 'object') return null;
  const direct = productData.materialCode ?? productData['Material Code'] ?? productData.material_code;
  if (direct === undefined || direct === null) return null;
  return normalizeExcelValue(direct);
};

/**
 * Normalizes an optional product name. Blank values are stored as an empty string.
 * @param {unknown} value
 * @returns {string}
 */
const normalizeOptionalName = (value) => (value == null ? '' : String(value).trim());

/**
 * Normalizes an optional factory code. Blank values are stored as an empty string.
 * @param {unknown} value
 * @returns {string}
 */
const normalizeOptionalFactoryCode = (value) => (value == null ? '' : String(value).trim());

/**
 * Requires a non-empty material code.
 * @param {unknown} value
 * @returns {string} Trimmed material code
 */
const requireMaterialCode = (value) => {
  const materialCode = value == null ? '' : String(value).trim();
  if (!materialCode) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Material Code is required');
  }
  return materialCode;
};

/**
 * Escapes a material code for use in a regular expression.
 * @param {string} value
 * @returns {string}
 */
const escapeMaterialCode = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Rejects a material code that already belongs to another item.
 * Comparison is case-insensitive.
 * @param {string} materialCode
 * @param {string} [excludeId] - Item id that is allowed to keep this code
 * @returns {Promise<void>}
 */
const assertUniqueMaterialCode = async (materialCode, excludeId) => {
  const code = materialCode == null ? '' : String(materialCode).trim();
  if (!code) return;
  const filter = {
    materialCode: { $regex: `^\\s*${escapeMaterialCode(code)}\\s*$`, $options: 'i' },
  };
  if (excludeId) filter._id = { $ne: excludeId };
  const existing = await Product.findOne(filter).select('_id materialCode').lean();
  if (existing) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Material Code "${code}" already exists`);
  }
};

/**
 * True when a Mongo duplicate-key error is for materialCode.
 * @param {Error & { code?: number }} error
 * @returns {boolean}
 */
const isDuplicateMaterialCodeError = (error) =>
  error?.code === 11000 && String(error?.message || '').includes('materialCode');

/**
 * Rejects repeated material codes inside one bulk request.
 * @param {Array<Object>} products
 * @returns {Map<number, string>} Row index -> error message
 */
const duplicateMaterialCodesInRequest = (products) => {
  const seen = new Map();
  const errors = new Map();
  products.forEach((product, index) => {
    const code = readMaterialCode(product);
    if (!code) return;
    const key = code.toLowerCase();
    if (seen.has(key)) {
      errors.set(index, `Material Code "${code}" is repeated in this import`);
    } else {
      seen.set(key, index);
    }
  });
  return errors;
};

const getNeedlesValue = (productData) => {
  const v = productData[NEEDLES_KEY] ?? productData.attributes?.[NEEDLES_KEY];
  if (v !== undefined && v !== null && String(v).trim() !== '') return normalizeExcelValue(v);
  return null;
};

const collectAttributesForExcel = (productData) => {
  const attrs = {};
  if (productData.attributes && typeof productData.attributes === 'object') {
    Object.entries(productData.attributes).forEach(([k, v]) => {
      if (!k) return;
      const key = String(k).trim();
      if (key === NEEDLES_KEY || key.toLowerCase() === 'material code') return;
      if (v !== undefined && v !== null && String(v).trim() !== '') attrs[key] = String(v).trim();
    });
  }
  const needlesVal = getNeedlesValue(productData);
  if (needlesVal !== null) attrs[NEEDLES_KEY] = needlesVal;
  Object.entries(productData).forEach(([k, v]) => {
    if (!STANDARD_PRODUCT_KEYS.has(k) && !/^styleCode(Id|Sort)\d+$/i.test(k) && k !== NEEDLES_KEY && v !== undefined && v !== null && String(v).trim() !== '') {
      attrs[String(k).trim()] = String(v).trim();
    }
  });
  return attrs;
};

/**
 * Order this item's style-code ids by that item's own sort numbers.
 * @param {Array} styleCodeIds
 * @param {Array} requestedSorts
 * @param {Array} existingSorts
 * @returns {{ styleCodes: string[], styleCodeSorts: Array }}
 */
const orderItemStyleCodes = (styleCodeIds, requestedSorts, existingSorts) =>
  resolveItemStyleSorts(styleCodeIds, requestedSorts, existingSorts);

const ensureValidStyleCodes = async (styleCodeIds, requestedSorts = [], existingSorts = []) => {
  const normalizedIds = normalizeStyleCodeIds(styleCodeIds);
  if (normalizedIds.length === 0) {
    return { styleCodes: [], styleCodeSorts: [] };
  }

  const invalidId = normalizedIds.find((id) => !mongoose.Types.ObjectId.isValid(id));
  if (invalidId) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Invalid style code id: ${invalidId}`);
  }

  const count = await StyleCode.countDocuments({ _id: { $in: normalizedIds } });
  if (count !== normalizedIds.length) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'One or more style codes do not exist');
  }

  return orderItemStyleCodes(normalizedIds, requestedSorts, existingSorts);
};

/**
 * Create a product
 * @param {Object} productBody
 * @returns {Promise<Product>}
 */
export const createProduct = async (productBody) => {
  const softwareCode =
    productBody.softwareCode != null && String(productBody.softwareCode).trim()
      ? String(productBody.softwareCode).trim()
      : undefined;
  if (softwareCode && (await Product.findOne({ softwareCode }))) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Software code already taken');
  }
  const itemStyles = await ensureValidStyleCodes(productBody.styleCodes, productBody.styleCodeSorts);
  const piecesPerCut = normalizePiecesPerCut(productBody.piecesPerCut);
  const materialCode = requireMaterialCode(readMaterialCode(productBody) ?? productBody.materialCode);
  await assertUniqueMaterialCode(materialCode);
  const payload = {
    ...productBody,
    styleCodes: itemStyles.styleCodes,
    styleCodeSorts: itemStyles.styleCodeSorts,
    productionType: normalizeProductionType(productBody.productionType),
    name: normalizeOptionalName(productBody.name),
    vendorName: productBody.vendorName != null ? String(productBody.vendorName).trim() : '',
    factoryCode: normalizeOptionalFactoryCode(productBody.factoryCode),
    materialCode,
    ...(piecesPerCut !== undefined ? { piecesPerCut } : {}),
  };
  // Blank softwareCode must be omitted — the unique index treats ""/null as a real key.
  if (softwareCode) payload.softwareCode = softwareCode;
  else delete payload.softwareCode;
  if (Array.isArray(productBody.bom)) {
    payload.bom = mapBomItems(productBody.bom);
  }
  if (Array.isArray(productBody.rawMaterials)) {
    payload.rawMaterials = mapRawMaterialItems(productBody.rawMaterials);
  }
  payload.processes = resolveItemProcesses({
    masters: await loadProcessMasters(),
    productionType: payload.productionType,
    incoming: productBody.processes,
    isCreate: true,
  });
  let created;
  try {
    created = await Product.create(payload);
  } catch (error) {
    if (error?.code === 11000 && String(error?.message || '').includes('softwareCode')) {
      throw new ApiError(httpStatus.BAD_REQUEST, 'Software code already taken');
    }
    if (isDuplicateMaterialCodeError(error)) {
      throw new ApiError(httpStatus.BAD_REQUEST, `Material Code "${materialCode}" already exists`);
    }
    throw error;
  }
  await publishItemDefinition(created, productBody.actorId);
  return created;
};

/**
 * Query for products
 * @param {Object} filter - Mongo filter
 * @param {Object} options - Query options
 * @param {string} [options.sortBy] - Sort option in the format: sortField:(desc|asc)
 * @param {number} [options.limit] - Maximum number of results per page (default = 10)
 * @param {number} [options.page] - Current page (default = 1)
 * @param {string} [options.populate] - Populate options
 * @param {string} [search] - Search term to filter across multiple fields
 * @returns {Promise<QueryResult>}
 */
export const queryProducts = async (filter, options, search) => {
  try {
    // Additional validation and debugging
    console.log('Service received filter:', filter);
    console.log('Service received options:', options);
    console.log('Service received search:', search);
    
    const queryOptions = options || {};

    // Ensure filter is a valid object
    const safeFilter = filter && typeof filter === 'object' ? { ...filter } : {};

    if (safeFilter._id) {
      console.warn('Removing _id from filter to prevent ObjectId casting issues');
      delete safeFilter._id;
    }

    // Extract style-code-related filters for lookup in StyleCode collection
    const styleCodeFilter = safeFilter.styleCode;
    const eanCodeFilter = safeFilter.eanCode;
    const brandFilter = safeFilter.brand;
    const packFilter = safeFilter.pack;
    delete safeFilter.styleCode;
    delete safeFilter.eanCode;
    delete safeFilter.brand;
    delete safeFilter.pack;

    const andConditions = [];
    if (Object.keys(safeFilter).length > 0) {
      andConditions.push(safeFilter);
    }

    // Apply direct style filters via StyleCode lookup
    const styleCodeConditions = [];
    if (styleCodeFilter) {
      styleCodeConditions.push({ styleCode: new RegExp(escapeRegex(styleCodeFilter), 'i') });
    }
    if (eanCodeFilter) {
      styleCodeConditions.push({ eanCode: new RegExp(escapeRegex(eanCodeFilter), 'i') });
    }
    if (brandFilter) {
      styleCodeConditions.push({ brand: new RegExp(escapeRegex(brandFilter), 'i') });
    }
    if (packFilter) {
      styleCodeConditions.push({ pack: new RegExp(escapeRegex(packFilter), 'i') });
    }

    if (styleCodeConditions.length > 0) {
      const styleQuery = styleCodeConditions.length === 1 ? styleCodeConditions[0] : { $and: styleCodeConditions };
      const matchingStyleCodes = await StyleCode.find(styleQuery).select('_id').lean();
      const matchingStyleIds = matchingStyleCodes.map((doc) => doc._id);

      if (matchingStyleIds.length === 0) {
        return Product.paginate({ styleCodes: { $in: [] } }, queryOptions);
      }
      andConditions.push({ styleCodes: { $in: matchingStyleIds } });
    }

    // Handle search parameter - search across product fields + style code master
    if (search && typeof search === 'string' && search.trim()) {
      const term = search.trim();
      const escaped = escapeRegex(term);
      const containsRegex = new RegExp(escaped, 'i');
      // Code-like tokens: prefer prefix match so factory/material indexes can help at 10k+
      const isCodeLike = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,48}$/.test(term);
      const codeRegex = isCodeLike ? new RegExp(`^${escaped}`, 'i') : containsRegex;
      const productSearchFields = [
        { name: containsRegex },
        { softwareCode: codeRegex },
        { internalCode: codeRegex },
        { vendorCode: codeRegex },
        { factoryCode: codeRegex },
        { knittingCode: codeRegex },
        { materialCode: codeRegex },
        { description: containsRegex },
      ];

      const matchingStyleCodes = await StyleCode.find({
        $or: [
          { styleCode: containsRegex },
          { eanCode: codeRegex },
          { brand: containsRegex },
          { pack: containsRegex },
        ],
      })
        .select('_id')
        .limit(200)
        .lean();

      const searchStyleIds = matchingStyleCodes.map((doc) => doc._id);
      const searchOr = [...productSearchFields];
      if (searchStyleIds.length > 0) {
        searchOr.push({ styleCodes: { $in: searchStyleIds } });
      }

      if (searchOr.length > 0) {
        andConditions.push({ $or: searchOr });
      }
    }

    let finalFilter = {};
    if (andConditions.length === 1) {
      finalFilter = andConditions[0];
    } else if (andConditions.length > 1) {
      finalFilter = { $and: andConditions };
    }

    // Default populate category; `populate=none` skips (lightweight pickers)
    const populateRaw = queryOptions.populate;
    if (populateRaw === 'none' || populateRaw === '') {
      delete queryOptions.populate;
    } else if (!populateRaw) {
      queryOptions.populate = 'category';
    } else {
      const segments = new Set(String(populateRaw).split(',').map((entry) => entry.trim()).filter(Boolean));
      segments.add('category');
      // intentionally skip forcing styleCodes to avoid casting legacy embedded objects
      queryOptions.populate = Array.from(segments).join(',');
    }
    
    const products = await Product.paginate(finalFilter, queryOptions);
    return products;
  } catch (error) {
    // Handle ObjectId casting errors
    if (error.name === 'CastError' && error.kind === 'ObjectId') {
      throw new ApiError(
        httpStatus.BAD_REQUEST, 
        `Invalid ID format: ${error.value}. Please provide a valid 24-character hexadecimal ID.`
      );
    }
    // Re-throw other errors
    throw error;
  }
};

/**
 * Get product by id
 * @param {ObjectId} id
 * @returns {Promise<Product>}
 */
export const getProductById = async (id) => {
  return Product.findById(id)
    .populate('category', 'name')
    .populate('bom.fabricCatalogId', 'name fabricSortNo fabricTypeName colourName gsm rate')
    .populate('rawMaterials.rawMaterialId', 'name type rate unit')
    .populate('processes.processId', 'name type department');
};

/**
 * Get products by array of factoryCodes. Returns full product docs with all attributes.
 * @param {string[]} factoryCodes - Array of factory codes
 * @returns {Promise<Product[]>}
 */
export const getProductsByFactoryCodes = async (factoryCodes) => {
  if (!Array.isArray(factoryCodes) || factoryCodes.length === 0) {
    return [];
  }
  const trimmed = factoryCodes.map((c) => String(c || '').trim()).filter(Boolean);
  if (trimmed.length === 0) return [];

  const filter = {
    $or: trimmed.map((c) => ({ factoryCode: new RegExp(`^${escapeRegex(c)}$`, 'i') })),
  };

  const products = await Product.find(filter)
    .populate('category', 'name')
    .populate('bom.fabricCatalogId', 'name fabricSortNo fabricTypeName colourName gsm rate')
    .populate('rawMaterials.rawMaterialId', 'name type rate unit')
    .populate('processes.processId', 'name type department')
    .populate('styleCodes')
    .lean();

  return products;
};

/**
 * Get product by factoryCode or internalCode
 * @param {string} factoryCode - Factory code (optional)
 * @param {string} internalCode - Internal code (optional)
 * @returns {Promise<Product|null>}
 */
export const getProductByCode = async (factoryCode, internalCode) => {
  const filter = {};
  
  // Handle factoryCode - case-insensitive exact match with trimmed value
  if (factoryCode) {
    const trimmedCode = String(factoryCode).trim();
    if (trimmedCode) {
      // Use case-insensitive regex for exact match
      filter.factoryCode = { $regex: new RegExp(`^${trimmedCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
    }
  }
  
  // Handle internalCode - case-insensitive exact match with trimmed value
  if (internalCode) {
    const trimmedCode = String(internalCode).trim();
    if (trimmedCode) {
      // Use case-insensitive regex for exact match
      filter.internalCode = { $regex: new RegExp(`^${trimmedCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
    }
  }
  
  if (!factoryCode && !internalCode) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Either factoryCode or internalCode must be provided');
  }
  
  if (Object.keys(filter).length === 0) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Valid factoryCode or internalCode must be provided');
  }
  
  console.log('Searching product with filter:', JSON.stringify(filter));
  
  const product = await Product.findOne(filter)
    .populate('category', 'name')
    .populate('styleCodes')
    .populate('bom.fabricCatalogId', 'name fabricSortNo fabricTypeName colourName gsm rate')
    .populate('rawMaterials.rawMaterialId', 'name type rate unit')
    .populate('processes.processId', 'name type department');
  
  if (!product) {
    console.log('Product not found with filter:', JSON.stringify(filter));
  }
  
  return product;
};

/**
 * Update product by id
 * @param {ObjectId} productId
 * @param {Object} updateBody
 * @returns {Promise<Product>}
 */
export const updateProductById = async (productId, updateBody) => {
  // Load without populate. Saving a document that still has populated refs
  // (category / bom.fabricCatalogId / rawMaterials / processes) CastErrors and
  // production masks that as a generic 500 Internal Server Error.
  const product = await Product.findById(productId);
  if (!product) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Product not found');
  }
  if (updateBody.softwareCode !== undefined) {
    const softwareCode =
      updateBody.softwareCode != null && String(updateBody.softwareCode).trim()
        ? String(updateBody.softwareCode).trim()
        : '';
    if (softwareCode && (await Product.findOne({ softwareCode, _id: { $ne: productId } }))) {
      throw new ApiError(httpStatus.BAD_REQUEST, 'Software code already taken');
    }
  }
  let itemStyles;
  if (updateBody.styleCodes) {
    itemStyles = await ensureValidStyleCodes(updateBody.styleCodes, updateBody.styleCodeSorts, product.styleCodeSorts);
  }
  const updatePayload = {
    ...updateBody,
    ...(itemStyles ? { styleCodes: itemStyles.styleCodes, styleCodeSorts: itemStyles.styleCodeSorts } : {}),
  };
  if (updatePayload.softwareCode !== undefined) {
    const softwareCode =
      updatePayload.softwareCode != null && String(updatePayload.softwareCode).trim()
        ? String(updatePayload.softwareCode).trim()
        : '';
    if (softwareCode) updatePayload.softwareCode = softwareCode;
    else {
      delete updatePayload.softwareCode;
      product.softwareCode = undefined;
      product.set('softwareCode', undefined);
    }
  }
  if (updatePayload.productionType !== undefined) {
    updatePayload.productionType = normalizeProductionType(updatePayload.productionType);
  }
  const nextProcesses = resolveItemProcesses({
    masters: await loadProcessMasters(),
    productionType: updatePayload.productionType !== undefined ? updatePayload.productionType : product.productionType,
    incoming: updatePayload.processes,
    existing: product.processes,
    previousType: product.productionType,
    isCreate: false,
  });
  if (nextProcesses) updatePayload.processes = nextProcesses;
  if (updatePayload.piecesPerCut !== undefined) {
    const piecesPerCut = normalizePiecesPerCut(updatePayload.piecesPerCut);
    if (piecesPerCut !== undefined) updatePayload.piecesPerCut = piecesPerCut;
  }
  if (updatePayload.name !== undefined) {
    updatePayload.name = normalizeOptionalName(updatePayload.name);
  }
  if (updatePayload.factoryCode !== undefined) {
    updatePayload.factoryCode = normalizeOptionalFactoryCode(updatePayload.factoryCode);
  }
  if (updatePayload.vendorName !== undefined) {
    updatePayload.vendorName = String(updatePayload.vendorName).trim();
  }
  if (updatePayload.materialCode !== undefined) {
    updatePayload.materialCode = requireMaterialCode(updatePayload.materialCode);
    await assertUniqueMaterialCode(updatePayload.materialCode, product._id);
  }
  if (Array.isArray(updatePayload.bom)) {
    updatePayload.bom = mapBomItems(updatePayload.bom);
  }
  if (Array.isArray(updatePayload.rawMaterials)) {
    updatePayload.rawMaterials = mapRawMaterialItems(updatePayload.rawMaterials);
  }

  // Merge attributes instead of replacing the whole object, so missing keys (e.g. Needles) are preserved
  if (updatePayload.attributes && typeof updatePayload.attributes === 'object' && !Array.isArray(updatePayload.attributes)) {
    const incomingAttributes = updatePayload.attributes;
    delete updatePayload.attributes;

    if (product.attributes instanceof Map) {
      Object.entries(incomingAttributes).forEach(([key, value]) => {
        product.attributes.set(key, value);
      });
    } else {
      if (!product.attributes || typeof product.attributes !== 'object') {
        product.attributes = {};
      }
      Object.entries(incomingAttributes).forEach(([key, value]) => {
        product.attributes[key] = value;
      });
    }
  }

  Object.assign(product, updatePayload);
  try {
    await product.save();
  } catch (error) {
    if (error?.code === 11000 && String(error?.message || '').includes('softwareCode')) {
      throw new ApiError(httpStatus.BAD_REQUEST, 'Software code already taken');
    }
    if (isDuplicateMaterialCodeError(error)) {
      throw new ApiError(httpStatus.BAD_REQUEST, `Material Code "${product.materialCode}" already exists`);
    }
    throw error;
  }
  await publishItemDefinition(product, updateBody.actorId);
  return product;
};

/**
 * Delete product by id
 * @param {ObjectId} productId
 * @returns {Promise<Product>}
 */
export const deleteProductById = async (productId) => {
  const product = await getProductById(productId);
  if (!product) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Product not found');
  }
  await product.deleteOne();
  return product;
};

/**
 * Bulk import products with batch processing
 * @param {Array} products - Array of product objects
 * @param {number} batchSize - Number of products to process in each batch
 * @returns {Promise<Object>} - Results of the bulk import operation
 */
export const bulkImportProducts = async (products, batchSize = 50) => {
  const results = {
    total: products.length,
    created: 0,
    updated: 0,
    failed: 0,
    errors: [],
    processingTime: 0,
  };

  const startTime = Date.now();

  try {
    // Validate input size
    if (products.length > 10000) {
      throw new Error('Maximum 10000 products allowed per request');
    }

    const styleCodeIdSet = new Set();
    products.forEach((product) => {
      // Collect from both styleCodes array and styleCodeId1-10 (Excel columns)
      collectStyleCodeIdsForExcel(product).forEach((id) => styleCodeIdSet.add(id));
      if (Array.isArray(product.styleCodes)) {
        product.styleCodes.forEach((id) => {
          const normalized = String(id || '').trim();
          if (normalized) styleCodeIdSet.add(normalized);
        });
      }
    });

    const allStyleCodeIds = Array.from(styleCodeIdSet);

    let existingStyleCodeIdSet = new Set();
    if (allStyleCodeIds.length > 0) {
      const invalidStyleCodeId = allStyleCodeIds.find((id) => !mongoose.Types.ObjectId.isValid(id));
      if (invalidStyleCodeId) {
        throw new Error(`Invalid style code id: ${invalidStyleCodeId}`);
      }

      const existingStyleCodes = await StyleCode.find({ _id: { $in: allStyleCodeIds } }).select('_id').lean();
      existingStyleCodeIdSet = new Set(existingStyleCodes.map((doc) => String(doc._id)));
    }

    // Estimate memory usage (rough calculation)
    const estimatedMemoryMB = (products.length * 1000) / (1024 * 1024); // ~1KB per product
    if (estimatedMemoryMB > 100) {
      console.warn(`Large bulk import detected: ${estimatedMemoryMB.toFixed(2)} MB estimated memory usage`);
    }

    const repeatedMaterialCodes = duplicateMaterialCodesInRequest(products);
    const processMasters = await loadProcessMasters();

    // Process products in batches
    for (let i = 0; i < products.length; i += batchSize) {
      const batch = products.slice(i, i + batchSize);
      const batchStartTime = Date.now();
      
      try {
        // Process each product in the current batch
        const batchPromises = batch.map(async (productData, batchIndex) => {
          const globalIndex = i + batchIndex;
          
          try {
            if (repeatedMaterialCodes.has(globalIndex)) {
              throw new Error(repeatedMaterialCodes.get(globalIndex));
            }
            const hasId = productData.id && productData.id.trim() !== '';
            console.log(`[bulkImport] Row ${globalIndex + 1}: hasId=${hasId} id=${productData.id || 'n/a'} name="${productData.name || ''}" keys=${Object.keys(productData).filter((k) => productData[k] !== undefined && productData[k] !== '').join(', ')}`);

            const collectedStyleCodes = (() => {
              const fromExcel = collectStyleCodeIdsForExcel(productData);
              return fromExcel.length > 0 ? fromExcel : normalizeStyleCodeIds(productData.styleCodes);
            })();
            if (collectedStyleCodes.length > 0) {
              const missingStyleCode = collectedStyleCodes.find((id) => !existingStyleCodeIdSet.has(String(id)));
              if (missingStyleCode) {
                throw new Error(`Style code not found: ${missingStyleCode}`);
              }
            }
            const existingForStyles = hasId ? await Product.findById(productData.id).select('styleCodeSorts').lean() : null;
            const itemStyles = orderItemStyleCodes(
              collectedStyleCodes,
              styleSortsFromExcel(productData, collectedStyleCodes),
              existingForStyles?.styleCodeSorts || []
            );
            const normalizedStyleCodes = itemStyles.styleCodes;

            if (hasId) {
              // UPDATE: only set fields provided in Excel; preserve existing attributes, bom, processes if not provided
              const existingProduct = await Product.findById(productData.id).lean();
              if (!existingProduct) {
                throw new Error(`Product with ID ${productData.id} not found`);
              }

              const $set = {};
              if (productData.name !== undefined && productData.name !== null && String(productData.name).trim() !== '')
                $set.name = normalizeOptionalName(productData.name);
              if (normalizedStyleCodes.length > 0) {
                $set.styleCodes = normalizedStyleCodes;
                $set.styleCodeSorts = itemStyles.styleCodeSorts;
              }
              if (productData.internalCode !== undefined) $set.internalCode = productData.internalCode?.trim() ?? '';
              if (productData.articleName !== undefined) $set.articleName = productData.articleName?.trim() ?? '';
              if (productData.vendorCode !== undefined) $set.vendorCode = productData.vendorCode?.trim() ?? '';
              if (productData.vendorName !== undefined) $set.vendorName = String(productData.vendorName).trim();
              if (productData.piecesPerCut !== undefined) {
                const piecesPerCut = normalizePiecesPerCut(productData.piecesPerCut);
                if (piecesPerCut !== undefined) $set.piecesPerCut = piecesPerCut;
              }
              if (productData.factoryCode !== undefined) $set.factoryCode = normalizeOptionalFactoryCode(productData.factoryCode);
              if (productData.knittingCode !== undefined) $set.knittingCode = productData.knittingCode?.trim() ?? '';
              const importedMaterialCode = readMaterialCode(productData);
              if (importedMaterialCode) {
                await assertUniqueMaterialCode(importedMaterialCode, productData.id);
                $set.materialCode = importedMaterialCode;
              }
              if (productData.hsnCode !== undefined) $set.hsnCode = productData.hsnCode?.trim() ?? '';
              if (productData.gst !== undefined) $set.gst = productData.gst?.trim() ?? '';
              if (productData.description !== undefined) $set.description = productData.description?.trim() ?? '';
              if (productData.category !== undefined) $set.category = productData.category || null;
              const softwareCodeVal = productData.softwareCode?.trim() ?? '';
              if (softwareCodeVal) $set.softwareCode = softwareCodeVal;
              if (productData.productionType !== undefined) {
                $set.productionType = normalizeProductionType(productData.productionType);
              }
              if (productData.status !== undefined) $set.status = productData.status || 'active';

              const collectedAttributes = collectAttributesForExcel(productData);
              if (Object.keys(collectedAttributes).length > 0) {
                Object.entries(collectedAttributes).forEach(([k, v]) => {
                  $set[`attributes.${k}`] = v;
                });
                console.log(`[bulkImport] Update id=${productData.id}: setting attributes from Excel: ${Object.keys(collectedAttributes).join(', ')}`);
              }
              // Only set bom/processes/rawMaterials if explicitly provided in Excel; otherwise leave existing values
              if (Array.isArray(productData.bom) && productData.bom.length > 0) {
                const bomMapped = mapBomItems(productData.bom);
                if (bomMapped.length > 0) $set.bom = bomMapped;
              }
              const importedProcesses = Array.isArray(productData.processes)
                ? productData.processes
                    .map((item) => {
                      const processId = item?.processId || item?.process || item?._id || item?.id;
                      const normalizedId = processId ? String(processId).trim() : '';
                      if (!normalizedId || !mongoose.Types.ObjectId.isValid(normalizedId)) return null;
                      return { processId: normalizedId };
                    })
                    .filter(Boolean)
                : undefined;
              const nextImportedProcesses = resolveItemProcesses({
                masters: processMasters,
                productionType: $set.productionType || existingProduct.productionType,
                incoming: importedProcesses,
                existing: existingProduct.processes,
                previousType: existingProduct.productionType,
                isCreate: false,
              });
              if (nextImportedProcesses) $set.processes = nextImportedProcesses;
              if (Array.isArray(productData.rawMaterials)) {
                $set.rawMaterials = mapRawMaterialItems(productData.rawMaterials);
              }

              if ($set.softwareCode && $set.softwareCode !== existingProduct.softwareCode) {
                const duplicateCheck = await Product.findOne({ softwareCode: $set.softwareCode, _id: { $ne: productData.id } }).lean();
                if (duplicateCheck) {
                  throw new Error(`Software code ${$set.softwareCode} already exists`);
                }
              }
              if (Object.keys($set).length === 0) {
                console.log(`[bulkImport] Update id=${productData.id}: no fields to update, skipping`);
              } else {
                console.log(`[bulkImport] Update id=${productData.id} name="${productData.name || existingProduct.name}": $set keys=${Object.keys($set).join(', ')} (preserving existing bom/processes/attributes if not in Excel)`);
                await Product.updateOne({ _id: productData.id }, { $set });
                results.updated++;
              }
            } else {
              // CREATE: full document with defaults for bom/processes/attributes
              const createName = normalizeOptionalName(productData.name);
              const createMaterialCode = readMaterialCode(productData) || '';
              if (!createMaterialCode) {
                throw new Error('Material Code is required for new products');
              }
              await assertUniqueMaterialCode(createMaterialCode);
              const piecesPerCut = normalizePiecesPerCut(productData.piecesPerCut);
            const processedData = {
              name: createName,
              styleCodes: normalizedStyleCodes,
              styleCodeSorts: itemStyles.styleCodeSorts,
                internalCode: productData.internalCode?.trim() || '',
                articleName: productData.articleName?.trim() || '',
                vendorCode: productData.vendorCode?.trim() || '',
                vendorName: productData.vendorName != null ? String(productData.vendorName).trim() : '',
                ...(piecesPerCut !== undefined ? { piecesPerCut } : {}),
                factoryCode: normalizeOptionalFactoryCode(productData.factoryCode),
                knittingCode: productData.knittingCode?.trim() || '',
                materialCode: createMaterialCode,
                hsnCode: productData.hsnCode?.trim() || '',
                gst: productData.gst?.trim() || '',
                description: (productData.description != null && String(productData.description).trim() !== '')
                  ? String(productData.description).trim()
                  : '',
                category: productData.category || null,
                attributes: collectAttributesForExcel(productData),
                bom: mapBomItems(productData.bom),
                processes: resolveItemProcesses({
                  masters: processMasters,
                  productionType: normalizeProductionType(productData.productionType),
                  incoming: Array.isArray(productData.processes)
                    ? productData.processes
                        .map((item) => {
                          const processId = item?.processId || item?.process || item?._id || item?.id;
                          const normalizedId = processId ? String(processId).trim() : '';
                          if (!normalizedId || !mongoose.Types.ObjectId.isValid(normalizedId)) return null;
                          return { processId: normalizedId };
                        })
                        .filter(Boolean)
                    : undefined,
                  isCreate: true,
                }),
                rawMaterials: mapRawMaterialItems(productData.rawMaterials),
                productionType: normalizeProductionType(productData.productionType),
                status: 'active',
              };

              const timestamp = Date.now().toString(36);
              const random = Math.random().toString(36).substring(2, 7);
              processedData.softwareCode = productData.softwareCode?.trim() || `PRD-${timestamp}-${random}`.toUpperCase();

              if (await Product.findOne({ softwareCode: processedData.softwareCode }).lean()) {
                throw new Error(`Software code ${processedData.softwareCode} already exists`);
              }
              console.log(`[bulkImport] Create: name="${processedData.name}" softwareCode=${processedData.softwareCode}`);
              await Product.create(processedData);
              results.created++;
            }
          } catch (error) {
            results.failed++;
            results.errors.push({
              index: globalIndex,
              productName: productData.name || `Product ${globalIndex + 1}`,
              error: isDuplicateMaterialCodeError(error)
                ? `Material Code "${readMaterialCode(productData)}" already exists`
                : error.message,
            });
          }
        });

        // Wait for all products in the current batch to complete
        await Promise.all(batchPromises);
        
        const batchTime = Date.now() - batchStartTime;
        console.log(`Batch ${Math.floor(i / batchSize) + 1} completed in ${batchTime}ms (${batch.length} products)`);
        
        // Add a small delay between batches to prevent overwhelming the system
        if (i + batchSize < products.length) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      } catch (error) {
        // If batch processing fails, add all remaining products as failed
        const remainingProducts = products.slice(i);
        remainingProducts.forEach((productData, index) => {
          results.failed++;
          results.errors.push({
            index: i + index,
            productName: productData.name || `Product ${i + index + 1}`,
            error: 'Batch processing failed',
          });
        });
        break;
      }
    }

    results.processingTime = Date.now() - startTime;
    console.log(`Bulk import completed in ${results.processingTime}ms: ${results.created} created, ${results.updated} updated, ${results.failed} failed`);

  } catch (error) {
    results.processingTime = Date.now() - startTime;
    throw new ApiError(httpStatus.BAD_REQUEST, error.message);
  }

  return results;
};

/**
 * Bulk upsert products (Excel-friendly): partial updates, styleCodeId1-10, dynamic attributes
 * POST /v1/products/bulk-upsert - Use this for Excel import (update only provided fields)
 * @param {Array} products - Array of product objects from Excel JSON
 * @param {number} batchSize - Batch size
 * @returns {Promise<Object>} - Results
 */
export const bulkUpsertProducts = async (products, batchSize = 50) => {
  const results = {
    total: products.length,
    created: 0,
    updated: 0,
    failed: 0,
    errors: [],
    processingTime: 0,
    productsUpdated: [],
    productsCreated: [],
  };
  const startTime = Date.now();
  console.log(`[bulkUpsert] Starting: ${products.length} products, batchSize=${batchSize}`);

  try {
    if (products.length > 10000) throw new Error('Maximum 10000 products allowed per request');

    const styleCodeIdSet = new Set();
    products.forEach((p) => collectStyleCodeIdsForExcel(p).forEach((id) => styleCodeIdSet.add(id)));
    const allStyleCodeIds = Array.from(styleCodeIdSet);

    let existingStyleCodeIdSet = new Set();
    if (allStyleCodeIds.length > 0) {
      const invalid = allStyleCodeIds.find((id) => !mongoose.Types.ObjectId.isValid(id));
      if (invalid) throw new Error(`Invalid style code id: ${invalid}`);
      const existing = await StyleCode.find({ _id: { $in: allStyleCodeIds } }).select('_id').lean();
      existingStyleCodeIdSet = new Set(existing.map((doc) => String(doc._id)));
    }
    console.log(`[bulkUpsert] Validated ${allStyleCodeIds.length} unique style code IDs`);
    const repeatedMaterialCodes = duplicateMaterialCodesInRequest(products);
    const processMasters = await loadProcessMasters();

    for (let i = 0; i < products.length; i += batchSize) {
      const batch = products.slice(i, i + batchSize);
      const batchNum = Math.floor(i / batchSize) + 1;
      console.log(`[bulkUpsert] Processing batch ${batchNum} (rows ${i + 1}-${Math.min(i + batchSize, products.length)})`);
      const batchPromises = batch.map(async (productData, batchIndex) => {
        const globalIndex = i + batchIndex;
        try {
          if (repeatedMaterialCodes.has(globalIndex)) {
            throw new Error(repeatedMaterialCodes.get(globalIndex));
          }
          const hasId = productData.id !== undefined && productData.id !== null && String(productData.id).trim() !== '';
          const collectedStyleCodes = collectStyleCodeIdsForExcel(productData);
          if (collectedStyleCodes.length > 0) {
            const missing = collectedStyleCodes.find((id) => !existingStyleCodeIdSet.has(String(id)));
            if (missing) throw new Error(`Style code not found: ${missing}`);
          }
          const existingForStyles = hasId
            ? await Product.findById(productData.id).select('styleCodeSorts').lean()
            : readMaterialCode(productData)
              ? await Product.findOne({ materialCode: readMaterialCode(productData) }).select('styleCodeSorts').lean()
              : null;
          const itemStyles = orderItemStyleCodes(
            collectedStyleCodes,
            styleSortsFromExcel(productData, collectedStyleCodes),
            existingForStyles?.styleCodeSorts || []
          );
          const normalizedStyleCodes = itemStyles.styleCodes;

          const collectedAttributes = collectAttributesForExcel(productData);
          const hasProvidedAttributes = Object.keys(collectedAttributes).length > 0;

          if (hasId) {
            const existingProduct = await Product.findById(productData.id).lean();
            if (!existingProduct) throw new Error(`Product with ID ${productData.id} not found`);

            const $set = {};
            const knittingCodeRaw = productData.knittingCode ?? productData['Knitting Code'] ?? productData.knitting_code;
            const factoryCodeRaw = productData.factoryCode ?? productData['Factory Code'] ?? productData.factory_code;
            const hasKnittingCode = knittingCodeRaw !== undefined && knittingCodeRaw !== null;
            const hasFactoryCode = factoryCodeRaw !== undefined && factoryCodeRaw !== null;
            if (productData.name !== undefined && productData.name !== null && String(productData.name).trim() !== '')
              $set.name = String(productData.name).trim();
            if (hasKnittingCode) $set.knittingCode = normalizeExcelValue(knittingCodeRaw);
            if (hasFactoryCode) $set.factoryCode = normalizeExcelValue(factoryCodeRaw);
            const upsertMaterialCode = readMaterialCode(productData);
            if (upsertMaterialCode) {
              await assertUniqueMaterialCode(upsertMaterialCode, productData.id);
              $set.materialCode = upsertMaterialCode;
            }
            if (normalizedStyleCodes.length > 0) {
              $set.styleCodes = normalizedStyleCodes;
              $set.styleCodeSorts = itemStyles.styleCodeSorts;
            }
            if (hasProvidedAttributes) {
              Object.entries(collectedAttributes).forEach(([k, v]) => {
                $set[`attributes.${k}`] = v;
              });
              if (collectedAttributes.Needles) {
                console.log(`[bulkUpsert] Setting Needles=${collectedAttributes.Needles} for product id=${productData.id}`);
              }
            }
            if (productData.productionType !== undefined && productData.productionType !== null && String(productData.productionType).trim() !== '') {
              $set.productionType = normalizeProductionType(productData.productionType);
            }
            const upsertProcesses = resolveItemProcesses({
              masters: processMasters,
              productionType: $set.productionType || existingProduct.productionType,
              incoming: Array.isArray(productData.processes) ? productData.processes : undefined,
              existing: existingProduct.processes,
              previousType: existingProduct.productionType,
              isCreate: false,
            });
            if (upsertProcesses) $set.processes = upsertProcesses;
            if (Object.keys($set).length === 0) throw new Error('No valid fields to update');
            if ($set.softwareCode && $set.softwareCode !== existingProduct.softwareCode) {
              const dup = await Product.findOne({ softwareCode: $set.softwareCode, _id: { $ne: productData.id } }).lean();
              if (dup) throw new Error(`Software code ${$set.softwareCode} already exists`);
            }
            const updatedFields = Object.keys($set).map((k) =>
              k.startsWith('attributes.') ? `attributes.${k.split('.')[1]}` : k
            );
            await Product.updateOne({ _id: productData.id }, { $set });
            results.updated++;
            results.productsUpdated.push({
              id: productData.id,
              name: productData.name || existingProduct.name,
              updatedFields,
            });
            console.log(`[bulkUpsert] Updated product id=${productData.id} name="${productData.name || existingProduct.name}"`);
          } else {
            const name = normalizeOptionalName(productData.name);
            const description = (productData.description?.trim() ?? name).trim();
            const category = productData.category || null;
            const upsertCreateMaterialCode = readMaterialCode(productData) || '';
            if (!upsertCreateMaterialCode) throw new Error('Material Code is required for new products');
            await assertUniqueMaterialCode(upsertCreateMaterialCode);
            if (!category) throw new Error('Category is required for new products');
            let softwareCode = productData.softwareCode?.trim();
            if (!softwareCode) {
              softwareCode = `PRD-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 7)}`.toUpperCase();
            }
            if (await Product.findOne({ softwareCode }).lean()) throw new Error(`Software code ${softwareCode} already exists`);
            const knittingCodeVal = normalizeExcelValue(
              productData.knittingCode ?? productData['Knitting Code'] ?? productData.knitting_code ?? ''
            );
            const factoryCodeVal = normalizeExcelValue(
              productData.factoryCode ?? productData['Factory Code'] ?? productData.factory_code ?? ''
            );
            const processedData = {
              name,
              styleCodes: normalizedStyleCodes,
              styleCodeSorts: itemStyles.styleCodeSorts,
              internalCode: productData.internalCode?.trim() ?? '',
              vendorCode: productData.vendorCode?.trim() ?? '',
              factoryCode: factoryCodeVal,
              knittingCode: knittingCodeVal,
              materialCode: upsertCreateMaterialCode,
              description,
              category,
              softwareCode,
              attributes: collectedAttributes,
              bom: [],
              processes: resolveItemProcesses({
                masters: processMasters,
                productionType: normalizeProductionType(productData.productionType),
                incoming: Array.isArray(productData.processes) ? productData.processes : undefined,
                isCreate: true,
              }),
              rawMaterials: mapRawMaterialItems(productData.rawMaterials),
              productionType: normalizeProductionType(productData.productionType),
              status: 'active',
            };
            const createdProduct = await Product.create(processedData);
            results.created++;
            results.productsCreated.push({
              id: createdProduct._id,
              name,
              softwareCode: processedData.softwareCode,
            });
            console.log(`[bulkUpsert] Created product name="${name}" softwareCode=${processedData.softwareCode}`);
          }
          } catch (error) {
            const message = isDuplicateMaterialCodeError(error)
              ? `Material Code "${readMaterialCode(productData)}" already exists`
              : error.message;
            results.failed++;
            results.errors.push({ index: globalIndex, productName: productData.name || `Product ${globalIndex + 1}`, error: message });
            console.log(`[bulkUpsert] Failed row ${globalIndex + 1} name="${productData.name || `Product ${globalIndex + 1}`}": ${message}`);
        }
      });
      await Promise.all(batchPromises);
      if (i + batchSize < products.length) await new Promise((resolve) => setTimeout(resolve, 100));
    }

    results.processingTime = Date.now() - startTime;
    console.log(`[bulkUpsert] Completed in ${results.processingTime}ms: ${results.created} created, ${results.updated} updated, ${results.failed} failed`);
  } catch (error) {
    results.processingTime = Date.now() - startTime;
    console.error(`[bulkUpsert] Error: ${error.message}`);
    throw new ApiError(httpStatus.BAD_REQUEST, error.message);
  }
  return results;
};

/**
 * Bulk export products as JSON (for frontend to convert to Excel)
 * Supports same filters as queryProducts: filter, options, search
 * @param {Object} filter - Mongo filter
 * @param {Object} options - Query options (sortBy, limit, page)
 * @param {string} [search] - Search term
 * @returns {Promise<Object>} - { products, total }
 */
export const bulkExportProducts = async (filter, options = {}, search) => {
  const queryOptions = options || {};
  const safeFilter = filter && typeof filter === 'object' ? { ...filter } : {};
  if (safeFilter._id) delete safeFilter._id;

  const styleCodeFilter = safeFilter.styleCode;
  const eanCodeFilter = safeFilter.eanCode;
  const brandFilter = safeFilter.brand;
  const packFilter = safeFilter.pack;
  delete safeFilter.styleCode;
  delete safeFilter.eanCode;
  delete safeFilter.brand;
  delete safeFilter.pack;

  const andConditions = [];
  if (Object.keys(safeFilter).length > 0) andConditions.push(safeFilter);

  const styleCodeConditions = [];
  if (styleCodeFilter) styleCodeConditions.push({ styleCode: new RegExp(escapeRegex(styleCodeFilter), 'i') });
  if (eanCodeFilter) styleCodeConditions.push({ eanCode: new RegExp(escapeRegex(eanCodeFilter), 'i') });
  if (brandFilter) styleCodeConditions.push({ brand: new RegExp(escapeRegex(brandFilter), 'i') });
  if (packFilter) styleCodeConditions.push({ pack: new RegExp(escapeRegex(packFilter), 'i') });

  if (styleCodeConditions.length > 0) {
    const styleQuery = styleCodeConditions.length === 1 ? styleCodeConditions[0] : { $and: styleCodeConditions };
    const matchingStyleCodes = await StyleCode.find(styleQuery).select('_id').lean();
    const matchingStyleIds = matchingStyleCodes.map((doc) => doc._id);
    if (matchingStyleIds.length === 0) {
      return { products: [], total: 0 };
    }
    andConditions.push({ styleCodes: { $in: matchingStyleIds } });
  }

  if (search && typeof search === 'string' && search.trim()) {
    const searchRegex = new RegExp(escapeRegex(search.trim()), 'i');
    const productSearchFields = [
      { name: searchRegex },
      { softwareCode: searchRegex },
      { internalCode: searchRegex },
      { vendorCode: searchRegex },
      { factoryCode: searchRegex },
      { knittingCode: searchRegex },
      { materialCode: searchRegex },
      { description: searchRegex },
    ];
    const matchingStyleCodes = await StyleCode.find({
      $or: [
        { styleCode: searchRegex },
        { eanCode: searchRegex },
        { brand: searchRegex },
        { pack: searchRegex },
      ],
    })
      .select('_id')
      .lean();
    const searchStyleIds = matchingStyleCodes.map((doc) => doc._id);
    const searchOr = [...productSearchFields];
    if (searchStyleIds.length > 0) searchOr.push({ styleCodes: { $in: searchStyleIds } });
    if (searchOr.length > 0) andConditions.push({ $or: searchOr });
  }

  let finalFilter = {};
  if (andConditions.length === 1) finalFilter = andConditions[0];
  else if (andConditions.length > 1) finalFilter = { $and: andConditions };

  const limit = Math.min(Math.max(parseInt(queryOptions.limit, 10) || 10000, 1), 10000);
  const page = Math.max(parseInt(queryOptions.page, 10) || 1, 1);
  const sort = queryOptions.sortBy || 'createdAt:desc';
  const [sortField, sortOrder] = sort.split(':');
  const sortObj = { [sortField || 'createdAt']: sortOrder === 'asc' ? 1 : -1 };

  const [products, total] = await Promise.all([
    Product.find(finalFilter)
      .sort(sortObj)
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('category', 'name')
      .lean(),
    Product.countDocuments(finalFilter),
  ]);

  const exportRows = products.map((p) => {
    let rawAttrs = {};
    if (p.attributes) {
      rawAttrs = p.attributes instanceof Map ? Object.fromEntries(p.attributes) : (typeof p.attributes === 'object' ? p.attributes : {});
    }
    const needlesVal = rawAttrs.Needles ?? '';
    const materialCodeKey = Object.keys(rawAttrs).find((k) => k.toLowerCase() === 'material code');
    const legacyMaterialCode = materialCodeKey ? rawAttrs[materialCodeKey] : '';
    const attrsForColumns = { ...rawAttrs };
    delete attrsForColumns.Needles;
    if (materialCodeKey) delete attrsForColumns[materialCodeKey];
    const row = {
      id: p._id,
      name: p.name || '',
      softwareCode: p.softwareCode || '',
      internalCode: p.internalCode || '',
      vendorCode: normalizeExcelValue(p.vendorCode ?? ''),
      factoryCode: normalizeExcelValue(p.factoryCode ?? ''),
      knittingCode: normalizeExcelValue(p.knittingCode ?? ''),
      materialCode: normalizeExcelValue(p.materialCode ?? '') || normalizeExcelValue(legacyMaterialCode),
      description: p.description,
      category: p.category?.name || p.category,
      productionType: p.productionType,
      status: p.status,
      ...attrsForColumns,
      Needles: normalizeExcelValue(needlesVal),
    };
    const styleCodes = Array.isArray(p.styleCodes)
      ? p.styleCodes.map((s) => (s && typeof s === 'object' && s._id ? String(s._id) : s != null ? String(s) : ''))
      : [];
    styleCodes.forEach((id, idx) => {
      row[`styleCodeId${idx + 1}`] = id;
    });
    return row;
  });

  return { products: exportRows, total };
};

/**
 * All distinct StyleCode docs referenced by active products with this `vendorCode` (case-insensitive match on product.vendorCode).
 * @param {string} vendorCode
 * @returns {Promise<{ vendorCode: string, productCount: number, styleCodes: Array<{ id: string, styleCode: string, eanCode: string, brand: string, pack: string, mrp: number, status: string }> }>}
 */
export const getStyleCodesByVendorCode = async (vendorCode) => {
  const raw = String(vendorCode ?? '').trim();
  if (!raw) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'vendorCode is required');
  }

  const rx = new RegExp(`^${escapeRegex(raw)}$`, 'i');
  const products = await Product.find({
    vendorCode: rx,
    status: 'active',
  })
    .select('styleCodes')
    .lean();

  const idSet = new Set();
  for (const p of products) {
    (p.styleCodes || []).forEach((id) => {
      if (id) idSet.add(String(id));
    });
  }

  const ids = [...idSet].filter((id) => mongoose.Types.ObjectId.isValid(id));
  if (ids.length === 0) {
    return {
      vendorCode: raw,
      productCount: products.length,
      styleCodes: [],
    };
  }

  const styleDocs = await StyleCode.find({
    _id: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) },
  })
    .select('styleCode eanCode brand pack mrp status')
    .sort({ styleCode: 1 })
    .lean();

  const styleCodes = styleDocs.map((s) => ({
    id: String(s._id),
    styleCode: s.styleCode,
    eanCode: s.eanCode,
    brand: s.brand ?? '',
    pack: s.pack ?? '',
    mrp: s.mrp,
    status: s.status,
  }));

  return {
    vendorCode: raw,
    productCount: products.length,
    styleCodes,
  };
}; 