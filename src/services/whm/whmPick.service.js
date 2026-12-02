import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import WhmOrder from '../../models/whm/whmOrder.model.js';
import { WhmPickBatch, WhmPickRow } from '../../models/whm/whmPick.model.js';
import { WHM_FLOW } from '../../models/whm/constants.js';
import { nextNumber } from './sequence.js';
import { applyPickDelta } from './whmStock.service.js';
import { advanceTo } from './whmFlow.service.js';

/**
 * @param {string} batchId
 */
export const getBatch = async (batchId) => {
  const batch = await WhmPickBatch.findById(batchId);
  if (!batch) throw new ApiError(httpStatus.NOT_FOUND, 'Pick batch not found');
  return batch;
};

/**
 * @param {string} orderId
 */
export const listPickRows = async (orderId) => {
  const rows = await WhmPickRow.find({ orderId }).sort({ styleCode: 1 });
  return rows;
};

/**
 * Aggregate open pick rows for the given orders into one batch.
 * Only `order-created` orders without an active batch may be combined.
 * @param {string[]} orderIds
 */
export const createBatch = async (orderIds) => {
  if (!orderIds?.length) throw new ApiError(httpStatus.BAD_REQUEST, 'Pick list needs at least one order');
  const orders = await WhmOrder.find({ _id: { $in: orderIds } });
  if (orders.length !== orderIds.length) throw new ApiError(httpStatus.BAD_REQUEST, 'Order not found');

  for (const order of orders) {
    if (order.flowStatus !== WHM_FLOW.ORDER_CREATED) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        `Order ${order.orderNumber} is ${order.flowStatus}; only order-created can join a pick batch`
      );
    }
    if (order.activeBatchId) {
      throw new ApiError(httpStatus.BAD_REQUEST, `Order ${order.orderNumber} already has an active pick batch`);
    }
  }

  const rows = await WhmPickRow.find({ orderId: { $in: orderIds } }).lean();
  const byStyle = new Map();
  for (const row of rows) {
    const current = byStyle.get(row.styleCode) || {
      itemKey: row.styleCode,
      styleCode: row.styleCode,
      eanCode: row.eanCode,
      brand: row.brand,
      pack: row.pack,
      requiredQty: 0,
      pickedQty: 0,
    };
    current.requiredQty += Number(row.quantity || 0);
    current.pickedQty += Number(row.pickupQuantity || 0);
    byStyle.set(row.styleCode, current);
  }
  const year = new Date().getFullYear();
  const batch = await WhmPickBatch.create({
    batchNumber: await nextNumber(WhmPickBatch, 'batchNumber', `PB-${year}-`, 5),
    orderIds,
    orderNumbers: orders.map((order) => order.orderNumber),
    clientNames: orders.map((order) => order.clientName),
    items: [...byStyle.values()],
  });
  await WhmOrder.updateMany({ _id: { $in: orderIds } }, { activeBatchId: batch._id });
  for (const order of orders) {
    await advanceTo(String(order._id), WHM_FLOW.PICKING, { system: true });
  }
  return batch;
};

/**
 * Spread a style's new picked total across that style's pick rows, oldest first.
 * Inventory moves by the delta against what those rows already had.
 * @param {import('mongoose').Document} batch
 * @param {{ itemKey: string, pickedQty: number }[]} picks
 */
export const savePicks = async (batchId, picks) => {
  const batch = await WhmPickBatch.findById(batchId);
  if (!batch) throw new ApiError(httpStatus.NOT_FOUND, 'Pick batch not found');
  if (batch.status !== 'active') throw new ApiError(httpStatus.BAD_REQUEST, 'Batch is already sent to scanning');

  for (const pick of picks) {
    const item = batch.items.find((row) => row.itemKey === pick.itemKey);
    if (!item) throw new ApiError(httpStatus.BAD_REQUEST, `Unknown pick line ${pick.itemKey}`);
    const nextPicked = Number(pick.pickedQty);
    if (nextPicked < 0 || nextPicked > item.requiredQty) {
      throw new ApiError(httpStatus.BAD_REQUEST, `Picked qty for ${item.styleCode} is out of range`);
    }
    const rows = await WhmPickRow.find({ orderId: { $in: batch.orderIds }, styleCode: item.styleCode }).sort({
      createdAt: 1,
    });
    const previous = rows.reduce((sum, row) => sum + Number(row.pickupQuantity || 0), 0);
    let remaining = nextPicked;
    for (const row of rows) {
      const take = Math.min(Number(row.quantity || 0), remaining);
      row.pickupQuantity = take;
      remaining -= take;
      await row.save();
    }
    const delta = nextPicked - previous;
    if (delta) {
      await applyPickDelta({
        styleCode: item.styleCode,
        deltaPickup: delta,
        message: `Batch ${batch.batchNumber} pick ${delta > 0 ? '+' : ''}${delta}`,
        meta: { batchId: String(batch._id) },
      });
    }
    item.pickedQty = nextPicked;
  }
  batch.markModified('items');
  await batch.save();
  return batch;
};

/**
 * Advance every order on the batch through sent-to-scanning.
 * @param {string} batchId
 */
export const sendBatchToScanning = async (batchId) => {
  const batch = await WhmPickBatch.findById(batchId);
  if (!batch) throw new ApiError(httpStatus.NOT_FOUND, 'Pick batch not found');
  for (const orderId of batch.orderIds) {
    const order = await WhmOrder.findById(orderId);
    if (!order || order.flowStatus === WHM_FLOW.CANCELLED) continue;
    if (order.flowStatus === WHM_FLOW.ORDER_CREATED || order.flowStatus === WHM_FLOW.PICKING) {
      await advanceTo(String(orderId), WHM_FLOW.SENT_TO_SCANNING, { system: true });
    }
  }
  batch.status = 'sent-to-scanning';
  await batch.save();
  return batch;
};

/**
 * One label per picked piece, using the style EAN.
 * @param {string} batchId
 */
export const batchBarcodes = async (batchId) => {
  const batch = await WhmPickBatch.findById(batchId);
  if (!batch) throw new ApiError(httpStatus.NOT_FOUND, 'Pick batch not found');
  const labels = [];
  for (const item of batch.items) {
    const copies = Number(item.pickedQty || 0);
    for (let i = 0; i < copies; i += 1) {
      labels.push({
        styleCode: item.styleCode,
        eanCode: item.eanCode,
        brand: item.brand,
        pack: item.pack,
        copy: i + 1,
        copies,
      });
    }
  }
  return { batchNumber: batch.batchNumber, labels };
};

/**
 * @param {object} filter
 * @param {object} options
 */
export const queryBatches = (filter, options) => WhmPickBatch.paginate(filter, options);
