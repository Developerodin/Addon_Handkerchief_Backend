import httpStatus from 'http-status';
import mongoose from 'mongoose';
import ApiError from '../utils/ApiError.js';
import { CutPiece, FloorCompletion, PieceBundle, ProductionOrder, ThreadUse } from '../models/production.model.js';
import Product from '../models/product.model.js';
import { nextCode } from './factory/ids.js';
import { writeOrderLog } from './orderLog.service.js';
import { runTransaction, sessionOptions } from '../utils/mongoTransaction.js';
import { allocateOrderNumber } from './production/orderNumber.js';
import { createPin } from './versioning/pin.service.js';
import { itemProcessRoute } from './itemProcessRoutes.js';

const BUNDLE_SIZE = 60;

const PREFIX_FLOORS = [
  ['Vertical cutting', 'vertical-cut'],
  ['Selvage cutting', 'selvage'],
  ['Half moon cutting', 'half-moon'],
  ['Vertical hemming', 'vertical-hem'],
  ['Single piece cutting', 'single-piece-cutting'],
  ['Floor checks', 'floor-check'],
  ['Horizontal hemming', 'horizontal-hem'],
  ['Inline checking', 'inline-check'],
  ['Thread cutting', 'thread-cutting'],
  ['Final QC', 'final-qc'],
];

const TAIL_FLOORS = {
  normal: [
    ['Ironing', 'iron'],
    ['Final checking', 'final-checking'],
  ],
  embroidery: [
    ['Embroidery', 'embroidery'],
    ['Thread cutting after embroidery', 'embroidery-thread-cut'],
    ['Ironing', 'iron'],
    ['Final checking', 'final-checking'],
  ],
  sticker: [
    ['Ironing', 'iron'],
    ['Sticker', 'sticker'],
    ['Final checking', 'final-checking'],
  ],
};

/**
 * Fixed route used when the item has no processes. Final checking is always last.
 * @param {string} productionType
 */
const defaultFloors = (productionType) =>
  [...PREFIX_FLOORS, ...TAIL_FLOORS[itemProcessRoute(productionType)]].map(([name, floor], index) => ({
    name,
    floor,
    sortOrder: index + 1,
    receivedQty: 0,
    completedQty: 0,
    transferredQty: 0,
  }));

/**
 * Copies the item process list, in sort order, onto the order.
 * @param {object} body
 */
export const snapshotFloors = async (body) => {
  if (!body.itemId) return defaultFloors(body.productionType);
  const product = await Product.findById(body.itemId).populate('processes.processId');
  // Keep the item's stored sequence. Master sortOrder would put embroidery after ironing.
  const processes = (product?.processes || [])
    .map((row) => row.processId)
    .filter((process) => process && process.status !== 'inactive');
  if (!processes.length) return defaultFloors(body.productionType || product?.productionType);
  return processes.map((process, index) => ({
    processId: String(process.id || process._id),
    name: process.name,
    floor: process.floor || process.name,
    sortOrder: index + 1,
    receivedQty: 0,
    completedQty: 0,
    transferredQty: 0,
  }));
};

/**
 * Releases an order on the revision it is given. Later publishes do not move it.
 * @param {object} body
 */
export const releaseOrder = async (body, _params, user) => {
  const floors = await snapshotFloors(body);
  if (floors[0]) floors[0].receivedQty = body.targetQty;
  const order = await ProductionOrder.create({
    orderNumber: await allocateOrderNumber(),
    orderDate: new Date(),
    buyer: body.buyer || '',
    requiredBy: body.requiredBy || null,
    itemId: body.itemId,
    productionType: body.productionType,
    revisionId: body.revisionId,
    targetQty: body.targetQty,
    priority: body.priority || 'Medium',
    orderNote: body.orderNote || '',
    currentFloor: floors[0]?.floor || '',
    floors,
    segments: [{ revisionId: body.revisionId, qty: body.targetQty, completedQty: 0 }],
    status: 'released',
  });
  await writeOrderLog(
    {
      action: 'released',
      orderId: order.id,
      entityType: 'order',
      entityCode: order.orderNumber,
      quantity: body.targetQty,
      remarks: body.orderNote || '',
    },
    user
  );
  return order;
};

