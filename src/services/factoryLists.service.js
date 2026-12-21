import httpStatus from 'http-status';
import ApiError from '../utils/ApiError.js';
import {
  FabricLot,
  FabricRoll,
  GoodsReceipt,
  PackingList,
  PurchaseOrder,
  StockMovement,
  VendorReturn,
} from '../models/store.model.js';
import { FloorCompletion, PieceBundle, ProductionOrder, ProductionOrderLog } from '../models/production.model.js';
import { ClientOrder, DispatchBox, FactoryClient, PackingBundle } from '../models/warehouse.model.js';
import { SalesInvoice } from '../models/invoice.model.js';
import { buildRollTrack } from './factory/rollTrack.service.js';
import { attachFabricIssue } from './factory/fabricIssue.service.js';
import { realFabricBom } from './production/orderSnapshot.js';
import { rackBoard } from './factory/rackBoard.service.js';
import FabricSupplier from '../models/fabricSupplier.model.js';

export { rackBoard };

/**
 * Inclusive date range. A date-only `to` covers that whole day.
 * @param {object} query
 */
const dateRange = (query) => {
  if (!query.from && !query.to) return null;
  const range = {};
  if (query.from) range.$gte = new Date(query.from);
  if (query.to) {
    const end = new Date(query.to);
    if (String(query.to).length <= 10) end.setHours(23, 59, 59, 999);
    range.$lte = end;
  }
  return range;
};

/**
 * Assigns ORD-000001 sequence numbers before a production-order read.
 * @param {import('mongoose').Model} Model
 */
const ensureOrderNumbers = async (Model) => {
  if (Model !== ProductionOrder) return;
  const { ensureBackfillIfNeeded } = await import('./production/orderNumber.js');
  await ensureBackfillIfNeeded();
};

/**
 * Pages a mongoose model in the catalog list shape.
 * @param {import('mongoose').Model} Model
 * @param {object} filter
 * @param {{ page?: string, limit?: string, sort?: string }} query
 * @param {number} [maxLimit=100] Upper bound for the page size. Roll process needs more than 100.
 */
export const pageOf = async (Model, filter, query, maxLimit = 100) => {
  await ensureOrderNumbers(Model);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(query.limit, 10) || 20));
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const skip = (page - 1) * limit;
  const sort = query.sort === 'createdAt:asc' ? { createdAt: 1 } : { createdAt: -1 };
  const [results, totalResults] = await Promise.all([
    Model.find(filter).sort(sort).skip(skip).limit(limit),
    Model.countDocuments(filter),
  ]);
  return {
    results,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(totalResults / limit)),
    totalResults,
  };
};

/**
 * @param {object} query
 */
