import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import { CutPiece, ProductionOrder } from '../../models/production.model.js';
import { FabricRoll, StockMovement } from '../../models/store.model.js';
import { actorOf, writeOrderLog } from '../orderLog.service.js';
import { completedRollsFromLogs } from './floorCompleted.js';
import { rackOfType } from './bundleFloor.js';

const OPEN = new Set(['released', 'in-progress', 'amended']);
const ISSUED = new Set(['issued', 'on-floor']);

/**
 * Active floor-roll rack on the roll-validity floor only (RQV). Other floors are rejected.
 * @param {string} rackCode
 */
const rollValidityRack = async (rackCode) => {
  const rack = await rackOfType(rackCode, 'floor-roll', 'This rack is not for rolls');
  if (rack.floor !== 'roll-validity') {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Pick a roll-validity rack (RQV), not another floor');
  }
  return rack;
};

/**
 * Start of the local day, for the pass and reject tiles.
 */
const startOfToday = () => {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return start;
};

/**
 * Latest issue of each roll that still points at an order.
 */
const latestIssues = async () => {
  const issues = await StockMovement.find({ kind: 'issue', entityType: 'roll', orderId: { $ne: null } })
    .sort({ createdAt: -1 })
    .limit(500)
    .lean();
  const latest = new Map();
  for (const row of issues) {
    if (!latest.has(row.entityId)) latest.set(row.entityId, row);
  }
  return latest;
};

/**
 * Issued rolls waiting for a production rack, rolls on that rack waiting for QC, and today's counts.
 */
export const upcomingRollQc = async () => {
  const latest = await latestIssues();
  const barcodes = [...latest.keys()];
  const start = startOfToday();
  const [rolls, cutRolls, returns, orders, passedToday, rejectedToday] = await Promise.all([
    FabricRoll.find({ barcode: { $in: barcodes }, status: { $in: [...ISSUED] } }).lean(),
    CutPiece.distinct('rollBarcode', { rollBarcode: { $in: barcodes } }),
    StockMovement.find({ entityType: 'roll', entityId: { $in: barcodes }, kind: 'return-to-rack' })
      .select('entityId createdAt')
      .lean(),
    ProductionOrder.find({ _id: { $in: [...new Set([...latest.values()].map((row) => String(row.orderId)))] } }),
    FabricRoll.countDocuments({ floorQcStatus: 'passed', floorQcAt: { $gte: start } }),
    FabricRoll.countDocuments({ floorQcStatus: 'rejected', floorQcAt: { $gte: start } }),
  ]);
  const rollByCode = new Map(rolls.map((row) => [row.barcode, row]));
  const cutSet = new Set(cutRolls.filter(Boolean));
  const orderById = new Map(orders.map((order) => [String(order.id), order]));
  const results = [];
  const issued = [];
  const rejected = [];
  for (const [barcode, issue] of latest) {
    const roll = rollByCode.get(barcode);
    const order = orderById.get(String(issue.orderId));
    if (!roll || !order || !OPEN.has(order.status) || cutSet.has(barcode)) continue;
    const sentBack = returns.some(
      (row) => row.entityId === barcode && new Date(row.createdAt).getTime() > new Date(issue.createdAt).getTime()
    );
    if (sentBack) continue;
    const line = (order.lines || []).find((item) => String(item._id || item.id) === String(issue.lineId));
    const row = {
      rollBarcode: barcode,
      rollCode: roll.rollCode || '',
      orderId: String(order.id),
      orderNumber: order.orderNumber || '',
      lineId: issue.lineId || '',
      factoryCode: line?.factoryCode || '',
      articleName: line?.articleName || '',
      fabricName: issue.fabricName || roll.fabricName || '',
      qtyMeters: Number(issue.qtyMeters) || Number(roll.qtyMeters) || 0,
      issuedAt: issue.createdAt,
      floorQcStatus: roll.floorQcStatus || 'pending',
      floorQcBy: roll.floorQcBy || '',
      floorQcAt: roll.floorQcAt || null,
      floorQcRemarks: roll.floorQcRemarks || '',
      productionRackCode: roll.productionRackCode || '',
    };
    if (roll.floorQcStatus === 'rejected') {
      if (rejected.length < 200) rejected.push(row);
    } else if (roll.floorQcStatus !== 'passed' && row.productionRackCode && results.length < 200) {
      results.push(row);
    } else if (roll.floorQcStatus !== 'passed' && !row.productionRackCode && issued.length < 200) {
      issued.push(row);
    }
  }
  const completed = await completedRollsFromLogs(['roll-valid', 'roll-not-valid']);
  return {
    results,
    issued,
    rejected,
    completed,
    counts: {
      waiting: results.length,
      issued: issued.length,
      rejected: rejected.length,
      passedToday,
      rejectedToday,
      completed: completed.length,
    },
  };
};

/**
 * The open issue for this roll, or an error the operator can act on.
 * @param {string} scanned
 * @param {string} [orderId]
 */
