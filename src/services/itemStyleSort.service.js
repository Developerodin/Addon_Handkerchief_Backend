import mongoose from 'mongoose';

/**
 * Read a style-code id from a stored or incoming item style link.
 * @param {*} value
 * @returns {string}
 */
export const styleLinkId = (value) => {
  if (value == null || value === '') return '';
  if (typeof value === 'object') {
    const nested = value.styleCodeId || value.styleCode || value._id || value.id;
    if (nested && nested !== value) return styleLinkId(nested);
    if (value instanceof mongoose.Types.ObjectId || value._bsontype === 'ObjectId') return String(value);
    return String(value._id || value.id || '');
  }
  return String(value).trim();
};

/**
 * Parse a per-item style sort number.
 * @param {*} value
 * @returns {number|null}
 */
const parseSortNo = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return null;
  return parsed;
};

/**
 * Build this item's style-code order and per-item sort numbers.
 * Sort No 1 is the newest style for that item. Higher numbers are older.
 * @param {string[]} styleCodeIds - Ordered style-code ids
 * @param {Array} requestedSorts - Incoming per-item sorts
 * @param {Array} existingSorts - Previously stored per-item sorts
 * @returns {{ styleCodes: string[], styleCodeSorts: Array<{ styleCode: string, sortNo: number }> }}
 */
export const resolveItemStyleSorts = (styleCodeIds, requestedSorts = [], existingSorts = []) => {
  const requested = new Map();
  (requestedSorts || []).forEach((entry) => {
    const id = styleLinkId(entry);
    const sortNo = parseSortNo(entry?.sortNo);
    if (id && sortNo != null) requested.set(id, sortNo);
  });

  const existing = new Map();
  (existingSorts || []).forEach((entry) => {
    const id = styleLinkId(entry);
    const sortNo = parseSortNo(entry?.sortNo);
    if (id && sortNo != null) existing.set(id, sortNo);
  });

  const ids = [];
  (styleCodeIds || []).forEach((id) => {
    const normalized = styleLinkId(id);
    if (normalized && !ids.includes(normalized)) ids.push(normalized);
  });

  const used = new Set();
  const assigned = ids.map((id, index) => {
    const sortNo = requested.get(id) ?? existing.get(id) ?? null;
    if (sortNo != null) used.add(sortNo);
    return { styleCode: id, sortNo, index };
  });

  let next = 1;
  assigned.forEach((entry) => {
    if (entry.sortNo != null) return;
    while (used.has(next)) next += 1;
    entry.sortNo = next;
    used.add(next);
    next += 1;
  });

  assigned.sort((left, right) => left.sortNo - right.sortNo || left.index - right.index);

  return {
    styleCodes: assigned.map((entry) => entry.styleCode),
    styleCodeSorts: assigned.map((entry) => ({ styleCode: entry.styleCode, sortNo: entry.sortNo })),
  };
};

/**
 * Read Sort No N columns from an item Excel payload.
 * @param {Object} productData
 * @param {string[]} styleCodeIds
 * @returns {Array<{ styleCode: string, sortNo: number }>}
 */
export const styleSortsFromExcel = (productData, styleCodeIds) => {
  if (Array.isArray(productData?.styleCodeSorts) && productData.styleCodeSorts.length) {
    return productData.styleCodeSorts;
  }
  const sorts = [];
  (styleCodeIds || []).forEach((id, index) => {
    const sortNo = parseSortNo(productData?.[`styleCodeSort${index + 1}`]);
    if (sortNo != null) sorts.push({ styleCode: id, sortNo });
  });
  return sorts;
};
