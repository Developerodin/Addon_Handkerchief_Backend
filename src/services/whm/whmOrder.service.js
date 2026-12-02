import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import WhmClient from '../../models/whm/whmClient.model.js';
import WhmOrder from '../../models/whm/whmOrder.model.js';
import { WhmPickRow } from '../../models/whm/whmPick.model.js';
import { WHM_FLOW } from '../../models/whm/constants.js';
import { nextNumber } from './sequence.js';
import { resolveOrderLines } from './whmLines.js';
import { applyBlockedDelta } from './whmStock.service.js';

const yearPrefix = (code) => `${code}-${new Date().getFullYear()}-`;

/**
 * @param {import('mongoose').Document} order
 * @param {string} action
 * @param {number} sign 1 to block, -1 to release the unpicked remainder
 */
const moveBlock = async (order, action, sign) => {
  const rows = await WhmPickRow.find({ orderId: order._id }).lean();
  for (const row of rows) {
    const open = Math.max(0, Number(row.quantity || 0) - Number(row.pickupQuantity || 0));
    const qty = sign === 1 ? Number(row.quantity || 0) : open;
    if (!qty) continue;
    await applyBlockedDelta({
      styleCode: row.styleCode,
      deltaBlocked: sign * qty,
      action,
      message: `${action} ${row.styleCode} ${sign > 0 ? '+' : ''}${sign * qty}`,
      meta: { orderId: String(order._id), orderNumber: order.orderNumber },
    });
  }
};

/**
 * @param {import('mongoose').Document} order
 * @param {object[]} lines
 */
const writePickRows = async (order, lines) => {
  await WhmPickRow.insertMany(
    lines.map((line) => ({
      orderId: order._id,
      orderNumber: order.orderNumber,
      styleCodeId: line.styleCodeId,
      styleCode: line.styleCode,
      eanCode: line.eanCode,
      brand: line.brand,
      pack: line.pack,
      quantity: line.quantity,
      pickupQuantity: 0,
    }))
  );
};

/**
 * @param {object} body
 */
export const createOrder = async (body) => {
  const client = await WhmClient.findById(body.clientId);
  if (!client) throw new ApiError(httpStatus.BAD_REQUEST, 'Client not found');
  const lines = await resolveOrderLines(body);
  const order = await WhmOrder.create({
    orderNumber: await nextNumber(WhmOrder, 'orderNumber', yearPrefix('WO'), 5),
    clientId: client._id,
    clientName: client.name,
    clientType: client.type,
    orderDate: body.orderDate ? new Date(body.orderDate) : new Date(),
    customerRef: body.customerRef || '',
    lines,
    status: 'pending',
    flowStatus: WHM_FLOW.ORDER_CREATED,
  });
  await writePickRows(order, lines);
  try {
    await moveBlock(order, 'order_block_create', 1);
  } catch (err) {
    await WhmPickRow.deleteMany({ orderId: order._id });
    await order.deleteOne();
    throw err;
  }
  return order;
};

/**
 * @param {object} filter
 * @param {object} options
 */
export const queryOrders = (filter, options) => WhmOrder.paginate(filter, { ...options, populate: 'clientId' });

/**
 * Counts for the order header cards.
 */
export const statusCounts = async () => {
  const rows = await WhmOrder.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]);
  const counts = { draft: 0, pending: 0, 'in-progress': 0, packed: 0, dispatched: 0, cancelled: 0 };
  for (const row of rows) {
    if (row._id in counts) counts[row._id] = row.count;
  }
  return counts;
};

/**
 * @param {string} id
 */
export const getOrder = async (id) => {
  const order = await WhmOrder.findById(id).populate('clientId');
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse order not found');
  return order;
};

/**
 * Replace lines and re-sync the block. Only before picking starts.
 * @param {string} id
 * @param {object} body
 */
export const updateOrder = async (id, body) => {
  const order = await getOrder(id);
  if (order.flowStatus !== WHM_FLOW.ORDER_CREATED) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Lines can change only before picking starts');
  }
  if (body.lines || body.comboCode) {
    await moveBlock(order, 'order_block_release', -1);
    await WhmPickRow.deleteMany({ orderId: order._id });
    const lines = await resolveOrderLines(body);
    order.lines = lines;
    await order.save();
    await writePickRows(order, lines);
    try {
      await moveBlock(order, 'order_block_create', 1);
    } catch (err) {
      await WhmPickRow.deleteMany({ orderId: order._id });
      order.lines = [];
      await order.save();
      throw err;
    }
  }
  return getOrder(id);
};

/**
 * Cancel releases the unpicked block.
 * @param {string} id
 * @param {{ name?: string, email?: string }} user
 */
export const cancelOrder = async (id, user) => {
  const { transitionOrder } = await import('./whmFlow.service.js');
  const order = await transitionOrder(id, WHM_FLOW.CANCELLED, user, { remarks: 'cancelled' });
  await moveBlock(order, 'order_block_release', -1);
  return order;
};

/**
 * Delete is allowed only before any pick, and it releases the block.
 * @param {string} id
 */
export const deleteOrder = async (id) => {
  const order = await getOrder(id);
  const picked = await WhmPickRow.findOne({ orderId: order._id, pickupQuantity: { $gt: 0 } });
  if (picked) throw new ApiError(httpStatus.BAD_REQUEST, 'Cannot delete an order that has been picked');
  if (order.flowStatus !== WHM_FLOW.CANCELLED) {
    await moveBlock(order, 'order_block_release', -1);
  }
  await WhmPickRow.deleteMany({ orderId: order._id });
  await order.deleteOne();
};