/**
 * Moves only the unfinished quantity onto a new revision.
 * @param {string} orderId
 * @param {{ revisionId: string, remainingQty: number }} body
 */
export const amendOrder = async (orderId, body, user) => {
  const order = await ProductionOrder.findById(orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Production order not found');
  if (order.status === 'pending') {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Release the order before amending it');
  }
  const line = body.lineId ? order.lines.id(body.lineId) : null;
  if (body.lineId && !line) throw new ApiError(httpStatus.NOT_FOUND, 'Order line not found');
  const segments = line && line.segments.length ? line.segments : order.segments;
  if (!segments.length) throw new ApiError(httpStatus.BAD_REQUEST, 'This order has no revision segment');
  const current = segments[segments.length - 1];
  const finished = current.completedQty;
  const remaining = Number(body.remainingQty);
  if (Number.isNaN(remaining) || remaining < 0) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Remaining quantity is required');
  }
  current.qty = finished;
  segments.push({ revisionId: body.revisionId, qty: remaining, completedQty: 0 });
  if (line) {
    line.revisionId = body.revisionId;
    if (!order.segments.length || order.lines.length === 1) {
      order.segments = line.segments.map((segment) => ({
        revisionId: segment.revisionId,
        qty: segment.qty,
        completedQty: segment.completedQty,
      }));
    }
    if (line.pinId && line.scopeId && mongoose.Types.ObjectId.isValid(body.revisionId)) {
      const pin = await createPin({
        scopeId: line.scopeId,
        revisionId: body.revisionId,
        kind: 'amendment',
        quantity: remaining,
        completedQuantity: 0,
        parentPinId: line.pinId,
        note: order.orderNumber || '',
        actorId: user && user._id ? user._id : null,
      });
      line.pinId = pin.pin.id;
    }
  }
  order.revisionId = body.revisionId;
  await order.save();
  await writeOrderLog(
    {
      action: 'amend',
      orderId: order.id,
      entityType: 'order',
      entityCode: order.orderNumber || '',
      quantity: remaining,
      remarks: body.revisionId,
    },
    user
  );
  return order;
};

/**
 * Factory append. The cloud cannot post a completion. The same eventId is one row.
 * @param {object} body
 * @param {object} [_params]
 * @param {object | null} [user]
 */
export const completeStage = async (body, _params, user) => {
  if (body.site === 'cloud') {
    throw new ApiError(httpStatus.FORBIDDEN, 'Cloud cannot post a floor completion');
  }
  const existing = await FloorCompletion.findOne({ eventId: body.eventId });
  if (existing) return existing;
  const order = await ProductionOrder.findById(body.orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Production order not found');
  if (order.status === 'pending') {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Release the order before floor work');
  }
  if (order.status === 'on-hold') {
    throw new ApiError(httpStatus.BAD_REQUEST, 'This order is on hold');
  }
  if ((order.lines || []).length > 1 && !body.lineId) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Choose an order line');
  }
  const floors = order.floors || [];
  if (floors.length && body.stage !== order.currentFloor) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'This order is not on that floor');
  }
  const operatorId = body.operatorId || (user ? String(user.id || user._id || '') : '');
  return runTransaction(async (session) => {
    const [completion] = await FloorCompletion.create([{ ...body, operatorId, lineId: body.lineId || null }], sessionOptions(session));
    const step = floors.find((row) => row.floor === body.stage);
    if (step) step.completedQty += body.qty;
    const segment = order.segments[order.segments.length - 1];
    if (segment) segment.completedQty += body.qty;
    const line = body.lineId ? order.lines.id(body.lineId) : order.lines.length === 1 ? order.lines[0] : null;
    if (body.lineId && !line) throw new ApiError(httpStatus.BAD_REQUEST, 'Order line not found');
    if (line) {
      const lineStep = (line.floors || []).find((row) => row.floor === body.stage);
      if (lineStep) lineStep.completedQty += body.qty;
      const lineSegment = line.segments[line.segments.length - 1];
      if (lineSegment) lineSegment.completedQty += body.qty;
    }
    if (order.status === 'released' || order.status === 'amended') order.status = 'in-progress';
    let toFloor = order.currentFloor || body.stage;
    if (step && step.completedQty >= order.targetQty) {
      const index = floors.findIndex((row) => row.floor === body.stage);
      if (!floors[index + 1]) {
        order.status = 'closed';
        toFloor = '';
      }
    }
    await order.save(sessionOptions(session));
    await writeOrderLog(
      {
        action: 'floor-complete',
        orderId: order.id,
        entityType: 'order',
        entityCode: body.stage,
        quantity: body.qty,
        fromLocation: body.stage,
        toLocation: toFloor,
        remarks: body.remarks || body.machineBarcode || '',
      },
      user,
      session
    );
    return completion;
  });
};

