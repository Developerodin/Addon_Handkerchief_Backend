/* eslint-disable no-console, no-await-in-loop */
import path from 'path';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import ExcelJS from 'exceljs';
import FabricCatalog from '../src/models/fabricCatalog.model.js';
import FabricMeasurement from '../src/models/fabricMeasurement.model.js';
import FabricSupplier from '../src/models/fabricSupplier.model.js';
import {
  FabricLot,
  FabricRoll,
  GoodsReceipt,
  PackingList,
  PurchaseOrder,
  StockMovement,
} from '../src/models/store.model.js';
import { round3 } from '../src/services/factory/rollBalance.js';
import * as packing from '../src/services/factory/packingList.service.js';
import * as processRolls from '../src/services/factory/processRolls.service.js';
import * as receivedLots from '../src/services/factory/receivedLots.service.js';
import * as quality from '../src/services/quality.service.js';
import * as store from '../src/services/store.service.js';

const root = path.resolve(path.dirname(process.argv[1]), '..');
const DEFAULT_WORKBOOK = path.join(root, 'data-capturing', 'fabric-purchase-pipeline demo.xlsx');
const LOAD_USER = { name: 'mill-order-load' };
const UNIT_NAME = 'Meter';
const DEFAULT_COURIER = 'Mill dispatch';
const DEFAULT_SUPPLIER_HINT = 'Alok';
const SKIP_PO_PREFIX = /^PO-2026-900/i;
const TARGET_PO = /^PO-2026-000[1-6]$/i;

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const out = { file: DEFAULT_WORKBOOK, dryRun: false, remapThousands: null };
  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--file') {
      out.file = path.resolve(argv[index + 1] || '');
      index += 1;
    } else if (arg === '--remap-thousands') {
      out.remapThousands = Number(argv[index + 1]);
      index += 1;
    }
  }
  return out;
}

/**
 * Rewrites PO-2026-000N → PO-2026-{thousands}00N for a collision-free load.
 * @param {object[]} orders
 * @param {number} thousands
 */
function remapOrderNumbers(orders, thousands) {
  if (!(thousands > 0)) return orders;
  return orders.map((order) => {
    const match = String(order.number).match(/^PO-(\d{4})-0*(\d+)$/i);
    if (!match) return order;
    const year = match[1];
    const seq = Number(match[2]);
    const number = `PO-${year}-${String(thousands * 1000 + seq).padStart(4, '0')}`;
    return { ...order, number, notes: `${order.notes} (remapped from ${order.number})` };
  });
}

/**
 * @param {unknown} value
 */
function cellText(value) {
  if (value == null) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const local = new Date(value.getTime() - value.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
  }
  if (typeof value === 'object') {
    if (value.text != null) return String(value.text).trim();
    if (Array.isArray(value.richText)) {
      return value.richText
        .map((part) => part.text || '')
        .join('')
        .trim();
    }
    if (value.result != null) return cellText(value.result);
    return '';
  }
  return String(value).trim();
}

/**
 * @param {unknown} value
 */
function numberOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object' && value.result != null) return numberOf(value.result);
  const text = cellText(value).replace(/,/g, '');
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Strip leading zeros so Mill SO# and Order No. match.
 * @param {unknown} value
 */
function normId(value) {
  const text = cellText(value).replace(/\s+/g, '');
  if (!text) return '';
  const stripped = text.replace(/^0+/, '');
  return stripped || '0';
}

/**
 * @param {unknown} value
 */
function parseDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const local = new Date(value.getTime() - value.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
  }
  const text = cellText(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const dmy = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const day = dmy[1].padStart(2, '0');
    const month = dmy[2].padStart(2, '0');
    return `${dmy[3]}-${month}-${day}`;
  }
  return text;
}

/**
 * @param {number} total
 * @param {number} count
 */
function splitTotal(total, count) {
  const units = Math.round(round3(total) * 1000);
  if (!(count > 0) || units <= 0) return [];
  const base = Math.floor(units / count);
  let extra = units - base * count;
  const shares = [];
  for (let index = 0; index < count; index += 1) {
    const add = extra > 0 ? 1 : 0;
    if (extra > 0) extra -= 1;
    shares.push((base + add) / 1000);
  }
  return shares;
}

/**
 * @param {{ tearWeight?: number | null } | null | undefined} supplier
 */
function tearWeightOf(supplier) {
  const weight = supplier && supplier.tearWeight;
  return typeof weight === 'number' && Number.isFinite(weight) ? weight : null;
}

/**
 * @param {string} left
 * @param {string} right
 */
function sameName(left, right) {
  return String(left || '')
    .trim()
    .toLowerCase() ===
    String(right || '')
      .trim()
      .toLowerCase();
}

/**
 * @param {object[]} fabrics
 * @param {string} sortNo
 */
function findFabric(fabrics, sortNo) {
  return fabrics.find((fabric) => sameName(fabric.fabricSortNo, sortNo)) || null;
}

