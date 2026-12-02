import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import StyleCode from '../../models/styleCode.model.js';
import WhmInward from '../../models/whm/whmInward.model.js';
import { nextNumber } from './sequence.js';
import { applyTotalDelta } from './whmStock.service.js';

/**
 * @param {object} body
 */
export const createInward = async (body) => {
  const style = await StyleCode.findById(body.styleCodeId);
  if (!style) throw new ApiError(httpStatus.BAD_REQUEST, 'Style code not found');
  const year = new Date().getFullYear();
  return WhmInward.create({
    inwardNumber: await nextNumber(WhmInward, 'inwardNumber', `INW-${year}-`, 5),
    styleCodeId: style._id,
    styleCode: style.styleCode,
    eanCode: style.eanCode || '',
    brand: style.brand || '',
    pack: style.pack || '',
    receivedQty: body.receivedQty,
    source: body.source,
    productionOrderNumber: body.productionOrderNumber || '',
    status: 'pending',
    creditedQty: 0,
  });
};

/**
 * Accept posts received qty once. Leaving accepted reverses it.
 * @param {string} id
 * @param {{ status?: string }} body
 */
export const updateInward = async (id, body) => {
  const doc = await WhmInward.findById(id);
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Inward not found');
  const nextStatus = body.status || doc.status;
  const target = nextStatus === 'accepted' ? Number(doc.receivedQty) : 0;
  const delta = target - Number(doc.creditedQty || 0);
  if (delta !== 0) {
    const style = await StyleCode.findById(doc.styleCodeId);
    await applyTotalDelta({
      styleCodeId: doc.styleCodeId,
      styleCode: doc.styleCode,
      eanCode: doc.eanCode,
      brand: doc.brand,
      pack: doc.pack,
      mrp: style?.mrp || 0,
      delta,
      action: delta > 0 ? 'inward_accept' : 'inward_reverse',
      message: `Inward ${doc.inwardNumber} ${delta > 0 ? '+' : ''}${delta}`,
      meta: { inwardId: String(doc._id) },
    });
    doc.creditedQty = target;
  }
  doc.status = nextStatus;
  await doc.save();
  return doc;
};

/**
 * @param {object} filter
 * @param {object} options
 */
export const queryInward = (filter, options) => WhmInward.paginate(filter, options);

/**
 * Print payload for an accepted inward.
 * @param {string} id
 */
export const inwardNote = async (id) => {
  const doc = await WhmInward.findById(id);
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Inward not found');
  if (doc.status !== 'accepted') throw new ApiError(httpStatus.BAD_REQUEST, 'Inward note is printed after accept');
  return {
    inwardNumber: doc.inwardNumber,
    styleCode: doc.styleCode,
    eanCode: doc.eanCode,
    brand: doc.brand,
    pack: doc.pack,
    receivedQty: doc.receivedQty,
    source: doc.source,
    productionOrderNumber: doc.productionOrderNumber,
    generatedAt: new Date(),
  };
};