/**
 * Sends finished quantity to the next floor as a bundle barcode. The next floor does not receive it yet.
 * @param {string} orderId
 * @param {{ qty: number, remarks?: string }} body
 * @param {object | null} [user]
 */
export const transferBundle = async (orderId, body, user) => {
  const order = await ProductionOrder.findById(orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Production order not found');
  const floors = order.floors || [];
  const index = floors.findIndex((row) => row.floor === order.currentFloor);
  const step = floors[index];
  const next = floors[index + 1];
  if (!step || !next) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'This floor has no next process');
  }
  const qty = Number(body.qty);
  const available = (step.completedQty || 0) - (step.transferredQty || 0);
  if (!qty || qty < 1 || qty > available) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Transfer quantity is above the finished quantity still on this floor');
  }
  return runTransaction(async (session) => {
    let lastQuery = PieceBundle.findOne({ orderId: order.id }).sort({ number: -1 });
    if (session) lastQuery = lastQuery.session(session);
    const last = await lastQuery;
    const [bundle] = await PieceBundle.create(
      [
        {
          orderId: order.id,
          lineId: body.lineId || null,
          number: (last?.number || 0) + 1,
          qty,
          closed: true,
          barcode: nextCode('BD'),
          fromFloor: step.floor,
          toFloor: next.floor,
          status: 'in-transit',
        },
      ],
      sessionOptions(session)
    );
    step.transferredQty += qty;
    await order.save(sessionOptions(session));
    await writeOrderLog(
      {
        action: 'bundle-transfer',
        orderId: order.id,
        entityType: 'bundle',
        entityCode: bundle.barcode,
        quantity: qty,
        fromLocation: step.floor,
        toLocation: next.floor,
        remarks: body.remarks || '',
      },
      user,
      session
    );
    return bundle;
  });
};

/**
 * The next floor scans the bundle barcode. That is when the order moves.
 * @param {{ barcode: string, stage: string }} body
 * @param {object} [_params]
 * @param {object | null} [user]
 */
