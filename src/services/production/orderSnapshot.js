import mongoose from 'mongoose';
import FabricCatalog from '../../models/fabricCatalog.model.js';
import { FabricRoll, PurchaseOrder, StockMovement } from '../../models/store.model.js';
import { itemLines } from '../catalogPublish.service.js';
import { reconstructState } from '../versioning/checkpoint.service.js';

const BASEMENT = new Set(['stored', 'qc-passed', 'received']);

/**
 * Latest rack code for each roll barcode.
 * @param {string[]} barcodes
 * @returns {Promise<Map<string, string>>}
 */
async function latestRollLocations(barcodes) {
  const map = new Map();
  if (!barcodes.length) return map;
  const rows = await StockMovement.find({ entityType: 'roll', entityId: { $in: barcodes } })
    .sort({ createdAt: 1 })
    .select('entityId toLocation')
    .lean();
  rows.forEach((row) => map.set(row.entityId, row.toLocation || ''));
  return map;
}

/**
 * Metres still on the roll. Missing current balance falls back to received metres.
 * @param {object} roll
 * @returns {number}
 */
function rollMetres(roll) {
  if (roll.currentQtyMeters == null) return Number(roll.qtyMeters) || 0;
  return Number(roll.currentQtyMeters) || 0;
}

/**
 * Basement rolls grouped by rack for the issue UI.
 * @param {object[]} rolls
 * @param {Map<string, string>} locations
 * @returns {{ rackCode: string, rolls: number, metres: number }[]}
 */
function rackStockFrom(rolls, locations) {
  const byRack = new Map();
  for (const roll of rolls) {
    const rackCode = String(locations.get(roll.barcode) || '').trim() || 'Unassigned';
    const entry = byRack.get(rackCode) || { rackCode, rolls: 0, metres: 0 };
    entry.rolls += 1;
    entry.metres += rollMetres(roll);
    byRack.set(rackCode, entry);
  }
  return [...byRack.values()]
    .map((row) => ({ ...row, metres: Math.round(row.metres * 1000) / 1000 }))
    .sort((left, right) => left.rackCode.localeCompare(right.rackCode));
}

/**
 * Floor route. internal and outsourced are not floor routes.
 * @param {string} productionType
 */
export const routeOf = (productionType) =>
  productionType === 'embroidery' || productionType === 'sticker' ? productionType : 'normal';

/**
 * Same scope id item save publishes.
 * @param {object} product
 */
export const scopeIdFor = (product) => {
  const styleId =
    Array.isArray(product.styleCodes) && product.styleCodes.length
      ? String(product.styleCodes[0]._id || product.styleCodes[0])
      : String(product.id || product._id);
  return `style:${styleId}:route:${product.productionType || 'normal'}`;
};

/**
 * A real fabric has a catalog id or a name. Packing rows stored as fabric have neither.
 * @param {object[]} rows
 * @returns {object[]}
 */
export const realFabricBom = (rows) =>
  (rows || []).filter((row) => String(row?.fabricCatalogId || '').trim() || String(row?.fabricName || '').trim());

/**
 * Packing and thread lines published with a stable bomLineId are not prefixed `pack:`.
 * The role on the line is what marks them.
 * @param {object} line
 * @returns {boolean}
 */
const isMaterialLine = (line) =>
  Boolean(line?.values?.materialRole) || String(line?.lineId || '').startsWith('pack:');

/**
 * Catalog id stored on the version line, or the middle segment of `pack:<id>:<role>`.
 * @param {object} line
 * @returns {string}
 */
const packingRawMaterialId = (line) => {
  const fromValues = String(line?.values?.rawMaterialId || '').trim();
  if (fromValues) return fromValues;
  const parts = String(line?.lineId || '').split(':');
  return parts[0] === 'pack' ? parts[1] || '' : '';
};

/**
 * Fabric rows on the item itself. Used when a revision has no fabric lines.
 * @param {object} product
 */
export const fabricLinesFromProduct = (product) =>
  realFabricBom(
    (product?.bom || []).map((row) => ({
      bomLineId: String(row.bomLineId || row._id || ''),
      fabricCatalogId: String(row.fabricCatalogId?._id || row.fabricCatalogId?.id || row.fabricCatalogId || ''),
      fabricName: row.fabricName || row.fabricCatalogId?.name || '',
      metresPerPiece: Number(row.quantity) || 0,
      unitCost: Number(row.unitCost) || 0,
    }))
  );

/**
 * Freezes fabric, thread, packing, pieces per cut, and rates from a revision.
 * @param {object[]} versionLines
 * @param {object} product
 */
