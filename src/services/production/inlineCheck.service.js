import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import { PieceBundle, ProductionOrder, ProductionOrderLog } from '../../models/production.model.js';
import Machine from '../../models/machine.model.js';
import { logBundles, rackOfType } from './bundleFloor.js';
import { txnEntityUpdate } from './floorTxn.js';
import { completedBundlesFromLogs } from './floorCompleted.js';
import { writeOrderLog } from '../orderLog.service.js';

/**
 * Active bundles rack, matched by code or barcode.
 * @param {string} scanned
 */
const bundlesRack = (scanned) => rackOfType(scanned, 'bundles', 'This rack is not for bundles');

/** Finished hemming (on rack) — legacy `inline-check` treated as hemmed. */
const AFTER_HEM = new Set(['horizontal-hem', 'inline-check']);

/** User-facing label for bundle.process when past horizontal hemming. */
const STAGE_LABEL = {
  'thread-cut': 'thread cutting',
  'final-qc': 'final QC',
  'final-qc-defect': 'final QC (defect)',
  'in-container': 'move to ground',
  ironed: 'ironing',
  broken: 'route split',
  embroidery: 'embroidery',
  'embroidery-thread-cut': 'thread cutting after embroidery',
  sticker: 'sticker',
  'iron-after': 'ironing after route',
  created: 'before horizontal hemming',
};

/**
 * @param {object} bundle
 * @returns {'during-hem' | 'after-hem'}
 */
const inlineCheckPhase = (bundle) => {
  const onMachine = Boolean(bundle.machineBarcode) && !bundle.rackCode;
  const process = bundle.process || 'created';
  if (onMachine && !AFTER_HEM.has(process)) return 'during-hem';
  return 'after-hem';
};

/**
 * Closed, floor-checked bundle that is either on the hem machine or finished on a rack.
 * @param {object} bundle
 */
const assertInlineCheckEligible = (bundle) => {
  if (!bundle.closed || !bundle.barcode) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Bundle is not closed');
  }
  if (!bundle.checkedGood) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Bundle checking has not marked this bundle good');
  }

  const process = bundle.process || 'created';
  const phase = inlineCheckPhase(bundle);

  if (phase === 'during-hem') {
    if (!bundle.machineBarcode) {
      throw new ApiError(httpStatus.BAD_REQUEST, 'This bundle is not on a hemming machine. Start horizontal hemming first.');
    }
    return phase;
  }

  if (!AFTER_HEM.has(process)) {
    if (process === 'created' && !bundle.machineBarcode) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        'This bundle has not started horizontal hemming yet. Receive it on a hemming machine, or finish hemming onto a rack first.'
      );
    }
    const stage = STAGE_LABEL[process] || process;
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      `This bundle has already left horizontal hemming (now at ${stage}). Inline checking is not available.`
    );
  }
  if (!bundle.rackCode) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'This hemmed bundle is not on a rack');
  }
  return phase;
};

/**
 * Remarks stamped on the activity row — phase keeps during-hem vs after-hem distinct.
 * @param {string} machineBarcode
 * @param {'during-hem' | 'after-hem'} phase
 */
const logRemarks = (machineBarcode, phase) => `hemMachine=${machineBarcode};phase=${phase}`;

/**
 * True when this machine already has an inline-check log for this bundle at this phase.
 * After-hem also matches legacy remarks (`hemMachine=X` without phase).
 * @param {string} bundleBarcode
 * @param {string} machineBarcode
 * @param {'during-hem' | 'after-hem'} phase
 */
const alreadyLoggedForPhase = async (bundleBarcode, machineBarcode, phase) => {
  const remarks = logRemarks(machineBarcode, phase);
  const match = { action: 'inline-check-done', entityType: 'bundle', entityCode: bundleBarcode };
  if (await ProductionOrderLog.findOne({ ...match, remarks }).lean()) return true;
  if (phase === 'after-hem') {
    return Boolean(
      await ProductionOrderLog.findOne({ ...match, remarks: `hemMachine=${machineBarcode}` }).lean()
    );
  }
  return false;
};

/**
 * @param {object} row
 * @param {Map<string, string>} orderNumbers
 */
const shapeBundle = (row, orderNumbers) => ({
  id: String(row.id || row._id),
  barcode: row.barcode || '',
  orderId: String(row.orderId),
  orderNumber: orderNumbers.get(String(row.orderId)) || '',
  qty: row.qty || 0,
  rackCode: row.rackCode || '',
  machineBarcode: row.machineBarcode || '',
  process: row.process || 'created',
  checkedGood: Boolean(row.checkedGood),
  status: row.status || 'closed',
  inlinePhase: inlineCheckPhase(row),
});

/**
 * @param {object[]} rows
 */
const orderNumbersFor = async (rows) => {
  const orders = await ProductionOrder.find({ _id: { $in: [...new Set(rows.map((row) => String(row.orderId)))] } })
    .select('orderNumber')
    .lean();
  return new Map(orders.map((order) => [String(order._id), order.orderNumber || '']));
};

/**
 * Board metrics and completed log rows only (operators scan bundles; no upcoming list).
 */
export const upcomingInlineCheck = async () => {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const doneToday = await ProductionOrderLog.countDocuments({ action: 'inline-check-done', at: { $gte: start } });
  const completed = await completedBundlesFromLogs(['inline-check-done']);
  return {
    results: [],
    active: [],
    completed,
    counts: { waiting: 0, doneToday, onRack: 0, completed: completed.length },
  };
};

/**
 * Load one bundle for inline checking (on hem machine or after hem on a rack).
 * @param {{ barcode?: string, hemMachineBarcode?: string }} query
 */