/**
 * Prefer an exact name, then a name that contains the hint (e.g. Alok).
 * @param {object[]} suppliers
 * @param {string} nameOrHint
 */
function findSupplier(suppliers, nameOrHint) {
  const hint = String(nameOrHint || '').trim();
  if (!hint) return null;
  const exact = suppliers.find((row) => sameName(row.name, hint));
  if (exact) return exact;
  const lower = hint.toLowerCase();
  return (
    suppliers.find((row) =>
      String(row.name || '')
        .toLowerCase()
        .includes(lower)
    ) || null
  );
}

/**
 * @param {object[]} units
 * @param {string} name
 */
function findUnit(units, name) {
  const matches = units.filter((unit) => sameName(unit.name, name));
  return matches.find((unit) => unit.category === 'length') || matches[0] || null;
}

/**
 * @param {object} fabric
 * @param {number | null} sheetRate
 */
function resolveRate(fabric, sheetRate) {
  if (sheetRate != null && sheetRate > 0) return sheetRate;
  const catalog = Number(fabric && fabric.rate);
  if (catalog > 0) return catalog;
  return 100;
}

/**
 * @param {import('exceljs').Worksheet} sheet
 */
function sheetRecords(sheet) {
  if (!sheet) throw new Error(`Workbook is missing sheet ${sheet && sheet.name}`);
  const headerByCol = {};
  sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, col) => {
    headerByCol[col] = cellText(cell.value);
  });
  const records = [];
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const record = { rowNumber };
    let blank = true;
    Object.keys(headerByCol).forEach((col) => {
      const key = headerByCol[col];
      if (!key) return;
      const { value } = row.getCell(Number(col));
      record[key] = value;
      if (cellText(value) !== '') blank = false;
    });
    if (!blank) records.push(record);
  }
  return records;
}

/**
 * @param {object} record
 * @param {string[]} names
 */
function pick(record, names) {
  for (let index = 0; index < names.length; index += 1) {
    if (Object.prototype.hasOwnProperty.call(record, names[index]) && record[names[index]] != null) {
      const text = cellText(record[names[index]]);
      if (text !== '' || typeof record[names[index]] === 'number') return record[names[index]];
    }
  }
  return null;
}

/**
 * Split PO Lines into blocks on blank gaps; skip sample POs.
 * @param {object[]} records
 */
function parseLineBlocks(records) {
  const blocks = [];
  let current = [];
  const flush = () => {
    if (!current.length) return;
    const number = cellText(current[0].poRaw);
    if (TARGET_PO.test(number) && !SKIP_PO_PREFIX.test(number)) {
      blocks.push({ number, rows: current.slice() });
    }
    current = [];
  };
  records.forEach((row) => {
    const poRaw = pick(row, ['PO no', 'PO No', 'PO No.']);
    const mill = pick(row, ['Mill SO#', 'Mill SO', 'Order No.', 'Order No']);
    const sort = pick(row, ['Sort No', 'SORT NO', 'Sort No.']);
    const isGap = !cellText(poRaw) && !cellText(mill) && !cellText(sort);
    if (isGap) {
      flush();
      return;
    }
    const po = cellText(poRaw);
    if (SKIP_PO_PREFIX.test(po)) return;
    if (po && current.length && cellText(current[0].poRaw) && !sameName(po, cellText(current[0].poRaw))) {
      flush();
    }
    current.push({
      ...row,
      poRaw: po || (current[0] && current[0].poRaw) || '',
      orderNo: normId(mill),
      sortNo: cellText(sort),
      quantity: numberOf(pick(row, ['Quantity', 'quantity'])),
      unitName: cellText(pick(row, ['Unit', 'unit'])) || UNIT_NAME,
      rate: numberOf(pick(row, ['Rate', 'rate'])),
      gstPercent: numberOf(pick(row, ['GST %', 'GST%', 'gstPercent'])),
      estDelivery: parseDate(pick(row, ['Est. Delivery', 'Est Delivery', 'estimatedDelivery'])),
    });
  });
  flush();
  return blocks;
}

/**
 * @param {object[]} records
 */
function parsePacklistRows(records) {
  return records
    .map((row) => {
      const po = cellText(pick(row, ['PO no', 'PO No', 'PO No.']));
      if (SKIP_PO_PREFIX.test(po) || !TARGET_PO.test(po)) return null;
      return {
        rowNumber: row.rowNumber,
        po,
        orderNo: normId(pick(row, ['Order No.', 'Order No', 'Mill SO#'])),
        sortNo: cellText(pick(row, ['SORT NO', 'Sort No', 'Sort No.'])),
        millOld: cellText(pick(row, ['MILL OLD', 'Mill Old', 'millOld'])),
        packingListCode: cellText(pick(row, ['packingListCode', 'Packlist Id', 'Packlist Id.'])),
        packingKey: normId(pick(row, ['packingListCode', 'Packlist Id', 'Packlist Id.'])),
        courierName: cellText(pick(row, ['courierName', 'Courier'])) || DEFAULT_COURIER,
        shipmentDate: parseDate(pick(row, ['shipmentDate', 'Shipment Date'])),
        expectedDelivery: parseDate(pick(row, ['expectedDelivery', 'Expected Delivery'])),
        rolls: numberOf(pick(row, ['rolls', 'Rolls'])) || 0,
        weight: numberOf(pick(row, ['weight', 'Weight'])) || 0,
        totalQty: numberOf(pick(row, ['totalQty', 'Total Qty', 'qty'])) || 0,
      };
    })
    .filter(Boolean);
}