export const receiveBundle = async (body, _params, user) => {
  const bundle = await PieceBundle.findOne({ barcode: body.barcode });
  if (!bundle || bundle.status !== 'in-transit') {
    throw new ApiError(httpStatus.BAD_REQUEST, 'This barcode is not a bundle in transit');
  }
  if (bundle.toFloor !== body.stage) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'This bundle is not for that floor');
  }
  const order = await ProductionOrder.findById(bundle.orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Production order not found');
  const step = (order.floors || []).find((row) => row.floor === body.stage);
  if (!step) throw new ApiError(httpStatus.BAD_REQUEST, 'This bundle is not for that floor');
  return runTransaction(async (session) => {
    step.receivedQty += bundle.qty;
    bundle.status = 'received';
    await bundle.save(sessionOptions(session));
    order.currentFloor = body.stage;
    if (order.status === 'released') order.status = 'in-progress';
    await order.save(sessionOptions(session));
    await writeOrderLog(
      {
        action: 'bundle-receive',
        orderId: order.id,
        entityType: 'bundle',
        entityCode: bundle.barcode,
        quantity: bundle.qty,
        fromLocation: bundle.fromFloor,
        toLocation: body.stage,
        remarks: '',
      },
      user,
      session
    );
    return bundle;
  });
};

/**
 * The 61st piece opens the next bundle. A bundle closes at 60.
 * @param {{ orderId: string, rollBarcode?: string, barcode?: string }} body
 */
export const recordPiece = async (body) => {
  let bundle = await PieceBundle.findOne({ orderId: body.orderId, closed: false }).sort({ number: -1 });
  if (!bundle || bundle.qty >= BUNDLE_SIZE) {
    const last = await PieceBundle.findOne({ orderId: body.orderId }).sort({ number: -1 });
    bundle = await PieceBundle.create({
      orderId: body.orderId,
      number: (last?.number || 0) + 1,
      qty: 0,
      closed: false,
    });
  }
  const piece = await CutPiece.create({
    barcode: body.barcode || nextCode('PC'),
    orderId: body.orderId,
    lineId: body.lineId || null,
    rollBarcode: body.rollBarcode || '',
    bundleId: bundle.id,
  });
  bundle.qty += 1;
  if (bundle.qty >= BUNDLE_SIZE) bundle.closed = true;
  await bundle.save();
  return piece;
};

/**
 * Stores a short last bundle at the counted quantity.
 * @param {{ orderId: string, qty: number }} body
 */
export const closePartialBundle = async (body) => {
  if (body.qty < 1 || body.qty > BUNDLE_SIZE) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Partial bundle qty must be 1 to 60');
  }
  const last = await PieceBundle.findOne({ orderId: body.orderId }).sort({ number: -1 });
  return PieceBundle.create({
    orderId: body.orderId,
    number: (last?.number || 0) + 1,
    qty: body.qty,
    closed: true,
  });
};

/**
 * Horizontal hemming refuses a bundle that checking did not mark good.
 * @param {string} bundleId
 */
export const hemBundle = async (bundleId) => {
  const bundle = await PieceBundle.findById(bundleId);
  if (!bundle) throw new ApiError(httpStatus.NOT_FOUND, 'Bundle not found');
  if (!bundle.checkedGood) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Bundle checking has not marked this bundle good');
  }
  return bundle;
};

/**
 * Sends route quantities to separate upcoming lists.
 * @param {string} bundleId
 * @param {{ normal: number, embroidery: number, sticker: number }} split
 */
export const breakBundle = async (bundleId, split) => {
  const bundle = await PieceBundle.findById(bundleId);
  if (!bundle) throw new ApiError(httpStatus.NOT_FOUND, 'Bundle not found');
  const total = (split.normal || 0) + (split.embroidery || 0) + (split.sticker || 0);
  if (total !== bundle.qty) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Route split must equal the bundle quantity');
  }
  bundle.routeSplit = split;
  await bundle.save();
  return bundle;
};

/**
 * Records thread use without editing the pinned BOM.
 * @param {object} body
 */
export const recordThreadUse = async (body) => ThreadUse.create(body);

/**
 * @param {string} bundleId
 * @param {boolean} good
 */
export const markBundleChecked = async (bundleId, good) => {
  const bundle = await PieceBundle.findById(bundleId);
  if (!bundle) throw new ApiError(httpStatus.NOT_FOUND, 'Bundle not found');
  bundle.checkedGood = good;
  await bundle.save();
  return bundle;
};