export const searchFilter = (query, fields) => {
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.qcStatus) filter.qcStatus = query.qcStatus;
  if (query.poId) filter.poId = query.poId;
  if (query.lotId) filter.lotId = query.lotId;
  if (query.search && fields.length) {
    const pattern = new RegExp(String(query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = fields.map((field) => ({ [field]: pattern }));
  }
  return filter;
};

/**
 * Tear weight in kilograms from the fabric supplier named on the purchase order.
 * The order stores the supplier name, not the supplier id. A missing supplier or a blank tear weight is null.
 * @param {string} supplierName
 * @returns {Promise<number|null>}
 */
async function supplierTearWeight(supplierName) {
  const name = String(supplierName || '').trim();
  if (!name) return null;
  const pattern = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  const supplier = await FabricSupplier.findOne({ name: pattern }).select('tearWeight').lean();
  const weight = supplier?.tearWeight;
  return typeof weight === 'number' && Number.isFinite(weight) ? weight : null;
}

/**
 * One purchase order for the edit screen, plus the selected supplier's tear weight.
 * @param {string} poId
 */
export const getPurchaseOrder = async (poId) => {
  const order = await PurchaseOrder.findById(poId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Purchase order not found');
  const tearWeight = await supplierTearWeight(order.supplierName);
  return { ...order.toJSON(), supplierTearWeight: tearWeight };
};

/**
 * Packlist quantity already recorded against each purchase order.
 * @param {import('mongoose').Document[]} orders
 */
async function receivedQuantityByPo(orders) {
  const received = new Map();
  const poIds = orders.map((order) => order._id);
  if (!poIds.length) return received;
  const lots = await FabricLot.find({ poId: { $in: poIds } }).select('_id poId').lean();
  if (!lots.length) return received;
  const lotToPo = new Map(lots.map((lot) => [String(lot._id), String(lot.poId)]));
  const lists = await PackingList.find({ lotId: { $in: lots.map((lot) => lot._id) } }).select('lotId quantity').lean();
  lists.forEach((list) => {
    const poId = lotToPo.get(String(list.lotId));
    if (!poId) return;
    received.set(poId, (received.get(poId) || 0) + (list.quantity || 0));
  });
  return received;
}

/**
 * Quantity already weighed in on goods receipts, in the same unit as the order line.
 * @param {import('mongoose').Document[]} orders
 */
async function goodsReceivedByPo(orders) {
  const received = new Map();
  const needRolls = [];
  orders.forEach((order) => {
    const fromLots = (order.receivedLots || []).reduce(
      (sum, lot) => sum + (lot.lines || []).reduce((inner, line) => inner + (Number(line.receivedQuantity) || 0), 0),
      0
    );
    if (fromLots > 0) received.set(String(order._id), fromLots);
    else needRolls.push(order._id);
  });
  if (!needRolls.length) return received;
  const rolls = await FabricRoll.find({ poId: { $in: needRolls } }).select('poId scaleWeight').lean();
  rolls.forEach((roll) => {
    const poId = String(roll.poId);
    received.set(poId, (received.get(poId) || 0) + (Number(roll.scaleWeight) || 0));
  });
  return received;
}

/**
 * A received lot still waiting for fabric QC. Missing status counts as pending.
 */
function pendingQcLotMatch() {
  return {
    rolls: { $gt: 0 },
    $or: [{ qcStatus: 'pending' }, { qcStatus: { $exists: false } }, { qcStatus: null }],
  };
}

/** @param {object} query */
export const listPurchaseOrders = async (query) => {
  const filter = searchFilter(query, ['number', 'supplierName', 'status']);
  const purchaseDate = dateRange(query);
  if (purchaseDate) filter.purchaseDate = purchaseDate;
  if (query.statusIn) {
    filter.status = { $in: String(query.statusIn).split(',').map((status) => status.trim()).filter(Boolean) };
  } else if (query.excludeDraft === '1' && !query.status) {
    filter.status = { $ne: 'Draft' };
  }
  if (query.qcQueue === 'pending') {
    filter.status = { $in: ['Partially Received', 'Received'] };
    filter.receivedLots = { $elemMatch: pendingQcLotMatch() };
  } else if (query.qcQueue === 'done') {
    filter.receivedLots = { $elemMatch: { qcStatus: { $in: ['passed', 'held', 'rejected'] } } };
  }
  const page = await pageOf(PurchaseOrder, filter, query);
  const [received, goodsReceived] = await Promise.all([
    receivedQuantityByPo(page.results),
    goodsReceivedByPo(page.results),
  ]);
  return {
    ...page,
    results: page.results.map((order) => ({
      ...order.toJSON(),
      receivedQuantity: received.get(String(order._id)) || 0,
      goodsReceivedQuantity: goodsReceived.get(String(order._id)) || 0,
    })),
  };
};

/**
 * Receipt asks only for approved lots whose PO is already in transit or partly received.
 * @param {object} query
 */
export const listLots = async (query) => {
  const filter = searchFilter(query, []);
  if (query.transit === '1') {
    const orders = await PurchaseOrder.find({ status: { $in: ['In Transit', 'Partially Received'] } }).select('_id');
    filter.poId = { $in: orders.map((order) => order._id) };
    filter.status = 'approved';
  }
  return pageOf(FabricLot, filter, query);
};

/**
 * GRN rows plus how many rolls that receipt created.
 * @param {object} query
 */
export const listReceipts = async (query) => {
  const filter = searchFilter(query, ['number', 'supplierName']);
  const receivedDate = dateRange(query);
  if (receivedDate) filter.receivedDate = receivedDate;
  const page = await pageOf(GoodsReceipt, filter, query);
  const results = await Promise.all(
    page.results.map(async (grn) => {
      const rollCount = await FabricRoll.countDocuments({ grnId: grn._id });
      return { ...grn.toJSON(), rollCount };
    })
  );
  return { ...page, results };
};

/**
 * Packlists for one purchase order, oldest first, so the transit drawer can refill them.
 * @param {object} query
 */
export const listPackingLists = async (query) => {
  const filter = {};
  if (query.poId) {
    const lots = await FabricLot.find({ poId: query.poId }).select('_id');
    filter.lotId = { $in: lots.map((lot) => lot._id) };
  } else if (query.lotId) {
    filter.lotId = query.lotId;
  }
  const results = await PackingList.find(filter).sort({ createdAt: 1 }).limit(50);
  return { results, page: 1, limit: 50, totalPages: 1, totalResults: results.length };
};

/**
 * One roll with purchase context and its event timeline.
 * @param {string} code
 */
export const trackRoll = (code) => buildRollTrack(code);

/**
 * Purchase orders that still have QC-rejected rolls waiting for a challan.
 */
export const listReturnQueue = async () => {
  const rolls = await FabricRoll.find({ qcStatus: 'rejected', status: { $ne: 'returned-to-vendor' } }).sort({ rollCode: 1 }).limit(500);
  const poIds = [...new Set(rolls.map((roll) => String(roll.poId)))];
  const orders = poIds.length ? await PurchaseOrder.find({ _id: { $in: poIds } }) : [];
  const held = new Set();
  orders.forEach((order) => {
    (order.receivedLots || []).forEach((lot) => {
      if (lot.qcStatus === 'held') held.add(`${String(order._id)}:${lot.lotNumber}`);
    });
  });
  const openRolls = rolls.filter((roll) => !held.has(`${String(roll.poId)}:${roll.receivedLotNumber}`));
  const openPoIds = new Set(openRolls.map((roll) => String(roll.poId)));
  return { orders: orders.filter((order) => openPoIds.has(String(order._id))), rolls: openRolls };
};

/** @param {object} query */
export const listVendorReturns = (query) => {
  const filter = searchFilter(query, ['reason', 'challanNumber', 'poNumber', 'supplierName']);
  const issuedAt = dateRange(query);
  if (issuedAt) filter.issuedAt = issuedAt;
  return pageOf(VendorReturn, filter, query);
};

/**
 * Rolls whose latest movement lands on this rack. Occupancy stays derived.
 * @param {string} rackCode
 */
export const rollsOnRack = async (rackCode) => {
  const rows = await StockMovement.find({ entityType: 'roll' }).sort({ createdAt: 1 });
  const latest = new Map();
  rows.forEach((row) => latest.set(row.entityId, row));
  const barcodes = [];
  latest.forEach((row, barcode) => {
    if (row.toLocation === rackCode) barcodes.push(barcode);
  });
  const rolls = barcodes.length ? await FabricRoll.find({ barcode: { $in: barcodes } }) : [];
  const logs = barcodes.length
    ? await ProductionOrderLog.find({ entityType: 'roll', entityCode: { $in: barcodes } }).sort({ at: -1 })
    : [];
  const lastLog = new Map();
  logs.forEach((log) => {
    if (!lastLog.has(log.entityCode)) lastLog.set(log.entityCode, log);
  });
  const poIds = [...new Set(rolls.map((roll) => String(roll.poId || '')).filter(Boolean))];
  const orders = poIds.length ? await PurchaseOrder.find({ _id: { $in: poIds } }).select('number') : [];
  const poNumbers = new Map(orders.map((order) => [String(order._id), order.number]));
  const results = rolls.map((roll) => {
    const log = lastLog.get(roll.barcode);
    const movement = latest.get(roll.barcode);
    return {
      ...roll.toJSON(),
      poNumber: poNumbers.get(String(roll.poId)) || '',
      lastUser: log?.userName || '',
      lastAt: log?.at || movement?.createdAt || null,
    };
  });
  const historyRows = await StockMovement.find({
    entityType: 'roll',
    $or: [{ toLocation: rackCode }, { kind: 'relocate', fromLocation: rackCode }],
  })
    .sort({ createdAt: -1 })
    .limit(40);
  const history = historyRows.map((row) => ({
    id: String(row._id),
    barcode: row.entityId,
    kind: row.kind,
    fromLocation: row.fromLocation || '',
    toLocation: row.toLocation || '',
    at: row.createdAt,
  }));
  return { rackCode, results, history, totalResults: results.length };
};

/**
 * Start action that usually precedes a done/place row (used to fill blank fromLocation).
 */
const START_ACTION_FOR = {
  'selvage-done': 'selvage-start',
  'half-moon-done': 'half-moon-start',
  'vertical-hem-done': 'vertical-hem-start',
  'horizontal-hem-done': 'horizontal-hem-start',
  'thread-cut-done': 'thread-cut-start',
  'embroidery-done': 'embroidery-start',
  'embroidery-thread-cut-done': 'embroidery-thread-start',
  'iron-done': 'iron-start',
  'iron-after-done': 'iron-after-start',
  'iron-after-start': 'embroidery-thread-cut-done',
  'bundle-place': 'single-piece-cut',
  'piece-place': 'vertical-cut',
  'single-piece-cut': 'single-piece-start',
};

const STATIONARY_ACTIONS = new Set([
  'bundle-check',
  'bundle-check-inspect',
  'final-qc',
  'final-qc-inspect',
  'final-checking',
  'final-checking-inspect',
  'fabric-issue-complete',
  'fabric-issue-bypass',
]);

/**
 * Fills blank from/to on older rows using the entity's prior movement, for display only.
 * @param {object[]} rows
 * @param {string} [orderId]
 */
const enrichOrderLogLocations = async (rows, orderId) => {
  const json = rows.map((row) => (typeof row.toJSON === 'function' ? row.toJSON() : { ...row }));
  const need = json.filter((row) => row.entityCode && (!row.fromLocation || !row.toLocation));
  if (!need.length) return json;

  const codes = [...new Set(need.map((row) => row.entityCode))];
  const priorFilter = {
    entityCode: { $in: codes },
    $or: [{ toLocation: { $nin: ['', null] } }, { fromLocation: { $nin: ['', null] } }],
  };
  if (orderId) priorFilter.orderId = orderId;
  const priors = await ProductionOrderLog.find(priorFilter)
    .select('entityCode action fromLocation toLocation at')
    .sort({ at: -1 })
    .limit(2000)
    .lean();

  return json.map((row) => {
    if (!row.entityCode || (row.fromLocation && row.toLocation)) return row;
    const at = row.at ? new Date(row.at).getTime() : 0;
    const earlier = priors.filter(
      (prior) => prior.entityCode === row.entityCode && (!at || new Date(prior.at).getTime() <= at)
    );

    let fromLocation = row.fromLocation || '';
    let toLocation = row.toLocation || '';

    if (STATIONARY_ACTIONS.has(row.action)) {
      const prior = earlier.find((item) => item.toLocation || item.fromLocation);
      const loc = prior?.toLocation || prior?.fromLocation || '';
      if (!fromLocation) fromLocation = loc;
      if (!toLocation) toLocation = loc || fromLocation;
    }

    if (!fromLocation) {
      const startAction = START_ACTION_FOR[row.action];
      const prior =
        (startAction && earlier.find((item) => item.action === startAction && item.toLocation)) ||
        earlier.find((item) => item.toLocation && item.action !== row.action);
      if (prior?.toLocation) fromLocation = prior.toLocation;
    }

    if (!fromLocation && !toLocation) return row;
    return { ...row, fromLocation, toLocation };
  });
};

/**
 * Activity rows for one order or the whole floor. Filters are user, action, entity, and dates.
 * @param {object} query
 */
export const listOrderLogs = async (query) => {
  const filter = {};
  if (query.orderId) filter.orderId = query.orderId;
  if (query.userId) filter.userId = query.userId;
  if (query.action) filter.action = query.action;
  if (query.entityType) filter.entityType = query.entityType;
  const at = dateRange(query);
  if (at) filter.at = at;
  const page = await pageOf(ProductionOrderLog, filter, query);
  return {
    ...page,
    results: await enrichOrderLogLocations(page.results, query.orderId),
  };
};

/**
 * Issue queue is work still waiting on fabric. Return queue is orders that already have an issued roll.
 * @param {object} filter
 * @param {string} queue
 */
async function applyFabricQueue(filter, queue) {
  if (queue === 'issue') {
    filter.status = { $in: ['released', 'in-progress', 'amended'] };
    filter.$and = [
      ...(filter.$and || []),
      {
        $or: [
          { lines: { $elemMatch: { fabricIssueStatus: { $ne: 'completed' } } } },
          { lines: { $size: 0 } },
        ],
      },
    ];
    return;
  }
  if (queue !== 'return') return;
  const issuedIds = await StockMovement.distinct('orderId', {
    kind: 'issue',
    entityType: 'roll',
    orderId: { $ne: null },
  });
  filter._id = { $in: issuedIds };
  filter.status = { $nin: ['pending', 'closed'] };
}

/**
 * Orders list. Tile counts are for the whole collection, not the current page.
 * @param {object} query
 */
export const listProductionOrders = async (query) => {
  const filter = {};
  if (query.priority) filter.priority = query.priority;
  if (query.productionType) filter.productionType = query.productionType;
  if (query.revisionId) filter.revisionId = query.revisionId;
  if (query.floor) filter.currentFloor = query.floor;
  else if (query.currentFloor) filter.currentFloor = query.currentFloor;
  if (query.fabricQueue === 'issue' || query.fabricQueue === 'return') {
    await applyFabricQueue(filter, query.fabricQueue);
  } else if (query.tile === 'pending') filter.status = { $in: ['pending', 'released'] };
  else if (query.tile === 'in-progress') filter.status = { $in: ['in-progress', 'amended'] };
  else if (query.tile === 'completed') filter.status = 'closed';
  else if (query.tile === 'on-hold') filter.status = 'on-hold';
  else if (query.status) filter.status = query.status;
  if (query.search) {
    const pattern = new RegExp(String(query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [
      { orderNumber: pattern },
      { orderNote: pattern },
      { buyer: pattern },
      { 'lines.factoryCode': pattern },
      { 'lines.articleName': pattern },
    ];
  }
  const skipHeavy = query.picklist === '1' || Boolean(query.floor);
  if (query.picklist === '1') {
    await ensureOrderNumbers(ProductionOrder);
    const limit = Math.min(200, Math.max(1, parseInt(query.limit, 10) || 100));
    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const skip = (page - 1) * limit;
    const sort = query.sort === 'createdAt:asc' ? { createdAt: 1 } : { createdAt: -1 };
    const [rows, totalResults] = await Promise.all([
      ProductionOrder.find(filter).select('orderNumber').sort(sort).skip(skip).limit(limit).lean(),
      ProductionOrder.countDocuments(filter),
    ]);
    return {
      results: rows.map((row) => ({ id: String(row._id), orderNumber: row.orderNumber || '' })),
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(totalResults / limit)),
      totalResults,
    };
  }
  if (query.floor) {
    await ensureOrderNumbers(ProductionOrder);
    const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20));
    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const skip = (page - 1) * limit;
    const sort = query.sort === 'createdAt:asc' ? { createdAt: 1 } : { createdAt: -1 };
    const [rows, totalResults] = await Promise.all([
      ProductionOrder.find(filter)
        .select('orderNumber status targetQty priority currentFloor floors productionType revisionId lines.floors lines.quantity')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      ProductionOrder.countDocuments(filter),
    ]);
    const results = rows.map((row) => {
      const lines = Array.isArray(row.lines) ? row.lines : [];
      const floors = row.floors?.length ? row.floors : lines[0]?.floors || [];
      return {
        id: String(row._id),
        orderNumber: row.orderNumber || '',
        status: row.status,
        targetQty: row.targetQty,
        priority: row.priority,
        currentFloor: row.currentFloor || '',
        productionType: row.productionType,
        revisionId: row.revisionId || '',
        floors,
        segments: [],
        lines: lines.map((line, index) => ({
          id: line._id ? String(line._id) : String(index),
          quantity: line.quantity,
          floors: line.floors || [],
        })),
      };
    });
    return {
      results,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(totalResults / limit)),
      totalResults,
    };
  }
  const { orderStatusCounts } = await import('./production/orderViews.service.js');
  const [page, counts] = await Promise.all([
    pageOf(ProductionOrder, filter, query),
    skipHeavy ? Promise.resolve(null) : orderStatusCounts(),
  ]);
  const results = skipHeavy ? page.results.map((doc) => doc.toJSON()) : await attachFabricIssue(page.results);
  return { ...page, results, ...(counts ? { counts } : {}) };
};

