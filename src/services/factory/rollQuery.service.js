import { FabricRoll, GoodsReceipt, StockMovement } from '../../models/store.model.js';
import { pageOf, searchFilter } from '../factoryLists.service.js';
import { issuedBarcodeSet } from './rollBalance.js';

/**
 * Rolls, optionally with the rack they currently sit on.
 * `weighed=1` keeps received rolls whose net weight is already above 0. QC status is ignored.
 * @param {object} query
 */
export const listRolls = async (query) => {
  const filter = searchFilter(query, ['barcode', 'rollCode', 'receivedLotNumber', 'fabricName']);
  if (query.weighed === '1') filter.netWeight = { $gt: 0 };
  const page = await pageOf(FabricRoll, filter, query, 500);
  const results = page.results;
  const barcodes = results.map((roll) => roll.barcode);
  const [receivedDates, locations, issued] = await Promise.all([
    receivedDateByGrn(results),
    query.withLocation === '1' ? latestRollLocations(barcodes) : Promise.resolve(null),
    issuedBarcodeSet(barcodes),
  ]);
  return {
    ...page,
    results: results.map((roll) => ({
      ...roll.toJSON(),
      receivedDate: receivedDates.get(String(roll.grnId)) || null,
      receivedLocked: issued.has(roll.barcode),
      ...(locations ? { rackCode: locations.get(roll.barcode) || '' } : {}),
    })),
  };
};

/**
 * Latest to-location for each barcode.
 * @param {string[]} barcodes
 */
async function latestRollLocations(barcodes) {
  const map = new Map();
  if (!barcodes.length) return map;
  const rows = await StockMovement.find({ entityType: 'roll', entityId: { $in: barcodes } }).sort({ createdAt: 1 });
  rows.forEach((row) => map.set(row.entityId, row.toLocation || ''));
  return map;
}

/**
 * GRN received date for each roll, keyed by receipt id.
 * @param {import('mongoose').Document[]} rolls
 */
async function receivedDateByGrn(rolls) {
  const ids = [...new Set(rolls.map((roll) => String(roll.grnId || '')).filter(Boolean))];
  const dates = new Map();
  if (!ids.length) return dates;
  const receipts = await GoodsReceipt.find({ _id: { $in: ids } }).select('receivedDate');
  receipts.forEach((receipt) => dates.set(String(receipt._id), receipt.receivedDate || null));
  return dates;
}
