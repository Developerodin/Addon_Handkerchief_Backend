import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import WhmOrder from '../../models/whm/whmOrder.model.js';
import { WhmPickRow } from '../../models/whm/whmPick.model.js';
import WhmScanSession from '../../models/whm/whmScan.model.js';
import { WHM_FLOW, coarseStatusForFlow } from '../../models/whm/constants.js';

const F = WHM_FLOW;

const ALLOWED = {
  [F.ORDER_CREATED]: [F.PICKING, F.CANCELLED],
  [F.PICKING]: [F.PICKING_DONE, F.ORDER_CREATED, F.CANCELLED],
  [F.PICKING_DONE]: [F.BARCODE_IN_PROGRESS, F.PICKING, F.CANCELLED],
  [F.BARCODE_IN_PROGRESS]: [F.PACKING_DONE, F.PICKING_DONE, F.CANCELLED],
  [F.PACKING_DONE]: [F.SENT_TO_SCANNING, F.BARCODE_IN_PROGRESS, F.CANCELLED],
  [F.SENT_TO_SCANNING]: [F.SCANNING_IN_PROGRESS, F.PACKING_DONE, F.CANCELLED],
  [F.SCANNING_IN_PROGRESS]: [F.SCANNING_DONE, F.SENT_TO_SCANNING, F.CANCELLED],
  [F.SCANNING_DONE]: [F.SENT_TO_BILLING, F.SCANNING_IN_PROGRESS, F.CANCELLED],
  [F.SENT_TO_BILLING]: [F.BILLED, F.SCANNING_DONE, F.CANCELLED],
  [F.BILLED]: [F.READY_TO_DISPATCH, F.CANCELLED],
  [F.READY_TO_DISPATCH]: [F.DISPATCHED, F.PARTIAL_DISPATCHED, F.READY_FOR_PICKUP, F.CANCELLED],
  [F.DISPATCHED]: [F.DELIVERED],
  [F.PARTIAL_DISPATCHED]: [F.DISPATCHED, F.DELIVERED],
  [F.READY_FOR_PICKUP]: [F.DISPATCHED, F.DELIVERED],
  [F.DELIVERED]: [],
  [F.CANCELLED]: [],
};

/**
 * @param {import('mongoose').Document} order
 */
const assertPackingDone = async (order) => {
  const rows = await WhmPickRow.find({ orderId: order._id }).select('pickupQuantity').lean();
  if (!rows.length) throw new ApiError(httpStatus.BAD_REQUEST, 'No pick list for this order');
  const picked = rows.reduce((sum, row) => sum + Number(row.pickupQuantity || 0), 0);
  if (picked <= 0) throw new ApiError(httpStatus.BAD_REQUEST, 'No picked quantity saved yet');
};

/**
 * @param {import('mongoose').Document} order
 * @param {{ system?: boolean }} internal
 */
const assertScanningDone = async (order, internal) => {
  if (internal.system) return;
  const done = await WhmScanSession.findOne({ orderId: order._id, status: 'completed' }).select('_id');
  if (!done) throw new ApiError(httpStatus.BAD_REQUEST, 'Complete a scan session before scanning-done');
};

/**
 * Move an order one stage. Billed is only allowed from invoice generation.
 * @param {string} orderId
 * @param {string} toStatus
 * @param {{ name?: string, email?: string } | null} user
 * @param {{ remarks?: string }} [payload]
 * @param {{ system?: boolean, viaInvoice?: boolean }} [internal]
 */
export const transitionOrder = async (orderId, toStatus, user, payload = {}, internal = {}) => {
  const order = await WhmOrder.findById(orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse order not found');
  const fromStatus = order.flowStatus;
  if (fromStatus === toStatus) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Order is already ${toStatus}`);
  }
  const allowed = ALLOWED[fromStatus] || [];
  if (!allowed.includes(toStatus)) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Invalid transition ${fromStatus} → ${toStatus}`);
  }
  if (toStatus === F.BILLED && !internal.viaInvoice) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Generate an invoice to mark the order billed');
  }
  if (toStatus === F.PICKING_DONE) {
    const count = await WhmPickRow.countDocuments({ orderId: order._id });
    if (!count) throw new ApiError(httpStatus.BAD_REQUEST, 'No pick list for this order');
  }
  if (toStatus === F.PACKING_DONE) await assertPackingDone(order);
  if (toStatus === F.SCANNING_DONE) await assertScanningDone(order, internal);

  order.flowStatus = toStatus;
  order.status = coarseStatusForFlow(toStatus);
  order.flowHistory.push({
    from: fromStatus,
    to: toStatus,
    byName: user?.name || user?.email || (internal.system ? 'system' : ''),
    remarks: String(payload.remarks || '').trim(),
    at: new Date(),
  });
  await order.save();
  return order;
};

/**
 * Walk every stage from the current one up to and including the target.
 * Used by batch send-to-scanning and scan completion.
 * @param {string} orderId
 * @param {string} target
 * @param {{ system?: boolean, viaInvoice?: boolean }} [internal]
 */
export const advanceTo = async (orderId, target, internal = { system: true }) => {
  const path = [
    F.ORDER_CREATED,
    F.PICKING,
    F.PICKING_DONE,
    F.BARCODE_IN_PROGRESS,
    F.PACKING_DONE,
    F.SENT_TO_SCANNING,
    F.SCANNING_IN_PROGRESS,
    F.SCANNING_DONE,
    F.SENT_TO_BILLING,
    F.BILLED,
    F.READY_TO_DISPATCH,
    F.DISPATCHED,
  ];
  let order = await WhmOrder.findById(orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse order not found');
  const targetIndex = path.indexOf(target);
  let guard = 0;
  while (order.flowStatus !== target && guard < 20) {
    guard += 1;
    const index = path.indexOf(order.flowStatus);
    if (index === -1 || targetIndex === -1 || index >= targetIndex) break;
    const next = path[index + 1];
    order = await transitionOrder(orderId, next, null, {}, internal);
  }
  return order;
};

/**
 * @param {string} orderId
 */
export const getFlowHistory = async (orderId) => {
  const order = await WhmOrder.findById(orderId).select('flowStatus flowHistory orderNumber');
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse order not found');
  return order;
};
