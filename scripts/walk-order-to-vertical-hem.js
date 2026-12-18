/**
 * Walks one released production order from fabric issue to vertical hemming.
 * Stops with half-moon pieces waiting on a vertical-hemming rack.
 *
 *   NODE_ENV=development ORDER_NUMBER=ORD-000008 node --disable-warning=DEP0170 scripts/walk-order-to-vertical-hem.js
 */
import mongoose from 'mongoose';
import cfg from '../src/config/config.js';
import { CutPiece, ProductionOrder } from '../src/models/production.model.js';
import { FabricRoll, StockMovement } from '../src/models/store.model.js';
import { releaseDraft } from '../src/services/production/orderRaise.service.js';
import { completeFabricIssue, issueFabricRoll } from '../src/services/factory/fabricIssue.service.js';
import { placeIssuedRoll, passRollQc } from '../src/services/production/rollQc.service.js';
import { cutRoll, placePieces } from '../src/services/production/verticalCut.service.js';
import { placeSelvage, startSelvage } from '../src/services/production/selvage.service.js';
import { placeHalfMoon, startHalfMoon } from '../src/services/production/halfMoon.service.js';
import { upcomingVerticalHem } from '../src/services/production/verticalHem.service.js';

const ORDER_NUMBER = process.env.ORDER_NUMBER || 'ORD-000008';
const ROLL_RACK = process.env.ROLL_RACK || 'RQV-RCK-01';
const SELVAGE_RACK = process.env.SELVAGE_RACK || 'SEL-RCK-01';
const HALF_MOON_RACK = process.env.HALF_MOON_RACK || 'HM-RCK-01';
const VERTICAL_HEM_RACK = process.env.VERTICAL_HEM_RACK || 'VH-RCK-01';
const CUT_MACHINE = process.env.CUT_MACHINE || 'VTC-MCH-01';
const SELVAGE_MACHINE = process.env.SELVAGE_MACHINE || 'SEL-MCH-01';
const HALF_MOON_MACHINE = process.env.HALF_MOON_MACHINE || 'HM-MCH-01';

/** Actor stamped on order logs so walk steps are not anonymous. */
const WALK_USER = { id: 'walk-script', name: 'Walk Script' };

/**
 * Logs a step with optional detail.
 * @param {string} message
 * @param {unknown} [extra]
 */
function log(message, extra) {
  const tail = extra === undefined ? '' : ` ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`;
  console.log(`[walk] ${message}${tail}`);
}

/**
 * Required metres for the pinned fabric line.
 * @param {object} line
 * @returns {number}
 */
function requiredMetres(line) {
  const bom = line?.snapshot?.fabricBom?.[0];
  return (Number(line?.quantity) || 0) * (Number(bom?.metresPerPiece) || 0);
}

/**
 * Latest issue of this roll that has not been returned.
 * @param {string} barcode
 * @param {string} orderId
 */
async function openIssue(barcode, orderId) {
  const issue = await StockMovement.findOne({
    entityType: 'roll',
    entityId: barcode,
    kind: 'issue',
    orderId,
  }).sort({ createdAt: -1 });
  if (!issue) return null;
  const returned = await StockMovement.findOne({
    entityType: 'roll',
    entityId: barcode,
    kind: 'return-to-rack',
    createdAt: { $gt: issue.createdAt },
  });
  return returned ? null : issue;
}

/**
 * Issues stored rolls until the line has enough metres.
 * @param {import('mongoose').Document} order
 * @param {object} line
 * @returns {Promise<string[]>}
 */
async function issueEnoughFabric(order, line) {
  const bom = line.snapshot?.fabricBom?.[0];
  if (!bom?.bomLineId) throw new Error('Order line has no pinned fabric BOM');
  const need = requiredMetres(line);
  const issued = [];
  let metres = 0;

  const already = await StockMovement.find({ kind: 'issue', orderId: order.id, lineId: String(line.id) }).lean();
  for (const row of already) {
    const stillOpen = await openIssue(row.entityId, order.id);
    if (!stillOpen) continue;
    issued.push(row.entityId);
    metres += Number(row.qtyMeters) || 0;
  }
  if (metres >= need && issued.length) {
    log('fabric already issued', { rolls: issued, metres });
    return issued;
  }

  const rolls = await FabricRoll.find({
    fabricId: bom.fabricCatalogId,
    status: 'stored',
    qcStatus: 'passed',
  }).sort({ currentQtyMeters: 1, qtyMeters: 1 });

  for (const roll of rolls) {
    if (metres >= need) break;
    await issueFabricRoll(
      {
        orderId: String(order.id),
        lineId: String(line.id),
        bomLineId: String(bom.bomLineId),
        rollBarcode: roll.barcode,
        eventId: `walk-issue-${order.orderNumber}-${roll.barcode}`,
      },
      WALK_USER
    );
    issued.push(roll.barcode);
    metres += Number(roll.currentQtyMeters ?? roll.qtyMeters) || 0;
    log('issued roll', { barcode: roll.barcode, rollCode: roll.rollCode, metres });
  }

  if (metres < need) throw new Error(`Need ${need} m of ${bom.fabricName}, issued ${metres} m`);
  return issued;
}

/**
 * Puts an issued roll on a roll-validity rack and marks it valid.
 * @param {string} orderId
 * @param {string} rollBarcode
 */