const loadIssuedRoll = async (scanned, orderId) => {
  if (!scanned) throw new ApiError(httpStatus.BAD_REQUEST, 'Roll barcode is required');
  const roll = await FabricRoll.findOne({ $or: [{ barcode: scanned }, { rollCode: scanned }] });
  if (!roll) throw new ApiError(httpStatus.NOT_FOUND, 'Roll not found');
  if (!ISSUED.has(roll.status)) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'This roll is not issued to an open order');
  }
  const already = await CutPiece.countDocuments({ rollBarcode: roll.barcode });
  if (already) throw new ApiError(httpStatus.BAD_REQUEST, 'This roll is already cut');
  const issue = await StockMovement.findOne({
    entityType: 'roll',
    entityId: roll.barcode,
    kind: 'issue',
    orderId: { $ne: null },
  }).sort({ createdAt: -1 });
  if (!issue) throw new ApiError(httpStatus.BAD_REQUEST, 'This roll is not issued to an open order');
  const returned = await StockMovement.findOne({
    entityType: 'roll',
    entityId: roll.barcode,
    kind: 'return-to-rack',
    createdAt: { $gt: issue.createdAt },
  });
  if (returned) throw new ApiError(httpStatus.BAD_REQUEST, 'This roll was returned to the rack');
  if (orderId && String(issue.orderId) !== String(orderId)) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'This roll is not issued to that order');
  }
  const order = await ProductionOrder.findById(issue.orderId);
  if (!order || !OPEN.has(order.status)) throw new ApiError(httpStatus.BAD_REQUEST, 'This order is not open');
  return { roll, issue, order };
};

/**
 * @param {import('mongoose').Document} roll
 * @param {import('mongoose').Document} order
 */
const decisionPayload = (roll, order) => ({
  rollBarcode: roll.barcode,
  rollCode: roll.rollCode || '',
  orderId: String(order.id),
  orderNumber: order.orderNumber || '',
  floorQcStatus: roll.floorQcStatus,
  floorQcBy: roll.floorQcBy || '',
  floorQcAt: roll.floorQcAt || null,
  floorQcRemarks: roll.floorQcRemarks || '',
  productionRackCode: roll.productionRackCode || '',
});

/**
 * Puts one issued roll on a floor-roll rack. QC picks it off that rack later.
 * @param {{ rollBarcode?: string, rackCode?: string }} body
 * @param {object} [_params]
 * @param {object | null} [user]
 */
export const placeIssuedRoll = async (body, _params, user) => {
  const { roll, issue, order } = await loadIssuedRoll(String(body.rollBarcode || '').trim(), body.orderId);
  if (roll.floorQcStatus === 'rejected') {
    throw new ApiError(httpStatus.BAD_REQUEST, 'A roll marked not valid cannot go on a production rack');
  }
  if (roll.floorQcStatus === 'passed') {
    throw new ApiError(httpStatus.BAD_REQUEST, 'This roll is already marked valid for production');
  }
  const rack = await rollValidityRack(body.rackCode);
  if (roll.productionRackCode === rack.code) {
    return { ...decisionPayload(roll, order), alreadyThere: true, rackName: rack.name || '' };
  }
  const fromRack = roll.productionRackCode || '';
  roll.productionRackCode = rack.code;
  await roll.save();
  await writeOrderLog(
    {
      action: 'roll-racked',
      orderId: order.id,
      entityType: 'roll',
      entityCode: roll.barcode,
      quantity: Number(issue.qtyMeters) || Number(roll.qtyMeters) || 1,
      fromLocation: fromRack,
      toLocation: rack.code,
      remarks: '',
    },
    user
  );
  return { ...decisionPayload(roll, order), alreadyThere: false, rackName: rack.name || '' };
};

/**
 * Passes or rejects one issued roll. A pass places it on a roll-validity rack for cutting.
 * @param {{ orderId?: string, rollBarcode?: string, remarks?: string, rackCode?: string }} body
 * @param {object} [_params]
 * @param {object | null} [user]
 * @param {boolean} passed
 */
const decide = async (body, _params, user, passed) => {
  const { roll, issue, order } = await loadIssuedRoll(String(body.rollBarcode || '').trim(), body.orderId);
  if (passed && roll.floorQcStatus === 'passed') return decisionPayload(roll, order);
  if (passed && roll.floorQcStatus === 'rejected') {
    throw new ApiError(httpStatus.BAD_REQUEST, 'A roll marked not valid cannot be marked valid');
  }
  if (!passed && roll.floorQcStatus === 'rejected') return decisionPayload(roll, order);
  if (!passed && roll.floorQcStatus === 'passed') {
    throw new ApiError(httpStatus.BAD_REQUEST, 'This roll is already marked valid for production');
  }

  const actor = actorOf(user);
  const fromRack = roll.productionRackCode || '';
  let toLocation = 'not-valid';

  if (passed) {
    const rack = await rollValidityRack(body.rackCode);
    roll.productionRackCode = rack.code;
    toLocation = rack.code;
  } else {
    roll.productionRackCode = '';
  }

  roll.floorQcStatus = passed ? 'passed' : 'rejected';
  roll.floorQcBy = actor.userName || actor.userId || '';
  roll.floorQcAt = new Date();
  roll.floorQcRemarks = String(body.remarks || '').trim().slice(0, 500);
  await roll.save();
  await writeOrderLog(
    {
      action: passed ? 'roll-valid' : 'roll-not-valid',
      orderId: order.id,
      entityType: 'roll',
      entityCode: roll.barcode,
      quantity: Number(issue.qtyMeters) || Number(roll.qtyMeters) || 1,
      fromLocation: fromRack,
      toLocation,
      remarks: roll.floorQcRemarks,
    },
    user
  );
  return decisionPayload(roll, order);
};

/**
 * @param {{ orderId?: string, rollBarcode?: string, remarks?: string }} body
 * @param {object} [_params]
 * @param {object | null} [user]
 */
export const passRollQc = (body, _params, user) => decide(body, _params, user, true);

/**
 * @param {{ orderId?: string, rollBarcode?: string, remarks?: string }} body
 * @param {object} [_params]
 * @param {object | null} [user]
 */
export const rejectRollQc = (body, _params, user) => decide(body, _params, user, false);