/**
 * @param {object[]} records
 */
function parseCartonRows(records) {
  return records
    .map((row) => {
      const po = cellText(pick(row, ['PO No.', 'PO no', 'PO No']));
      if (po && (SKIP_PO_PREFIX.test(po) || !TARGET_PO.test(po))) return null;
      const packingListCode = cellText(pick(row, ['packingListCode', 'Packlist Id']));
      const orderNo = normId(pick(row, ['Order No.', 'Order No', 'Mill SO#']));
      if (!packingListCode && !orderNo) return null;
      return {
        rowNumber: row.rowNumber,
        po,
        orderNo,
        packingListCode,
        packingKey: normId(packingListCode),
        sortNo: cellText(pick(row, ['Sort No.', 'SORT NO', 'Sort No'])),
        millOld: cellText(pick(row, ['MILL OLD', 'Mill Old'])),
        cartonNumber: cellText(pick(row, ['Carton No', 'Carton No.', 'cartonNumber'])),
        grossWeight: numberOf(pick(row, ['grossWeight', 'Gross Weight'])) || 0,
        netWeight: numberOf(pick(row, ['netWeight', 'Net Weight'])) || 0,
        qty: numberOf(pick(row, ['qty', 'Qty', 'totalQty'])) || 0,
      };
    })
    .filter(Boolean);
}

/**
 * @param {object[]} records
 */
function parsePoHints(records) {
  const byNumber = new Map();
  let piHint = null;
  records.forEach((row) => {
    const number = cellText(pick(row, ['PO no', 'PO No']));
    const supplierName = cellText(pick(row, ['supplierName', 'Supplier']));
    if (/^PI\b/i.test(number) || /alok/i.test(supplierName)) {
      piHint = {
        supplierName: supplierName || DEFAULT_SUPPLIER_HINT,
        purchaseDate: parseDate(pick(row, ['purchaseDate', 'Purchase Date'])),
        creditRaw: cellText(pick(row, ['creditDays', 'Credit Days'])),
        estimatedDelivery: parseDate(pick(row, ['estimatedDelivery', 'Estimated Delivery'])),
        notes: cellText(pick(row, ['notes', 'Notes'])),
      };
    }
    if (TARGET_PO.test(number)) {
      byNumber.set(number, {
        number,
        supplierName,
        purchaseDate: parseDate(pick(row, ['purchaseDate'])),
        creditRaw: cellText(pick(row, ['creditDays'])),
        estimatedDelivery: parseDate(pick(row, ['estimatedDelivery'])),
        notes: cellText(pick(row, ['notes'])),
      });
    }
  });
  return { byNumber, piHint };
}

/**
 * @param {string} raw
 */