async function makeRollReadyToCut(orderId, rollBarcode) {
  const roll = await FabricRoll.findOne({ barcode: rollBarcode });
  if (!roll) throw new Error(`Roll ${rollBarcode} not found`);
  if (roll.floorQcStatus === 'passed') {
    log('roll already valid', rollBarcode);
    return;
  }
  if (!roll.productionRackCode) {
    await placeIssuedRoll({ orderId, rollBarcode, rackCode: ROLL_RACK }, {}, WALK_USER);
    log('roll on validity rack', { rollBarcode, rack: ROLL_RACK });
  }
  await passRollQc({ orderId, rollBarcode, remarks: 'walk to vertical hem' }, {}, WALK_USER);
  log('roll valid', rollBarcode);
}

/**
 * Cuts the roll if it is still whole, then racks every piece for selvage.
 * @param {string} orderId
 * @param {string} rollBarcode
 * @returns {Promise<string[]>}
 */
async function cutAndRack(orderId, rollBarcode) {
  let pieces = await CutPiece.find({ orderId, rollBarcode }).sort({ createdAt: 1 });
  if (!pieces.length) {
    const created = await cutRoll({ orderId, rollBarcode, machineBarcode: CUT_MACHINE }, {}, WALK_USER);
    pieces = created;
    log('vertical cut', pieces.map((piece) => piece.barcode));
  }
  const waiting = pieces.filter((piece) => piece.status === 'cut').map((piece) => piece.barcode);
  if (waiting.length) {
    await placePieces({ pieceBarcodes: waiting, rackCode: SELVAGE_RACK }, {}, WALK_USER);
    log('pieces on selvage rack', { rack: SELVAGE_RACK, pieces: waiting });
  }
  return pieces.map((piece) => piece.barcode);
}

/**
 * Moves one piece through selvage and half moon onto the vertical-hemming rack.
 * @param {string} barcode
 */
async function walkPieceToVerticalHem(barcode) {
  let piece = await CutPiece.findOne({ barcode });
  if (!piece) throw new Error(`Piece ${barcode} not found`);

  if ((!piece.process || piece.process === 'vertical-cut') && piece.status === 'on-rack') {
    await startSelvage({ pieceBarcodes: [barcode], rackCode: piece.rackCode, machineBarcode: SELVAGE_MACHINE }, {}, WALK_USER);
    piece = await CutPiece.findOne({ barcode });
  }
  if ((!piece.process || piece.process === 'vertical-cut') && piece.status === 'in-work') {
    await placeSelvage({ pieceBarcodes: [barcode], rackCode: HALF_MOON_RACK }, {}, WALK_USER);
    piece = await CutPiece.findOne({ barcode });
    log('selvage done', barcode);
  }

  if (piece.process === 'selvage' && piece.status === 'on-rack') {
    await startHalfMoon({ pieceBarcodes: [barcode], rackCode: piece.rackCode, machineBarcode: HALF_MOON_MACHINE }, {}, WALK_USER);
    piece = await CutPiece.findOne({ barcode });
  }
  if (piece.process === 'selvage' && piece.status === 'in-work') {
    await placeHalfMoon({ pieceBarcodes: [barcode], rackCode: VERTICAL_HEM_RACK }, {}, WALK_USER);
    piece = await CutPiece.findOne({ barcode });
    log('half moon done', { barcode, rack: VERTICAL_HEM_RACK });
  }

  if (piece.process !== 'half-moon' || piece.status !== 'on-rack') {
    throw new Error(`Piece ${barcode} stopped at ${piece.process}/${piece.status}, expected half-moon on rack`);
  }
}

/**
 * Releases, issues, cuts, and walks every piece to vertical hemming.
 */
async function main() {
  if (cfg.env !== 'development') throw new Error('NODE_ENV=development only');
  await mongoose.connect(cfg.mongoose.url, cfg.mongoose.options);
  try {
    let order = await ProductionOrder.findOne({ orderNumber: ORDER_NUMBER });
    if (!order) throw new Error(`Order ${ORDER_NUMBER} not found`);
    if (order.status === 'pending') {
      await releaseDraft(order.id, { confirm: true }, WALK_USER);
      order = await ProductionOrder.findById(order.id);
      log('released', ORDER_NUMBER);
    }

    const line = order.lines[0];
    if (!line) throw new Error('Order has no article line');

    const rollBarcodes = await issueEnoughFabric(order, line);
    for (const rollBarcode of rollBarcodes) {
      await makeRollReadyToCut(String(order.id), rollBarcode);
    }
    if (line.fabricIssueStatus !== 'completed') {
      await completeFabricIssue({ status: 'completed' }, { orderId: String(order.id), lineId: String(line.id) }, WALK_USER);
      log('fabric issue complete');
    }

    const pieceBarcodes = [];
    for (const rollBarcode of rollBarcodes) {
      pieceBarcodes.push(...(await cutAndRack(String(order.id), rollBarcode)));
    }
    for (const barcode of pieceBarcodes) {
      await walkPieceToVerticalHem(barcode);
    }

    const board = await upcomingVerticalHem();
    const waiting = (board.results || []).filter((row) => row.orderNumber === ORDER_NUMBER);
    const fresh = await ProductionOrder.findById(order.id);
    console.log('\n=== Order at vertical hemming ===');
    console.log(`Order: ${fresh.orderNumber} (${fresh.id}) status=${fresh.status} floor=${fresh.currentFloor || ''}`);
    console.log(`Rolls: ${rollBarcodes.join(', ')}`);
    console.log(`Pieces waiting: ${waiting.map((row) => `${row.barcode} @ ${row.rackCode}`).join(', ') || 'none'}`);
    console.log('Open: http://localhost:3000/production/floor/vertical-hem');
  } finally {
    await mongoose.disconnect();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