export const lookupInlineCheckBundle = async (query) => {
  const bundleBarcode = String(query.barcode || '').trim();
  const hemMachineBarcode = String(query.hemMachineBarcode || '').trim();
  if (!bundleBarcode) throw new ApiError(httpStatus.BAD_REQUEST, 'Bundle barcode is required');

  const bundle = await PieceBundle.findOne({ barcode: bundleBarcode }).lean();
  if (!bundle) throw new ApiError(httpStatus.BAD_REQUEST, 'Bundle not found');
  const phase = assertInlineCheckEligible(bundle);

  const orderNumbers = await orderNumbersFor([bundle]);
  const row = shapeBundle(bundle, orderNumbers);

  let alreadyLogged = false;
  if (hemMachineBarcode) {
    const machine = await Machine.findOne({
      status: 'active',
      barcode: hemMachineBarcode,
      $or: [{ machineType: 'horizontal-hemming' }, { floor: 'horizontal-hem' }],
    });
    if (!machine) throw new ApiError(httpStatus.BAD_REQUEST, 'Horizontal hemming machine not found');

    if (phase === 'during-hem' && bundle.machineBarcode !== machine.barcode) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        `This bundle is on ${bundle.machineBarcode}, not ${machine.barcode}. Select the hemming machine that received it.`
      );
    }

    alreadyLogged = await alreadyLoggedForPhase(bundleBarcode, machine.barcode, phase);
  }

  return { bundle: row, alreadyLogged, phase };
};

/**
 * Active horizontal-hemming machines for the inline-check console.
 */
export const listInlineCheckMachines = async () => {
  const rows = await Machine.find({
    status: 'active',
    $or: [{ machineType: 'horizontal-hemming' }, { floor: 'horizontal-hem' }],
  })
    .sort({ equipmentRole: 1, name: 1 })
    .limit(200)
    .select('name code barcode machineType floor equipmentRole')
    .lean();
  return { results: rows.map((row) => ({ ...row, id: String(row._id || row.id) })) };
};

/**
 * Logs inline checking for one bundle against a horizontal-hemming machine.
 * During hem: log only — bundle stays on the machine (hemming not finished).
 * After hem: place onto a bundles rack; process stays hemmed for thread cutting.
 * @param {{ bundleBarcode?: string, hemMachineBarcode?: string, rackCode?: string, confirmed?: boolean }} body
 * @param {object} [_params]
 * @param {object | null} [user]
 */
export const recordInlineCheck = async (body, _params, user) => {
  const bundleBarcode = String(body.bundleBarcode || '').trim();
  const hemMachineBarcode = String(body.hemMachineBarcode || '').trim();
  const rackCode = String(body.rackCode || '').trim();
  if (!bundleBarcode) throw new ApiError(httpStatus.BAD_REQUEST, 'Bundle barcode is required');
  if (!hemMachineBarcode) throw new ApiError(httpStatus.BAD_REQUEST, 'Horizontal hemming machine is required');
  if (body.confirmed !== true) throw new ApiError(httpStatus.BAD_REQUEST, 'Confirm inline checking is done');

  const machine = await Machine.findOne({
    status: 'active',
    barcode: hemMachineBarcode,
    $or: [{ machineType: 'horizontal-hemming' }, { floor: 'horizontal-hem' }],
  });
  if (!machine) throw new ApiError(httpStatus.BAD_REQUEST, 'Horizontal hemming machine not found');

  const bundles = await PieceBundle.find({ barcode: bundleBarcode });
  if (!bundles.length) throw new ApiError(httpStatus.BAD_REQUEST, 'Bundle not found');
  const bundle = bundles[0];
  const phase = assertInlineCheckEligible(bundle);

  if (phase === 'during-hem' && bundle.machineBarcode !== machine.barcode) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      `This bundle is on ${bundle.machineBarcode}, not ${machine.barcode}. Select the hemming machine that received it.`
    );
  }

  const remarks = logRemarks(machine.barcode, phase);
  if (await alreadyLoggedForPhase(bundleBarcode, machine.barcode, phase)) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      phase === 'during-hem'
        ? 'Inline checking is already logged for this bundle while on this machine'
        : 'Inline checking is already logged for this bundle on this machine after hemming'
    );
  }

  if (phase === 'during-hem') {
    // Log only — do not finish hemming or clear the machine.
    await writeOrderLog(
      {
        action: 'inline-check-done',
        orderId: bundle.orderId,
        entityType: 'bundle',
        entityCode: bundle.barcode,
        quantity: bundle.qty || 0,
        fromLocation: bundle.machineBarcode || machine.barcode,
        toLocation: bundle.machineBarcode || machine.barcode,
        remarks,
      },
      user
    );
    const orderNumbers = await orderNumbersFor([bundle]);
    return [shapeBundle(bundle, orderNumbers)];
  }

  if (!rackCode) throw new ApiError(httpStatus.BAD_REQUEST, 'Rack is required after hemming is finished');
  const rack = await bundlesRack(rackCode);
  const priorRack = bundle.rackCode;
  return txnEntityUpdate({
    Model: PieceBundle,
    filter: { barcode: bundleBarcode },
    update: { process: 'horizontal-hem', rackCode: rack.code, machineBarcode: '' },
    afterUpdate: (session) =>
      logBundles(
        [bundle],
        {
          action: 'inline-check-done',
          fromLocation: priorRack || '',
          toLocation: rack.code,
          remarks,
        },
        user,
        session
      ),
    load: (session) => PieceBundle.find({ barcode: bundleBarcode }).session(session || undefined),
  });
};