function creditDaysOf(raw) {
  if (/advance/i.test(String(raw || ''))) return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/**
 * @param {object} block
 * @param {{ fabrics: object[], units: object[] }} lookup
 * @param {string[]} errors
 * @param {string[]} warnings
 */
function buildLines(block, lookup, errors, warnings) {
  const lines = [];
  const seen = new Set();
  block.rows.forEach((row) => {
    if (!row.sortNo) {
      warnings.push(`${block.number} row ${row.rowNumber}: blank Sort No skipped`);
      return;
    }
    const key = `${row.orderNo}|${row.sortNo.toLowerCase()}`;
    if (seen.has(key)) {
      warnings.push(`${block.number}: duplicate Mill SO# ${row.orderNo} sort ${row.sortNo}; keeping first`);
      return;
    }
    const fabric = findFabric(lookup.fabrics, row.sortNo);
    if (!fabric) {
      warnings.push(`${block.number} row ${row.rowNumber}: sort ${row.sortNo} not in catalog; line skipped`);
      return;
    }
    const unit = findUnit(lookup.units, row.unitName || UNIT_NAME);
    if (!unit) {
      errors.push(`${block.number}: unit ${row.unitName || UNIT_NAME} was not found`);
      return;
    }
    if (!(row.quantity > 0)) {
      warnings.push(`${block.number} row ${row.rowNumber}: quantity missing; line skipped`);
      return;
    }
    seen.add(key);
    const lineId = String(lines.length + 1);
    lines.push({
      lineId,
      orderNo: row.orderNo,
      sortNo: row.sortNo,
      quantity: row.quantity || 0,
      unitName: unit.name || row.unitName || UNIT_NAME,
      rate: resolveRate(fabric, row.rate),
      gstPercent: row.gstPercent == null ? 5 : row.gstPercent,
      estimatedDelivery: row.estDelivery || '',
      fabric,
      unit,
    });
  });
  return lines;
}

/**
 * Match a PO line by mill order + sort.
 * @param {object[]} lines
 * @param {string} orderNo
 * @param {string} sortNo
 */
function findLine(lines, orderNo, sortNo) {
  const order = normId(orderNo);
  const sort = String(sortNo || '')
    .trim()
    .toLowerCase();
  return (
    lines.find(
      (line) =>
        (!order || line.orderNo === order) &&
        String(line.sortNo || '')
          .trim()
          .toLowerCase() === sort
    ) || null
  );
}

/**
 * @param {object[]} packRows
 * @param {object[]} cartonRows
 * @param {object[]} lines
 * @param {string} poNumber
 * @param {string[]} warnings
 */
function buildPacklists(packRows, cartonRows, lines, poNumber, warnings) {
  const forPo = packRows.filter((row) => sameName(row.po, poNumber));
  const cartonsForPo = cartonRows.filter((row) => !row.po || sameName(row.po, poNumber));
  const byCode = new Map();
  forPo.forEach((row) => {
    if (!row.packingListCode) {
      warnings.push(`${poNumber}: packlist row ${row.rowNumber} has no packingListCode`);
      return;
    }
    const key = row.packingKey || normId(row.packingListCode);
    if (!byCode.has(key)) {
      byCode.set(key, {
        packingListCode: row.packingListCode,
        packingKey: key,
        courierName: row.courierName || DEFAULT_COURIER,
        shipmentDate: row.shipmentDate,
        expectedDelivery: row.expectedDelivery,
        packLines: [],
        cartons: [],
      });
    }
    const pack = byCode.get(key);
    if (!pack.shipmentDate && row.shipmentDate) pack.shipmentDate = row.shipmentDate;
    if (!pack.expectedDelivery && row.expectedDelivery) pack.expectedDelivery = row.expectedDelivery;
    const line = findLine(lines, row.orderNo, row.sortNo);
    if (!line) {
      warnings.push(
        `${poNumber} ${row.packingListCode}: no PO line for Order ${row.orderNo} sort ${row.sortNo}`
      );
      return;
    }
    pack.packLines.push({
      lineId: line.lineId,
      orderNo: row.orderNo,
      sortNo: row.sortNo,
      millOld: row.millOld,
      rolls: row.rolls,
      weight: row.weight,
      totalQty: row.totalQty,
    });
  });

  cartonsForPo.forEach((carton) => {
    const key = carton.packingKey || normId(carton.packingListCode);
    let pack = byCode.get(key);
    if (!pack) {
      const byOrder = [...byCode.values()].find((item) =>
        item.packLines.some((line) => line.orderNo === carton.orderNo)
      );
      pack = byOrder || null;
    }
    if (!pack) {
      warnings.push(
        `${poNumber}: carton ${carton.cartonNumber || carton.rowNumber} packing ${carton.packingListCode} has no packlist`
      );
      return;
    }
    const line = findLine(lines, carton.orderNo, carton.sortNo);
    pack.cartons.push({
      ...carton,
      lineId: line ? line.lineId : '',
      fabric: line ? line.fabric : null,
      millOld: carton.millOld || '',
    });
  });

  return [...byCode.values()]
    .map((pack) => synthesizePack(pack, warnings, poNumber))
    .filter((pack) => pack.lines.length > 0);
}

/**
 * Prefer cartons for rolls/qty/weight; fall back to packlist line figures.
 * @param {object} pack
 * @param {string[]} warnings
 * @param {string} poNumber
 */
function synthesizePack(pack, warnings, poNumber) {
  const lineIds = [...new Set(pack.packLines.map((row) => row.lineId))];
  const receiptByLine = new Map();

  const addReceipt = (lineId, rolls, qty, source) => {
    if (!lineId || !(rolls > 0) || !(qty > 0)) return;
    const prior = receiptByLine.get(lineId) || { rolls: 0, receivedQuantity: 0, sources: [] };
    prior.rolls += rolls;
    prior.receivedQuantity += qty;
    prior.sources.push(source);
    receiptByLine.set(lineId, prior);
  };

  const cartonsByLine = new Map();
  pack.cartons.forEach((carton) => {
    if (!carton.lineId) {
      warnings.push(`${poNumber} ${pack.packingListCode}: carton without matching PO line (${carton.sortNo})`);
      return;
    }
    if (!cartonsByLine.has(carton.lineId)) cartonsByLine.set(carton.lineId, []);
    cartonsByLine.get(carton.lineId).push(carton);
  });

  cartonsByLine.forEach((rows, lineId) => {
    const qty = rows.reduce((sum, row) => sum + (Number(row.qty) || 0), 0);
    addReceipt(lineId, rows.length, qty, 'carton');
  });

  pack.packLines.forEach((row) => {
    if (cartonsByLine.has(row.lineId)) return;
    if (!(row.rolls > 0) || !(row.totalQty > 0)) {
      warnings.push(
        `${poNumber} ${pack.packingListCode}: line ${row.lineId} has no cartons and packlist rolls/qty missing`
      );
      return;
    }
    addReceipt(row.lineId, row.rolls, row.totalQty, 'packlist');
  });

  let rolls = pack.cartons.length;
  let weight = pack.cartons.reduce((sum, row) => sum + (Number(row.grossWeight) || 0), 0);
  let netWeight = pack.cartons.reduce((sum, row) => sum + (Number(row.netWeight) || 0), 0);
  let totalQty = pack.cartons.reduce((sum, row) => sum + (Number(row.qty) || 0), 0);

  if (!(rolls > 0)) {
    rolls = pack.packLines.reduce((sum, row) => sum + (Number(row.rolls) || 0), 0);
    weight = pack.packLines.reduce((sum, row) => sum + (Number(row.weight) || 0), 0);
    totalQty = pack.packLines.reduce((sum, row) => sum + (Number(row.totalQty) || 0), 0);
    netWeight = weight;
  } else {
    const packOnlyQty = [...receiptByLine.entries()]
      .filter(([, value]) => value.sources.includes('packlist') && !value.sources.includes('carton'))
      .reduce((sum, [, value]) => sum + value.receivedQuantity, 0);
    const packOnlyRolls = [...receiptByLine.entries()]
      .filter(([, value]) => value.sources.includes('packlist') && !value.sources.includes('carton'))
      .reduce((sum, [, value]) => sum + value.rolls, 0);
    const packOnlyWeight = pack.packLines
      .filter((row) => !cartonsByLine.has(row.lineId))
      .reduce((sum, row) => sum + (Number(row.weight) || 0), 0);
    rolls += packOnlyRolls;
    totalQty += packOnlyQty;
    weight += packOnlyWeight;
    netWeight += packOnlyWeight;
  }

  if (!(rolls > 0) || !(weight > 0) || !(totalQty > 0)) {
    warnings.push(`${poNumber} ${pack.packingListCode}: skipped — no rolls/weight/qty after synthesis`);
    return { packingListCode: pack.packingListCode, lines: [], cartons: [], lot: null };
  }

  if (!(netWeight > 0)) netWeight = weight;

  const lotLines = [...receiptByLine.entries()].map(([lineId, value]) => ({
    lineId,
    receivedQuantity: round3(value.receivedQuantity),
    rolls: value.rolls,
  }));

  if (!lotLines.length) {
    warnings.push(`${poNumber} ${pack.packingListCode}: skipped — no receivable lines`);
    return { packingListCode: pack.packingListCode, lines: [], cartons: [], lot: null };
  }

  return {
    packingListCode: pack.packingListCode,
    courierName: pack.courierName || DEFAULT_COURIER,
    shipmentDate: pack.shipmentDate,
    expectedDelivery: pack.expectedDelivery || pack.shipmentDate,
    rolls,
    weight: round3(weight),
    totalQty: round3(totalQty),
    lines: lineIds.map((lineId) => ({ lineId })),
    cartons: pack.cartons,
    lot: {
      lotNumber: `LOT-${pack.packingKey || normId(pack.packingListCode)}`,
      grossWeight: round3(weight),
      netWeight: round3(netWeight),
      lines: lotLines,
    },
  };
}

/**
 * @param {import('exceljs').Workbook} workbook
 * @param {{ fabrics: object[], suppliers: object[], units: object[] }} lookup
 */
function buildOrders(workbook, lookup) {
  const errors = [];
  const warnings = [];
  const poSheet = workbook.getWorksheet('PO');
  const lineSheet = workbook.getWorksheet('PO Lines');
  const packSheet = workbook.getWorksheet('Packlist');
  const cartonSheet = workbook.getWorksheet('Cartons');
  if (!lineSheet) throw new Error('Workbook is missing PO Lines');
  if (!packSheet) throw new Error('Workbook is missing Packlist');
  if (!cartonSheet) throw new Error('Workbook is missing Cartons');

  const hints = parsePoHints(poSheet ? sheetRecords(poSheet) : []);
  const blocks = parseLineBlocks(sheetRecords(lineSheet));
  const packRows = parsePacklistRows(sheetRecords(packSheet));
  const cartonRows = parseCartonRows(sheetRecords(cartonSheet));

  let supplier =
    findSupplier(lookup.suppliers, (hints.piHint && hints.piHint.supplierName) || DEFAULT_SUPPLIER_HINT) ||
    findSupplier(lookup.suppliers, DEFAULT_SUPPLIER_HINT);
  if (!supplier) {
    supplier = findSupplier(lookup.suppliers, 'Ak') || lookup.suppliers[0] || null;
    if (supplier) {
      warnings.push(`Supplier "${DEFAULT_SUPPLIER_HINT}" not found; using ${supplier.name}`);
    } else {
      errors.push('No fabric supplier found in the database');
    }
  }

  const orders = [];
  blocks.forEach((block) => {
    const header = hints.byNumber.get(block.number) || {};
    const lines = buildLines(block, lookup, errors, warnings);
    if (!lines.length) {
      warnings.push(`${block.number}: skipped — no catalog-matched fabric lines`);
      return;
    }
    const packlists = buildPacklists(packRows, cartonRows, lines, block.number, warnings).filter(
      (pack) => pack.lot
    );
    const lots = packlists.map((pack) => pack.lot).filter(Boolean);
    const firstPack = packlists[0];
    const purchaseDate =
      header.purchaseDate ||
      (hints.piHint && hints.piHint.purchaseDate) ||
      (firstPack && firstPack.shipmentDate) ||
      '2026-04-13';
    const estimatedDelivery =
      header.estimatedDelivery ||
      (lines[0] && lines[0].estimatedDelivery) ||
      (firstPack && firstPack.expectedDelivery) ||
      purchaseDate;
    orders.push({
      number: block.number,
      supplier,
      supplierName: (supplier && supplier.name) || '',
      purchaseDate,
      creditDays: creditDaysOf(header.creditRaw || (hints.piHint && hints.piHint.creditRaw) || 'Advance'),
      estimatedDelivery,
      notes: header.notes || (hints.piHint && hints.piHint.notes) || 'Mill-order import',
      lines,
      packlists,
      lots,
    });
  });

  if (!orders.length) errors.push('No target purchase orders could be built from the workbook');

  orders.forEach((order) => {
    order.packlists.forEach((pack) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(pack.shipmentDate || '')) {
        errors.push(`${order.number} ${pack.packingListCode}: shipmentDate is invalid (${pack.shipmentDate})`);
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(pack.expectedDelivery || '')) {
        errors.push(
          `${order.number} ${pack.packingListCode}: expectedDelivery is invalid (${pack.expectedDelivery})`
        );
      }
    });
    order.lots.forEach((lot) => {
      if (!(lot.grossWeight > 0) || !(lot.netWeight > 0)) {
        errors.push(`${order.number} ${lot.lotNumber}: lot weights must be greater than 0`);
      }
      lot.lines.forEach((line) => {
        if (!(line.rolls > 0) || !(line.receivedQuantity > 0)) {
          errors.push(`${order.number} ${lot.lotNumber}: item ${line.lineId} needs rolls and metres`);
        }
      });
    });
  });

  if (errors.length) throw new Error(errors.join('\n'));
  return { orders, warnings };
}

