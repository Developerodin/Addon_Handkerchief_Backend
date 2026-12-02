import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import StyleCode from '../../models/styleCode.model.js';
import { WhmStock, WhmStockLog } from '../../models/whm/whmStock.model.js';

/**
 * @param {object} payload
 */
const writeLog = async (payload) => {
  await WhmStockLog.create(payload);
};

/**
 * Raise blocked quantity, or release it when delta is negative.
 * A positive block fails when it would pass total.
 * @param {object} args
 * @param {string} args.styleCode
 * @param {number} args.deltaBlocked
 * @param {string} args.action
 * @param {string} [args.message]
 * @param {object} [args.meta]
 */
export const applyBlockedDelta = async ({ styleCode, deltaBlocked, action, message = '', meta = {} }) => {
  if (!styleCode || !deltaBlocked) return null;
  const inv = await WhmStock.findOne({ styleCode });
  if (!inv) {
    if (deltaBlocked > 0) {
      throw new ApiError(httpStatus.BAD_REQUEST, `No stock row for style ${styleCode}`);
    }
    return null;
  }
  const total = Number(inv.totalQuantity || 0);
  const blocked = Number(inv.blockedQuantity || 0);
  if (deltaBlocked > 0 && blocked + deltaBlocked > total) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      `Insufficient available stock for ${styleCode} (total ${total}, blocked ${blocked}, requested ${deltaBlocked})`
    );
  }
  inv.blockedQuantity = Math.max(0, Math.min(total, blocked + deltaBlocked));
  await inv.save();
  await writeLog({
    stockId: inv._id,
    styleCode,
    action,
    message,
    blockedDelta: deltaBlocked,
    totalQuantityAfter: inv.totalQuantity,
    blockedQuantityAfter: inv.blockedQuantity,
    availableQuantityAfter: inv.availableQuantity,
    damagedQuantityAfter: inv.damagedQuantity,
    meta,
  });
  return inv;
};

/**
 * A pick removes the same qty from total and from blocked.
 * @param {object} args
 * @param {string} args.styleCode
 * @param {number} args.deltaPickup
 * @param {string} [args.message]
 * @param {object} [args.meta]
 */
export const applyPickDelta = async ({ styleCode, deltaPickup, message = '', meta = {} }) => {
  if (!styleCode || !deltaPickup) return null;
  const inv = await WhmStock.findOne({ styleCode });
  if (deltaPickup > 0) {
    if (!inv) throw new ApiError(httpStatus.BAD_REQUEST, `No stock row for style ${styleCode}`);
    if (Number(inv.totalQuantity || 0) < deltaPickup) {
      throw new ApiError(httpStatus.BAD_REQUEST, `Insufficient stock for ${styleCode}`);
    }
  }
  if (!inv) return null;
  inv.totalQuantity = Math.max(0, Number(inv.totalQuantity || 0) - deltaPickup);
  inv.blockedQuantity = Math.max(0, Number(inv.blockedQuantity || 0) - deltaPickup);
  if (inv.blockedQuantity > inv.totalQuantity) inv.blockedQuantity = inv.totalQuantity;
  await inv.save();
  await writeLog({
    stockId: inv._id,
    styleCode,
    action: 'pick',
    message,
    quantityDelta: -deltaPickup,
    blockedDelta: -deltaPickup,
    totalQuantityAfter: inv.totalQuantity,
    blockedQuantityAfter: inv.blockedQuantity,
    availableQuantityAfter: inv.availableQuantity,
    damagedQuantityAfter: inv.damagedQuantity,
    meta,
  });
  return inv;
};

/**
 * Add or reverse saleable quantity. Creates the stock row when adding.
 * @param {object} args
 */
