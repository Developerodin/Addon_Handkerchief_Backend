import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import WhmOrder from '../../models/whm/whmOrder.model.js';
import { WhmPickRow } from '../../models/whm/whmPick.model.js';
import WhmScanSession from '../../models/whm/whmScan.model.js';
import { WHM_FLOW } from '../../models/whm/constants.js';
import { advanceTo, transitionOrder } from './whmFlow.service.js';

/**
 * Open a session from picked quantities.
 * @param {string} orderId
 */
export const createSession = async (orderId) => {
  const order = await WhmOrder.findById(orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse order not found');
  const canScan =
    order.flowStatus === WHM_FLOW.SENT_TO_SCANNING || order.flowStatus === WHM_FLOW.SCANNING_IN_PROGRESS;
  if (!canScan) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      `Order must be sent-to-scanning (current ${order.flowStatus})`
    );
  }
  const rows = await WhmPickRow.find({ orderId, pickupQuantity: { $gt: 0 } }).lean();
  if (!rows.length) throw new ApiError(httpStatus.BAD_REQUEST, 'Nothing has been picked for this order');
  if (order.flowStatus === WHM_FLOW.SENT_TO_SCANNING) {
    await transitionOrder(orderId, WHM_FLOW.SCANNING_IN_PROGRESS, null, {}, { system: true });
  }
  return WhmScanSession.create({
    orderId,
    items: rows.map((row) => ({
      styleCode: row.styleCode,
      eanCode: row.eanCode,
      brand: row.brand,
      pack: row.pack,
      expectedQty: row.pickupQuantity,
      scannedQty: 0,
    })),
  });
};

/**
 * Add a scan by EAN or style code.
 * @param {string} sessionId
 * @param {{ barcode: string, qty?: number }} body
 */
export const scanBarcode = async (sessionId, body) => {
  const session = await WhmScanSession.findById(sessionId);
  if (!session || session.status !== 'open') throw new ApiError(httpStatus.BAD_REQUEST, 'Scan session is not open');
  const code = String(body.barcode || '').trim();
  const qty = Number(body.qty || 1);
  const item = session.items.find((row) => row.eanCode === code || row.styleCode === code);
  if (!item) throw new ApiError(httpStatus.BAD_REQUEST, `Barcode ${code} is not on this order`);
  if (item.scannedQty + qty > item.expectedQty) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Scan would pass the picked qty for ${item.styleCode}`);
  }
  item.scannedQty += qty;
  await session.save();
  return session;
};

/**
 * Completing the session moves the order to sent-to-billing.
 * @param {string} sessionId
 */
export const completeSession = async (sessionId) => {
  const session = await WhmScanSession.findById(sessionId);
  if (!session || session.status !== 'open') throw new ApiError(httpStatus.BAD_REQUEST, 'Scan session is not open');
  const short = session.items.filter((row) => row.scannedQty <= 0);
  if (short.length === session.items.length) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Scan at least one piece before completing');
  }
  session.status = 'completed';
  session.completedAt = new Date();
  await session.save();
  await advanceTo(String(session.orderId), WHM_FLOW.SENT_TO_BILLING, { system: true });
  return session;
};

/**
 * @param {string} id
 */
export const getSession = async (id) => {
  const session = await WhmScanSession.findById(id);
  if (!session) throw new ApiError(httpStatus.NOT_FOUND, 'Scan session not found');
  return session;
};