/**
 * @param {object} line
 */
function linePayload(line) {
  const fabric = line.fabric || {};
  return {
    lineId: line.lineId,
    fabricId: fabric._id,
    fabricName: fabric.name || '',
    fabricTypeName: fabric.fabricTypeName || '',
    colourName: fabric.colourName || '',
    fabricSortNo: fabric.fabricSortNo || line.sortNo,
    millOldFabricSortNo: fabric.millOldFabricSortNo || '',
    millNewFabricSortNo: fabric.millNewFabricSortNo || '',
    countName: fabric.countName || '',
    quantity: line.quantity,
    unitId: line.unit && line.unit._id,
    unitName: (line.unit && line.unit.name) || line.unitName,
    rate: line.rate,
    gstPercent: line.gstPercent,
    estimatedDelivery: line.estimatedDelivery || null,
  };
}

/**
 * @param {object} carton
 * @param {string} lotNumber
 */
function cartonPayload(carton, lotNumber) {
  const fabric = carton.fabric || {};
  return {
    fabricId: fabric._id ? String(fabric._id) : '',
    fabricName: fabric.name || '',
    fabricSortNo: fabric.fabricSortNo || carton.sortNo,
    millOldFabricSortNo: carton.millOld || fabric.millOldFabricSortNo || '',
    millNewFabricSortNo: fabric.millNewFabricSortNo || '',
    fabricTypeName: fabric.fabricTypeName || '',
    colourName: fabric.colourName || '',
    cartonNumber: carton.cartonNumber,
    netWeight: carton.netWeight,
    grossWeight: carton.grossWeight,
    totalQty: carton.qty,
    lotNumber,
  };
}