export const buildSnapshot = (versionLines, product) => {
  const definition = versionLines.find((line) => line.lineId === 'definition');
  const productBom = new Map((product.bom || []).map((row) => [String(row.bomLineId || ''), row]));
  const fabricRows = [];
  const threadLines = [];
  const packingLines = [];
  for (const line of versionLines) {
    if (line.lineId === 'definition') continue;
    if (isMaterialLine(line)) {
      const role = line.values?.materialRole || 'packing';
      const row = {
        lineId: line.lineId,
        materialRole: role,
        quantity: Number(line.quantity) || 0,
        rawMaterialId: packingRawMaterialId(line),
      };
      if (role === 'sewing-thread' || role === 'embroidery-thread') threadLines.push(row);
      else packingLines.push(row);
      continue;
    }
    const source = productBom.get(String(line.lineId));
    fabricRows.push({
      bomLineId: String(line.lineId),
      fabricCatalogId: source?.fabricCatalogId ? String(source.fabricCatalogId._id || source.fabricCatalogId) : '',
      fabricName: line.values?.fabricName || source?.fabricName || '',
      metresPerPiece: Number(line.quantity) || 0,
      unitCost: Number(line.values?.unitCost) || Number(source?.unitCost) || 0,
    });
  }
  const fabricBom = realFabricBom(fabricRows);
  const pieces = Number(definition?.values?.piecesPerCut) === 4 ? 4 : 3;
  return {
    fabricBom,
    threadLines,
    packingLines,
    piecesPerCut: pieces,
    route: routeOf(definition?.values?.productionType || product.productionType),
    rates: fabricBom.map((row) => ({ bomLineId: row.bomLineId, unitCost: row.unitCost })),
    currency: 'INR',
    calculationPolicy: 'metres-per-piece',
  };
};

/**
 * Revision lines when the id is a real published revision, otherwise the live item.
 * @param {object} product
 * @param {string} revisionId
 */
export const linesForRevision = async (product, revisionId) => {
  const scopeId = scopeIdFor(product);
  if (revisionId && mongoose.Types.ObjectId.isValid(revisionId)) {
    try {
      const state = await reconstructState(scopeId, revisionId);
      return { scopeId, lines: state.lines };
    } catch (error) {
      if (error.statusCode !== 404) throw error;
    }
  }
  return { scopeId, lines: itemLines(product) };
};

/**
 * Basement rolls and purchased metres still in store for one fabric.
 * Metres are the purchase-order quantity scaled by rolls that have not left the basement.
 * Also returns catalog sort number and per-rack roll counts for the issue UI.
 * @param {object[]} fabricBom
 */
export const fabricAvailability = async (fabricBom) => {
  const catalogIds = [
    ...new Set(
      (fabricBom || [])
        .map((fabric) => String(fabric.fabricCatalogId || '').trim())
        .filter((id) => id && mongoose.Types.ObjectId.isValid(id))
    ),
  ];
  const catalogs = catalogIds.length
    ? await FabricCatalog.find({ _id: { $in: catalogIds } }).select('fabricSortNo').lean()
    : [];
  const sortById = new Map(catalogs.map((row) => [String(row._id), String(row.fabricSortNo || '').trim()]));

  const rows = [];
  for (const fabric of fabricBom || []) {
    const id = fabric.fabricCatalogId || '';
    const name = fabric.fabricName || '';
    let rolls = [];
    if (id || name) {
      const filter = id ? { $or: [{ fabricId: id }, ...(name ? [{ fabricName: name }] : [])] } : { fabricName: name };
      rolls = await FabricRoll.find(filter).select('status barcode currentQtyMeters qtyMeters fabricSortNo').lean();
    }
    const inStore = rolls.filter((roll) => BASEMENT.has(roll.status));
    const locations = await latestRollLocations(inStore.map((roll) => roll.barcode));
    const rackStock = rackStockFrom(inStore, locations);
    let fabricSortNo = sortById.get(String(id)) || '';
    if (!fabricSortNo) {
      fabricSortNo = String(inStore.find((roll) => roll.fabricSortNo)?.fabricSortNo || '').trim();
    }
    let purchased = 0;
    if (id && mongoose.Types.ObjectId.isValid(id)) {
      const orders = await PurchaseOrder.find({ 'lines.fabricId': id }).select('lines.quantity lines.fabricId').lean();
      for (const order of orders) {
        for (const line of order.lines || []) {
          if (String(line.fabricId) === id) purchased += Number(line.quantity) || 0;
        }
      }
    }
    const onHandMetres = rolls.length ? (purchased * inStore.length) / rolls.length : 0;
    rows.push({
      bomLineId: fabric.bomLineId,
      fabricName: name,
      fabricCatalogId: id,
      fabricSortNo,
      metresPerPiece: fabric.metresPerPiece,
      onHandRolls: inStore.length,
      onHandMetres: Math.round(onHandMetres * 1000) / 1000,
      inBasement: inStore.length > 0,
      rackStock,
    });
  }
  return rows;
};