/**
 * Order plus the completions and bundles already recorded against it.
 * @param {string} orderId
 */
export const getProductionOrder = async (orderId) => {
  await ensureOrderNumbers(ProductionOrder);
  const order = await ProductionOrder.findById(orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Production order not found');
  const json = order.toJSON();
  for (const line of json.lines || []) {
    if (!line.snapshot?.fabricBom) continue;
    line.snapshot.fabricBom = realFabricBom(line.snapshot.fabricBom);
  }
  const oid = order.id;
  const { finalCheckingGoodSum } = await import('./production/orderProgress.js');
  const { dispatchPackForOrder } = await import('./warehouse/orderDispatch.js');
  const { floorWorkedFromLogs } = await import('./production/orderFloorActivity.js');
  const [completions, bundles, finalCheckingGood, packingBundles, dispatch] = await Promise.all([
    FloorCompletion.find({ orderId: oid }).select('stage qty lineId eventId machineBarcode createdAt').lean(),
    PieceBundle.find({ orderId: oid })
      .select('number qty closed barcode rackCode floorChecked checkedGood process status')
      .sort({ number: 1 })
      .lean(),
    finalCheckingGoodSum(oid),
    PackingBundle.find({ orderId: oid })
      .select('barcode qty pieceBundleBarcode boxBarcode onPackingRack scaleWeight updatedAt')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean(),
    dispatchPackForOrder(oid),
  ]);
  const targetQty = Number(json.targetQty) || 0;
  const floorProgress = await floorWorkedFromLogs(oid, json.floors || []);
  return {
    order: json,
    finalCheckingGood,
    packingShortfall: targetQty > finalCheckingGood ? targetQty - finalCheckingGood : 0,
    floorProgress,
    completions,
    packingBundles: packingBundles.map((row) => ({
      id: String(row._id),
      barcode: row.barcode,
      qty: row.qty,
      pieceBundleBarcode: row.pieceBundleBarcode || '',
      boxBarcode: row.boxBarcode || '',
      onPackingRack: Boolean(row.onPackingRack),
      scaleWeight: Number(row.scaleWeight) || 0,
      updatedAt: row.updatedAt,
    })),
    dispatch: dispatch || { order: null, onRack: [], pipeline: [], dispatched: [] },
    bundles: bundles.map((row) => ({
      id: String(row._id),
      number: row.number,
      qty: row.qty,
      closed: row.closed,
      barcode: row.barcode,
      rackCode: row.rackCode,
      floorChecked: row.floorChecked,
      checkedGood: row.checkedGood,
      process: row.process,
      route: row.route,
      finalGood: row.finalGood,
      status: row.status,
    })),
  };
};

/** @param {object} query */
export const listClients = (query) => pageOf(FactoryClient, searchFilter(query, ['name']), query);

/** @param {object} query */
export const listClientOrders = (query) =>
  pageOf(ClientOrder, searchFilter(query, ['clientName', 'status']), query);

/** @param {object} query */
export const listPackingBundles = (query) =>
  pageOf(PackingBundle, searchFilter(query, ['barcode']), query);

/** @param {object} query */
export const listBoxes = (query) => pageOf(DispatchBox, searchFilter(query, ['barcode', 'status']), query);

/** @param {object} query */
export const listInvoices = (query) => pageOf(SalesInvoice, searchFilter(query, ['number']), query);