/**
 * @param {{ rollCode?: string }} roll
 */
function rollSequence(roll) {
  const parts = String(roll.rollCode || '').split('-');
  return Number(parts[parts.length - 1]) || 0;
}

/**
 * @param {object[]} rows
 * @param {string} field
 */
function sumField(rows, field) {
  return rows.reduce((sum, row) => sum + (Number(row[field]) || 0), 0);
}

/**
 * @param {import('mongoose').Document} po
 * @param {object} order
 */
async function spreadWeights(po, order) {
  const stored = await FabricRoll.find({ poId: po.id });
  const tear = tearWeightOf(order.supplier);
  for (let lotIndex = 0; lotIndex < order.lots.length; lotIndex += 1) {
    const lot = order.lots[lotIndex];
    const lotRolls = stored
      .filter((roll) => roll.receivedLotNumber === lot.lotNumber)
      .sort((left, right) => rollSequence(left) - rollSequence(right));
    const rollCount = sumField(lot.lines, 'rolls');
    if (lotRolls.length !== rollCount) {
      throw new Error(`${order.number} ${lot.lotNumber}: expected ${rollCount} rolls and found ${lotRolls.length}`);
    }
    const grossShares = splitTotal(lot.grossWeight, lotRolls.length);
    const netShares =
      tear == null ? splitTotal(lot.netWeight, lotRolls.length) : grossShares.map((gross) => round3(gross - tear));
    if (netShares.some((share) => !(share > 0))) {
      throw new Error(`${order.number} ${lot.lotNumber}: roll net weight must stay greater than 0`);
    }
    const metresByRoll = new Map();
    lot.lines.forEach((line) => {
      const lineRolls = lotRolls.filter((roll) => roll.lineId === line.lineId);
      if (lineRolls.length !== line.rolls) {
        throw new Error(
          `${order.number} ${lot.lotNumber}: item ${line.lineId} expected ${line.rolls} rolls and found ${lineRolls.length}`
        );
      }
      const metres = splitTotal(line.receivedQuantity, lineRolls.length);
      lineRolls.forEach((roll, index) => {
        metresByRoll.set(String(roll.id), metres[index]);
      });
    });
    for (let index = 0; index < lotRolls.length; index += 1) {
      const roll = lotRolls[index];
      await processRolls.updateProcessRoll(String(roll.id), {
        grossWeight: grossShares[index],
        netWeight: netShares[index],
        qtyMeters: metresByRoll.get(String(roll.id)),
      });
    }
  }
}