export const applyTotalDelta = async ({
  styleCodeId,
  styleCode,
  eanCode = '',
  brand = '',
  pack = '',
  mrp = 0,
  delta,
  action,
  message = '',
  meta = {},
}) => {
  if (!delta) return null;
  let inv = await WhmStock.findOne({ styleCode });
  if (!inv) {
    if (delta < 0) return null;
    if (!styleCodeId) {
      throw new ApiError(httpStatus.BAD_REQUEST, `Style ${styleCode} is not on the style master`);
    }
    inv = new WhmStock({
      styleCodeId,
      styleCode,
      eanCode,
      brand,
      pack,
      mrp,
      totalQuantity: 0,
      blockedQuantity: 0,
      damagedQuantity: 0,
    });
  } else if (!inv.styleCodeId && styleCodeId) {
    inv.styleCodeId = styleCodeId;
  }
  inv.totalQuantity = Math.max(0, Number(inv.totalQuantity || 0) + delta);
  if (inv.blockedQuantity > inv.totalQuantity) inv.blockedQuantity = inv.totalQuantity;
  if (eanCode) inv.eanCode = eanCode;
  if (brand) inv.brand = brand;
  if (pack) inv.pack = pack;
  if (mrp) inv.mrp = mrp;
  await inv.save();
  await writeLog({
    stockId: inv._id,
    styleCode,
    action,
    message,
    quantityDelta: delta,
    totalQuantityAfter: inv.totalQuantity,
    blockedQuantityAfter: inv.blockedQuantity,
    availableQuantityAfter: inv.availableQuantity,
    damagedQuantityAfter: inv.damagedQuantity,
    meta,
  });
  return inv;
};

/**
 * Damaged returns sit beside saleable stock.
 * @param {object} args
 * @param {string} args.styleCode
 * @param {number} args.qty
 * @param {object} [args.meta]
 */
export const applyDamaged = async ({ styleCode, qty, meta = {} }) => {
  const inv = await WhmStock.findOne({ styleCode });
  if (!inv) throw new ApiError(httpStatus.BAD_REQUEST, `No stock row for style ${styleCode}`);
  inv.damagedQuantity = Number(inv.damagedQuantity || 0) + qty;
  await inv.save();
  await writeLog({
    stockId: inv._id,
    styleCode,
    action: 'return_damaged',
    message: `Damaged return +${qty}`,
    totalQuantityAfter: inv.totalQuantity,
    blockedQuantityAfter: inv.blockedQuantity,
    availableQuantityAfter: inv.availableQuantity,
    damagedQuantityAfter: inv.damagedQuantity,
    meta,
  });
  return inv;
};

/**
 * Set saleable total for a style. Refuses a total under the current block.
 * @param {{ styleCodeId: string, totalQuantity: number }} body
 */
export const setStockTotal = async ({ styleCodeId, totalQuantity }) => {
  const style = await StyleCode.findById(styleCodeId);
  if (!style) throw new ApiError(httpStatus.BAD_REQUEST, 'Style code not found');
  const current = await WhmStock.findOne({ styleCode: style.styleCode });
  const blocked = Number(current?.blockedQuantity || 0);
  if (totalQuantity < blocked) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Total cannot drop under blocked qty ${blocked}`);
  }
  const delta = totalQuantity - Number(current?.totalQuantity || 0);
  if (!delta && current) return current;
  return applyTotalDelta({
    styleCodeId: style._id,
    styleCode: style.styleCode,
    eanCode: style.eanCode || '',
    brand: style.brand || '',
    pack: style.pack || '',
    mrp: style.mrp || 0,
    delta: delta || 0,
    action: 'manual_adjust',
    message: `Set total to ${totalQuantity}`,
  }).then(async (row) => row || WhmStock.create({
    styleCodeId: style._id,
    styleCode: style.styleCode,
    eanCode: style.eanCode || '',
    brand: style.brand || '',
    pack: style.pack || '',
    mrp: style.mrp || 0,
    totalQuantity: 0,
    blockedQuantity: 0,
    damagedQuantity: 0,
  }));
};

/**
 * @param {object} filter
 * @param {object} options
 */
export const queryStock = (filter, options) => WhmStock.paginate(filter, options);

/**
 * @param {string} styleCode
 */
export const getStockByStyle = (styleCode) => WhmStock.findOne({ styleCode });

/**
 * @param {string} stockId
 * @param {object} options
 */
export const queryLogs = (stockId, options) =>
  WhmStockLog.paginate({ stockId }, { ...options, sortBy: 'createdAt:desc' });

/**
 * Dispatch does not move quantity. The log is the trace.
 * @param {object} args
 */
export const logDispatch = async ({ styleCode, message, meta }) => {
  const inv = await WhmStock.findOne({ styleCode });
  if (!inv) return;
  await writeLog({
    stockId: inv._id,
    styleCode,
    action: 'order_dispatch',
    message,
    quantityDelta: 0,
    blockedDelta: 0,
    totalQuantityAfter: inv.totalQuantity,
    blockedQuantityAfter: inv.blockedQuantity,
    availableQuantityAfter: inv.availableQuantity,
    damagedQuantityAfter: inv.damagedQuantity,
    meta,
  });
};
