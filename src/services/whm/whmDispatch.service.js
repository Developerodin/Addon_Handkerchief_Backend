import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import WhmOrder from '../../models/whm/whmOrder.model.js';
import WhmInvoice from '../../models/whm/whmInvoice.model.js';
import { WhmPickRow } from '../../models/whm/whmPick.model.js';
import { WHM_FLOW } from '../../models/whm/constants.js';
import { transitionOrder } from './whmFlow.service.js';
import { logDispatch } from './whmStock.service.js';

/**
 * Saving dispatch details moves a billed order to ready-to-dispatch.
 * @param {string} orderId
 * @param {object} details
 */
export const setDispatchDetails = async (orderId, details) => {
  const order = await WhmOrder.findById(orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse order not found');
  order.dispatch = {
    ...(order.dispatch?.toObject ? order.dispatch.toObject() : order.dispatch || {}),
    courierName: details.courierName ?? order.dispatch?.courierName ?? '',
    trackingNumber: details.trackingNumber ?? order.dispatch?.trackingNumber ?? '',
    vehicleDetails: details.vehicleDetails ?? order.dispatch?.vehicleDetails ?? '',
    boxCount: details.boxCount ?? order.dispatch?.boxCount ?? 1,
    shippingRemarks: details.shippingRemarks ?? order.dispatch?.shippingRemarks ?? '',
    grossWeightKg: details.grossWeightKg ?? order.dispatch?.grossWeightKg ?? 0,
    netWeightKg: details.netWeightKg ?? order.dispatch?.netWeightKg ?? 0,
    dispatchDate: details.dispatchDate ? new Date(details.dispatchDate) : order.dispatch?.dispatchDate || new Date(),
  };
  await order.save();
  if (order.flowStatus === WHM_FLOW.BILLED) {
    return transitionOrder(orderId, WHM_FLOW.READY_TO_DISPATCH, null, {}, { system: true });
  }
  return order;
};

/**
 * Stock already left at pick. This only records the shipment.
 * @param {string} orderId
 * @param {{ mode: string, remarks?: string }} body
 * @param {{ name?: string, email?: string }} user
 */
export const dispatchOrder = async (orderId, body, user) => {
  const mode = body.mode;
  if (![WHM_FLOW.DISPATCHED, WHM_FLOW.PARTIAL_DISPATCHED, WHM_FLOW.READY_FOR_PICKUP].includes(mode)) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'mode must be dispatched, partial-dispatched, or ready-for-pickup');
  }
  let order = await WhmOrder.findById(orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse order not found');
  // Require saved dispatch details first (billed → ready-to-dispatch). Do not auto-blank-fill.
  if (order.flowStatus === WHM_FLOW.BILLED) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Save dispatch details before dispatching');
  }
  if (order.flowStatus !== WHM_FLOW.READY_TO_DISPATCH && order.flowStatus !== WHM_FLOW.PARTIAL_DISPATCHED && order.flowStatus !== WHM_FLOW.READY_FOR_PICKUP) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      `Order must be ready-to-dispatch (current ${order.flowStatus})`
    );
  }
  if (!order.dispatch?.boxCount || order.dispatch.boxCount < 1) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Set box count in dispatch details before dispatching');
  }
  order.dispatch.dispatchType = mode;
  if (!order.dispatch.dispatchDate) order.dispatch.dispatchDate = new Date();
  await order.save();
  const updated = await transitionOrder(orderId, mode, user, { remarks: body.remarks || '' });
  const rows = await WhmPickRow.find({ orderId, pickupQuantity: { $gt: 0 } }).lean();
  for (const row of rows) {
    await logDispatch({
      styleCode: row.styleCode,
      message: `Order ${updated.orderNumber} ${mode} qty ${row.pickupQuantity}`,
      meta: { orderId: String(updated._id), orderNumber: updated.orderNumber },
    });
  }
  return updated;
};

/**
 * @param {string} orderId
 * @param {{ name?: string }} user
 * @param {{ remarks?: string }} body
 */
export const markDelivered = (orderId, user, body = {}) =>
  transitionOrder(orderId, WHM_FLOW.DELIVERED, user, { remarks: body.remarks || '' });

/**
 * @param {string} orderId
 */
const loadOrder = async (orderId) => {
  const order = await WhmOrder.findById(orderId).populate('clientId');
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse order not found');
  return order;
};

/**
 * @param {string} orderId
 */
export const packingList = async (orderId) => {
  const order = await loadOrder(orderId);
  const invoice = order.invoiceId ? await WhmInvoice.findById(order.invoiceId) : null;
  const items = invoice
    ? invoice.items.map((item, index) => ({
        srNo: index + 1,
        styleCode: item.styleCode,
        eanCode: item.eanCode,
        brand: item.brand,
        pack: item.pack,
        quantity: item.quantity,
      }))
    : (await WhmPickRow.find({ orderId, pickupQuantity: { $gt: 0 } }).sort({ styleCode: 1 }).lean()).map((row, index) => ({
        srNo: index + 1,
        styleCode: row.styleCode,
        eanCode: row.eanCode,
        brand: row.brand,
        pack: row.pack,
        quantity: row.pickupQuantity,
      }));
  return {
    orderNumber: order.orderNumber,
    clientName: order.clientName,
    invoiceNumber: invoice?.invoiceNumber || '',
    items,
    generatedAt: new Date(),
  };
};

/**
 * One label per box on the dispatch record.
 * @param {string} orderId
 */
export const shippingLabel = async (orderId) => {
  const order = await loadOrder(orderId);
  if (!order.dispatch?.boxCount) throw new ApiError(httpStatus.BAD_REQUEST, 'Set dispatch details before printing labels');
  const boxCount = Number(order.dispatch.boxCount || 1);
  const invoice = order.invoiceId ? await WhmInvoice.findById(order.invoiceId).select('invoiceNumber') : null;
  return {
    orderNumber: order.orderNumber,
    invoiceNumber: invoice?.invoiceNumber || '',
    clientName: order.clientName,
    dispatch: order.dispatch,
    labels: Array.from({ length: boxCount }, (_, index) => ({
      boxNumber: index + 1,
      boxCount,
      orderNumber: order.orderNumber,
      clientName: order.clientName,
      courierName: order.dispatch.courierName || '',
      trackingNumber: order.dispatch.trackingNumber || '',
      grossWeightKg: Number(order.dispatch.grossWeightKg || 0),
      netWeightKg: Number(order.dispatch.netWeightKg || 0),
    })),
    generatedAt: new Date(),
  };
};