/**
 * @param {object} order
 */
async function loadOrder(order) {
  const { supplier } = order;
  const po = await store.createPurchaseOrder(
    {
      number: order.number,
      supplierName: supplier.name,
      supplierAddress: supplier.address || '',
      supplierTerms: supplier.paymentTerms || '',
      purchaseDate: order.purchaseDate,
      creditDays: order.creditDays,
      estimatedDelivery: order.estimatedDelivery,
      notes: order.notes,
      lines: order.lines.map(linePayload),
    },
    {},
    LOAD_USER
  );
  await store.submitPurchaseOrder(po.id, LOAD_USER);
  const cutoffRows = order.lines.map((line) => ({ fabricId: String(line.fabric._id) }));
  const lot = await store.createLot(po.id, cutoffRows);
  await store.decideCutoffs(
    lot.id,
    cutoffRows.map((row) => ({ fabricId: row.fabricId, approved: true }))
  );

  if (!order.packlists.length) {
    console.log(`${order.number}: created with no packlists (lines only)`);
    return po;
  }

  for (let index = 0; index < order.packlists.length; index += 1) {
    const pack = order.packlists[index];
    const names = pack.lines
      .map((item) => order.lines.find((line) => line.lineId === item.lineId))
      .map((line) => (line && line.fabric ? line.fabric.name : ''))
      .filter(Boolean);
    const lotNumber = pack.lot ? pack.lot.lotNumber : '';
    await packing.createPackingList(
      {
        lotId: lot.id,
        packingListCode: pack.packingListCode,
        shipmentDate: pack.shipmentDate,
        expectedDelivery: pack.expectedDelivery,
        fabricName: [...new Set(names)].join(', '),
        rolls: pack.rolls,
        boxes: pack.rolls,
        quantity: pack.totalQty,
        weight: pack.weight,
        courierName: pack.courierName || DEFAULT_COURIER,
        lineIds: pack.lines.map((item) => item.lineId),
        cartons: (pack.cartons || []).map((carton) => cartonPayload(carton, lotNumber)),
      },
      {},
      LOAD_USER
    );
  }

  if (!order.lots.length) return po;

  await receivedLots.saveReceivedLots(
    po.id,
    {
      lots: order.lots.map((item) => ({
        lotNumber: item.lotNumber,
        grossWeight: item.grossWeight,
        netWeight: item.netWeight,
        lines: item.lines.map((line) => ({
          lineId: line.lineId,
          receivedQuantity: line.receivedQuantity,
          rolls: line.rolls,
        })),
      })),
    },
    LOAD_USER
  );
  await processRolls.ensureProcessRolls(po.id, LOAD_USER);
  await spreadWeights(po, order);
  for (let index = 0; index < order.lots.length; index += 1) {
    await quality.decideReceivedLot(
      { poId: po.id, lotNumber: order.lots[index].lotNumber, action: 'pass', remarks: 'Mill-order import' },
      LOAD_USER
    );
  }
  return po;
}

/**
 * @param {object} order
 */
function expectedRolls(order) {
  return order.lots.reduce((sum, lot) => sum + sumField(lot.lines, 'rolls'), 0);
}

/**
 * @param {object} order
 * @param {boolean} strict
 */
async function reportOrder(order, strict) {
  const po = await PurchaseOrder.findOne({ number: order.number });
  if (!po) {
    console.log(`${order.number}: missing`);
    if (strict) throw new Error(`${order.number} was not saved`);
    return;
  }
  const lot = await FabricLot.findOne({ poId: po.id }).sort({ createdAt: -1 });
  const lists = lot ? await PackingList.find({ lotId: lot.id }) : [];
  const grn = await GoodsReceipt.findOne({ poId: po.id, number: `GRN-${order.number}-P` });
  const rolls = await FabricRoll.find({ poId: po.id });
  const barcodes = rolls.map((roll) => roll.barcode);
  const movements = barcodes.length
    ? await StockMovement.countDocuments({ entityType: 'roll', entityId: { $in: barcodes } })
    : 0;
  const unallocated = rolls.filter((roll) => {
    const received = (po.receivedLots || []).find((item) => item.lotNumber === roll.receivedLotNumber);
    return roll.qcStatus === 'passed' && roll.status === 'received' && received && received.qcStatus === 'passed';
  }).length;
  console.log(
    `${order.number} ${po.status} packlists=${lists.length}/${order.packlists.length} lots=${
      (po.receivedLots || []).length
    } grn=${grn ? grn.number : 'none'} rolls=${rolls.length} unallocated=${movements === 0 ? unallocated : 0}`
  );
  if (!strict) return;
  const problems = [];
  if (!order.lots.length) {
    if (po.status !== 'Submitted to Vendor' && po.status !== 'In Transit') {
      problems.push(`${order.number} status is ${po.status}`);
    }
  } else if (!['Received', 'Partially Received'].includes(po.status)) {
    problems.push(`${order.number} status is ${po.status}`);
  }
  if (order.packlists.length && (!lot || lot.status !== 'approved')) {
    problems.push(`${order.number} cutoff is not approved`);
  }
  if (order.packlists.length && lists.length !== order.packlists.length) {
    problems.push(`${order.number} packing list count is ${lists.length}`);
  }
  if (order.lots.length && !grn) problems.push(`${order.number} has no process GRN`);
  if (order.lots.length && rolls.length !== expectedRolls(order)) {
    problems.push(`${order.number} roll count is ${rolls.length}, expected ${expectedRolls(order)}`);
  }
  if (order.lots.length && movements !== 0) problems.push(`${order.number} has ${movements} rack movements`);
  if (
    order.lots.length &&
    !rolls.every((roll) => Number(roll.grossWeight) > 0 && Number(roll.netWeight) > 0 && Number(roll.qtyMeters) > 0)
  ) {
    problems.push(`${order.number} has a roll without gross, net, and metres`);
  }
  if (problems.length) throw new Error(problems.join('\n'));
}

/**
 * @param {object[]} orders
 * @param {string[]} warnings
 */
function printSummary(orders, warnings) {
  console.log(`Orders: ${orders.length}`);
  orders.forEach((order) => {
    const synthRolls = expectedRolls(order);
    console.log(
      `  ${order.number}: lines=${order.lines.length} packlists=${order.packlists.length} lots=${order.lots.length} synthRolls=${synthRolls}`
    );
  });
  if (warnings.length) {
    console.log(`Warnings (${warnings.length}):`);
    warnings.slice(0, 40).forEach((message) => console.log(`  - ${message}`));
    if (warnings.length > 40) console.log(`  ... ${warnings.length - 40} more`);
  }
}

async function main() {
  const args = parseArgs(process.argv);
  dotenv.config({ path: path.join(root, '.env') });
  const url = process.env.MONGODB_URL;
  if (!url) {
    console.error('MONGODB_URL is required');
    process.exit(1);
  }
  await mongoose.connect(url, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });
  try {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(args.file);
    const lookup = {
      fabrics: await FabricCatalog.find({}).lean(),
      suppliers: await FabricSupplier.find({}).lean(),
      units: await FabricMeasurement.find({}).lean(),
    };
    let { orders, warnings } = buildOrders(workbook, lookup);
    if (args.remapThousands != null) {
      orders = remapOrderNumbers(orders, args.remapThousands);
      console.log(`Remapped PO numbers with thousands=${args.remapThousands}`);
    }
    printSummary(orders, warnings);
    if (args.dryRun) {
      console.log('Dry run only. Nothing was written.');
      return;
    }
    const numbers = orders.map((order) => order.number);
    const existing = await PurchaseOrder.find({ number: { $in: numbers } }).select('number');
    const existingSet = new Set(existing.map((row) => row.number));
    if (existing.length) {
      console.log(`Already present (skipped): ${[...existingSet].join(', ')}`);
    }
    const pending = orders.filter((order) => !existingSet.has(order.number));
    if (!pending.length) {
      console.log('Already loaded. Nothing was written.');
      for (let index = 0; index < orders.length; index += 1) await reportOrder(orders[index], false);
      return;
    }
    for (let index = 0; index < pending.length; index += 1) {
      await loadOrder(pending[index]);
      console.log(`Loaded ${pending[index].number}`);
    }
    for (let index = 0; index < existing.length; index += 1) {
      const order = orders.find((row) => row.number === existing[index].number);
      if (order) await reportOrder(order, false);
    }
    for (let index = 0; index < pending.length; index += 1) await reportOrder(pending[index], true);
  } finally {
    await mongoose.disconnect();
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
