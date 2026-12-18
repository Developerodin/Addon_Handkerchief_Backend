/* eslint-disable no-console, no-await-in-loop */
import path from 'path';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import ExcelJS from 'exceljs';
import FabricCatalog from '../src/models/fabricCatalog.model.js';
import FabricMeasurement from '../src/models/fabricMeasurement.model.js';
import FabricSupplier from '../src/models/fabricSupplier.model.js';
import { FabricLot, FabricRoll, GoodsReceipt, PackingList, PurchaseOrder, StockMovement } from '../src/models/store.model.js';
import { round3 } from '../src/services/factory/rollBalance.js';
import * as packing from '../src/services/factory/packingList.service.js';
import * as processRolls from '../src/services/factory/processRolls.service.js';
import * as receivedLots from '../src/services/factory/receivedLots.service.js';
import * as quality from '../src/services/quality.service.js';
import * as store from '../src/services/store.service.js';

const root = path.resolve(path.dirname(process.argv[1]), '..');
const WORKBOOK = path.join(root, 'data-capturing', 'fabric-purchase-pipeline.xlsx');
const LOAD_USER = { name: 'pipeline-load' };
const PREFERRED_SORTS = ['H0002W', 'H0006C', 'H0016A'];
const SUPPLIER_NAME = 'Ak';
const UNIT_NAME = 'Meter';
const PO_COUNT = 10;
const FIRST_PO = 9101;
const PURCHASE_DATE = '2026-11-02';
const SHIPMENT_DATE = '2026-11-03';
const DELIVERY_DATE = '2026-11-16';

const PO_COLUMNS = ['PO no', 'supplierName', 'purchaseDate', 'creditDays', 'estimatedDelivery', 'notes'];
const LINE_COLUMNS = ['PO no', 'Item no', 'Sort No', 'Quantity', 'Unit', 'Rate', 'GST %', 'Est. Delivery'];
const PACK_COLUMNS = [
  'PO no',
  'Item no',
  'Sort No',
  'packingListCode',
  'courierName',
  'shipmentDate',
  'expectedDelivery',
  'rolls',
  'weight',
  'totalQty',
];
const CARTON_COLUMNS = ['PO No.', 'packingListCode', 'Sort No.', 'Carton No', 'grossWeight', 'netWeight', 'qty'];
const LOT_COLUMNS = ['PO no', 'Item no', 'Sort No', 'lotNumber', 'quantity', 'rolls', 'grossWeight', 'netWeight'];

const TWO_ITEMS = [
  {
    quantity: 200,
    rolls: 2,
    cartons: [
      { qty: 100, gross: 16.2, net: 15.4 },
      { qty: 100, gross: 16.2, net: 15.4 },
    ],
  },
  { quantity: 150, rolls: 1, cartons: [{ qty: 150, gross: 16.1, net: 15.4 }] },
];

const THREE_ITEMS = [
  { quantity: 200, rolls: 1, cartons: [{ qty: 200, gross: 18, net: 17 }] },
  { quantity: 150, rolls: 1, cartons: [{ qty: 150, gross: 14, net: 13.2 }] },
  { quantity: 100, rolls: 1, cartons: [{ qty: 100, gross: 10, net: 9.3 }] },
];

/**
 * Text from an Excel cell, including dates and rich text.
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
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text || '').join('').trim();
    if (value.result != null) return cellText(value.result);
    return '';
  }
  return String(value).trim();
}

/**
 * A finite number from a cell, or null when the cell is blank or not numeric.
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
 * Item numbers stay the line id the other sheets already use.
 * @param {unknown} value
 */
function itemNoOf(value) {
  const parsed = numberOf(value);
  if (parsed != null && Number.isInteger(parsed)) return String(parsed);
  return cellText(value);
}

/**
 * Calendar date as YYYY-MM-DD.
 * @param {unknown} value
 */
function dateOf(value) {
  const text = cellText(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : text;
}

/**
 * True when two weights or quantities match at three decimals.
 * @param {number} left
 * @param {number} right
 */
function sameNumber(left, right) {
  return Math.abs(round3(left) - round3(right)) <= 0.001;
}

/**
 * Splits a total across rolls in thousandths so the shares add back to the total.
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
 * Supplier tear weight in kilograms, or null when the master has none.
 * @param {{ tearWeight?: number | null } | null | undefined} supplier
 */
function tearWeightOf(supplier) {
  const weight = supplier && supplier.tearWeight;
  return typeof weight === 'number' && Number.isFinite(weight) ? weight : null;
}

/**
 * Case-insensitive match on a trimmed name.
 * @param {string} left
 * @param {string} right
 */
function sameName(left, right) {
  return String(left || '').trim().toLowerCase() === String(right || '').trim().toLowerCase();
}

/**
 * Reads one sheet into row objects keyed by the header text.
 * @param {import('exceljs').Workbook} workbook
 * @param {string} name
 * @param {string[]} columns
 */
function readSheet(workbook, name, columns) {
  const sheet = workbook.getWorksheet(name);
  if (!sheet) throw new Error(`Workbook is missing the ${name} sheet`);
  const header = [];
  sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, col) => {
    header[col] = cellText(cell.value);
  });
  const present = new Set(header.filter(Boolean));
  const missing = columns.filter((column) => !present.has(column));
  if (missing.length) throw new Error(`${name} is missing columns: ${missing.join(', ')}`);
  const records = [];
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const record = { rowNumber };
    let blank = true;
    header.forEach((key, col) => {
      if (!key) return;
      const { value } = row.getCell(col);
      record[key] = value;
      if (cellText(value) !== '') blank = false;
    });
    if (!blank) records.push(record);
  }
  return records;
}

/**
 * @param {import('exceljs').Workbook} workbook
 * @param {string} name
 * @param {string[]} columns
 * @param {object[]} records
 */
function addSheet(workbook, name, columns, records) {
  const sheet = workbook.addWorksheet(name);
  sheet.addRow(columns);
  records.forEach((record) => {
    sheet.addRow(columns.map((header) => record[header]));
  });
  sheet.getRow(1).font = { bold: true };
  columns.forEach((header, index) => {
    sheet.getColumn(index + 1).width = Math.max(header.length + 2, 16);
  });
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
}

/**
 * Distinct catalog rows that have a sort number, sample sorts first.
 * @param {object[]} fabrics
 */
function usableFabrics(fabrics) {
  const ranked = fabrics
    .filter((fabric) => String(fabric.fabricSortNo || '').trim())
    .map((fabric) => ({ ...fabric, fabricSortNo: String(fabric.fabricSortNo).trim() }));
  ranked.sort((left, right) => {
    const leftPreferred = PREFERRED_SORTS.indexOf(left.fabricSortNo);
    const rightPreferred = PREFERRED_SORTS.indexOf(right.fabricSortNo);
    const leftRank = leftPreferred === -1 ? PREFERRED_SORTS.length : leftPreferred;
    const rightRank = rightPreferred === -1 ? PREFERRED_SORTS.length : rightPreferred;
    if (leftRank !== rightRank) return leftRank - rightRank;
    if (left.status !== right.status) return left.status === 'active' ? -1 : 1;
    return left.fabricSortNo.localeCompare(right.fabricSortNo);
  });
  const seen = new Set();
  return ranked.filter((fabric) => {
    const key = fabric.fabricSortNo.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * @param {object[]} fabrics
 * @param {number} index
 * @param {number} count
 */
function fabricsForOrder(fabrics, index, count) {
  const picked = [];
  for (let offset = 0; offset < count; offset += 1) {
    picked.push(fabrics[(index + offset) % fabrics.length]);
  }
  return picked;
}

/**
 * @param {object} fabric
 */
function sheetRate(fabric) {
  const rate = Number(fabric.rate);
  return rate > 0 ? rate : 100;
}

/**
 * Ten purchase orders, each with two or three different sort numbers.
 * @param {object[]} fabrics
 * @param {{ name: string }} supplier
 */
function buildCapture(fabrics, supplier) {
  const pos = [];
  const lines = [];
  const packs = [];
  const cartons = [];
  const lots = [];
  for (let index = 0; index < PO_COUNT; index += 1) {
    const suffix = FIRST_PO + index;
    const number = `PO-2026-${suffix}`;
    const itemCount = fabrics.length >= 3 && index % 2 === 1 ? 3 : 2;
    const plans = itemCount === 3 ? THREE_ITEMS : TWO_ITEMS;
    const chosen = fabricsForOrder(fabrics, index, itemCount);
    const packingListCode = `PL-${suffix}`;
    const lotNumber = `MILL-${suffix}`;
    let gross = 0;
    let net = 0;
    let qty = 0;
    let rolls = 0;
    const orderCartons = [];
    const itemLots = [];
    chosen.forEach((fabric, itemIndex) => {
      const plan = plans[itemIndex];
      const itemNo = itemIndex + 1;
      lines.push({
        'PO no': number,
        'Item no': itemNo,
        'Sort No': fabric.fabricSortNo,
        Quantity: plan.quantity,
        Unit: UNIT_NAME,
        Rate: sheetRate(fabric),
        'GST %': 5,
        'Est. Delivery': DELIVERY_DATE,
      });
      plan.cartons.forEach((carton) => {
        gross += carton.gross;
        net += carton.net;
        qty += carton.qty;
        rolls += 1;
        orderCartons.push({
          sortNo: fabric.fabricSortNo,
          qty: carton.qty,
          gross: carton.gross,
          net: carton.net,
        });
      });
      itemLots.push({
        'PO no': number,
        'Item no': itemNo,
        'Sort No': fabric.fabricSortNo,
        lotNumber,
        quantity: plan.quantity,
        rolls: plan.rolls,
      });
    });
    const lotGross = round3(gross);
    const lotNet = round3(net);
    itemLots.forEach((row) => {
      lots.push({ ...row, grossWeight: lotGross, netWeight: lotNet });
    });
    chosen.forEach((fabric, itemIndex) => {
      packs.push({
        'PO no': number,
        'Item no': itemIndex + 1,
        'Sort No': fabric.fabricSortNo,
        packingListCode,
        courierName: 'Blue Dart',
        shipmentDate: SHIPMENT_DATE,
        expectedDelivery: DELIVERY_DATE,
        rolls,
        weight: lotGross,
        totalQty: qty,
      });
    });
    orderCartons.forEach((carton, cartonIndex) => {
      cartons.push({
        'PO No.': number,
        packingListCode,
        'Sort No.': carton.sortNo,
        'Carton No': `C-${suffix}-${cartonIndex + 1}`,
        grossWeight: carton.gross,
        netWeight: carton.net,
        qty: carton.qty,
      });
    });
    pos.push({
      'PO no': number,
      supplierName: supplier.name,
      purchaseDate: PURCHASE_DATE,
      creditDays: 30,
      estimatedDelivery: DELIVERY_DATE,
      notes: 'Pipeline test load',
    });
  }
  return { pos, lines, packs, cartons, lots };
}

/**
 * Rewrites the capture workbook. Does not insert purchase orders.
 * @param {object[]} fabrics
 * @param {{ name: string, address?: string, paymentTerms?: string }} supplier
 */
async function writeCapture(fabrics, supplier) {
  const capture = buildCapture(fabrics, supplier);
  const workbook = new ExcelJS.Workbook();
  addSheet(workbook, 'PO', PO_COLUMNS, capture.pos);
  addSheet(workbook, 'PO Lines', LINE_COLUMNS, capture.lines);
  addSheet(workbook, 'Packlist', PACK_COLUMNS, capture.packs);
  addSheet(workbook, 'Cartons', CARTON_COLUMNS, capture.cartons);
  addSheet(workbook, 'Lot details', LOT_COLUMNS, capture.lots);
  await workbook.xlsx.writeFile(WORKBOOK);
  const sorts = [...new Set(capture.lines.map((line) => line['Sort No']))].join(', ');
  console.log(`Wrote ${capture.pos.length} purchase orders to ${WORKBOOK}`);
  console.log(`Supplier ${supplier.name}, payment terms: ${supplier.paymentTerms || '(none)'}`);
  console.log(`Sort numbers: ${sorts}`);
}

/**
 * @param {string[]} errors
 * @param {string} message
 */
function pushError(errors, message) {
  errors.push(message);
}

/**
 * @param {object[]} rows
 * @param {string} field
 */
function sumField(rows, field) {
  return rows.reduce((sum, row) => sum + (Number(row[field]) || 0), 0);
}

/**
 * @param {object[]} fabrics
 * @param {string} sortNo
 */
function findFabric(fabrics, sortNo) {
  return fabrics.find((fabric) => sameName(fabric.fabricSortNo, sortNo)) || null;
}

/**
 * @param {object[]} suppliers
 * @param {string} name
 */
function findSupplier(suppliers, name) {
  return suppliers.find((supplier) => sameName(supplier.name, name)) || null;
}

/**
 * Meter is a length. Another category with the same name is only a fallback.
 * @param {object[]} units
 * @param {string} name
 */
function findUnit(units, name) {
  const matches = units.filter((unit) => sameName(unit.name, name));
  return matches.find((unit) => unit.category === 'length') || matches[0] || null;
}

/**
 * @param {object[]} records
 * @param {object} lookup
 * @param {string[]} errors
 */
function parseOrders(records, lookup, errors) {
  const orders = [];
  const byNumber = new Map();
  records.po.forEach((row) => {
    const label = `PO row ${row.rowNumber}`;
    const number = cellText(row['PO no']);
    const supplierName = cellText(row.supplierName);
    const purchaseDate = dateOf(row.purchaseDate);
    const creditDays = numberOf(row.creditDays);
    const estimatedDelivery = dateOf(row.estimatedDelivery);
    if (!number) pushError(errors, `${label}: PO no is required`);
    if (number && byNumber.has(number)) pushError(errors, `${label}: ${number} is duplicated`);
    if (!supplierName) pushError(errors, `${label}: supplierName is required`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)) pushError(errors, `${label}: purchaseDate must be a date`);
    if (creditDays == null || creditDays < 0) pushError(errors, `${label}: creditDays must be 0 or more`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(estimatedDelivery)) pushError(errors, `${label}: estimatedDelivery must be a date`);
    const supplier = supplierName ? findSupplier(lookup.suppliers, supplierName) : null;
    if (supplierName && !supplier) pushError(errors, `${label}: supplier ${supplierName} was not found`);
    const order = {
      number,
      supplierName,
      purchaseDate,
      creditDays: creditDays || 0,
      estimatedDelivery,
      notes: cellText(row.notes),
      supplier,
      lines: [],
      packlists: [],
      lots: [],
    };
    orders.push(order);
    if (number) byNumber.set(number, order);
  });
  if (!orders.length) pushError(errors, 'The PO sheet has no orders');
  return { orders, byNumber };
}

/**
 * @param {object[]} records
 * @param {Map<string, object>} byNumber
 * @param {object} lookup
 * @param {string[]} errors
 */
function attachLines(records, byNumber, lookup, errors) {
  records.forEach((row) => {
    const label = `PO Lines row ${row.rowNumber}`;
    const number = cellText(row['PO no']);
    const order = byNumber.get(number);
    const lineId = itemNoOf(row['Item no']);
    const sortNo = cellText(row['Sort No']);
    const quantity = numberOf(row.Quantity);
    const unitName = cellText(row.Unit);
    const rate = numberOf(row.Rate);
    const gstPercent = numberOf(row['GST %']);
    const estimatedDelivery = dateOf(row['Est. Delivery']);
    if (!order) pushError(errors, `${label}: ${number || 'blank PO no'} is not on the PO sheet`);
    if (!lineId) pushError(errors, `${label}: Item no is required`);
    if (order && lineId && order.lines.some((line) => line.lineId === lineId)) {
      pushError(errors, `${label}: item ${lineId} is duplicated on ${number}`);
    }
    if (!sortNo) pushError(errors, `${label}: Sort No is required`);
    const fabric = sortNo ? findFabric(lookup.fabrics, sortNo) : null;
    if (sortNo && !fabric) pushError(errors, `${label}: sort ${sortNo} was not found`);
    if (!(quantity > 0)) pushError(errors, `${label}: quantity must be greater than 0`);
    const unit = unitName ? findUnit(lookup.units, unitName) : null;
    if (!unitName || !unit) pushError(errors, `${label}: unit ${unitName || '(blank)'} was not found`);
    if (!(rate > 0)) pushError(errors, `${label}: rate must be greater than 0`);
    if (gstPercent == null || gstPercent < 0 || gstPercent > 100) pushError(errors, `${label}: GST must be between 0 and 100`);
    if (estimatedDelivery && !/^\d{4}-\d{2}-\d{2}$/.test(estimatedDelivery)) {
      pushError(errors, `${label}: Est. Delivery must be a date`);
    }
    if (!order) return;
    order.lines.push({
      lineId,
      sortNo,
      quantity: quantity || 0,
      unitName,
      rate: rate || 0,
      gstPercent: gstPercent || 0,
      estimatedDelivery: estimatedDelivery || order.estimatedDelivery,
      fabric,
      unit,
    });
  });
}

/**
 * @param {object[]} records
 * @param {Map<string, object>} byNumber
 * @param {string[]} errors
 */
function attachPacklists(records, byNumber, errors) {
  const grouped = new Map();
  records.forEach((row) => {
    const label = `Packlist row ${row.rowNumber}`;
    const number = cellText(row['PO no']);
    const order = byNumber.get(number);
    const lineId = itemNoOf(row['Item no']);
    const sortNo = cellText(row['Sort No']);
    const packingListCode = cellText(row.packingListCode);
    const courierName = cellText(row.courierName);
    const shipmentDate = dateOf(row.shipmentDate);
    const expectedDelivery = dateOf(row.expectedDelivery);
    const rolls = numberOf(row.rolls);
    const weight = numberOf(row.weight);
    const totalQty = numberOf(row.totalQty);
    if (!order) pushError(errors, `${label}: ${number || 'blank PO no'} is not on the PO sheet`);
    if (!packingListCode) pushError(errors, `${label}: packingListCode is required`);
    if (!courierName) pushError(errors, `${label}: courierName is required`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(shipmentDate)) pushError(errors, `${label}: shipmentDate must be a date`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expectedDelivery)) pushError(errors, `${label}: expectedDelivery must be a date`);
    if (!(rolls > 0)) pushError(errors, `${label}: rolls must be greater than 0`);
    if (!(weight > 0)) pushError(errors, `${label}: weight must be greater than 0`);
    if (!(totalQty > 0)) pushError(errors, `${label}: totalQty must be greater than 0`);
    const line = order && order.lines.find((item) => item.lineId === lineId);
    if (order && !line) pushError(errors, `${label}: item ${lineId || '(blank)'} is not on ${number}`);
    if (line && sortNo && line.sortNo.toLowerCase() !== sortNo.toLowerCase()) {
      pushError(errors, `${label}: sort ${sortNo} does not match item ${lineId}`);
    }
    if (!order || !packingListCode) return;
    const key = `${number}:${packingListCode}`;
    let pack = grouped.get(key);
    if (!pack) {
      pack = {
        packingListCode,
        courierName,
        shipmentDate,
        expectedDelivery,
        rolls: rolls || 0,
        weight: weight || 0,
        totalQty: totalQty || 0,
        lines: [],
        cartons: [],
      };
      grouped.set(key, pack);
      order.packlists.push(pack);
    } else if (
      pack.rolls !== rolls ||
      !sameNumber(pack.weight, weight || 0) ||
      !sameNumber(pack.totalQty, totalQty || 0) ||
      pack.courierName !== courierName ||
      pack.shipmentDate !== shipmentDate ||
      pack.expectedDelivery !== expectedDelivery
    ) {
      pushError(errors, `${label}: ${packingListCode} does not repeat the same rolls, weight, and total quantity`);
    }
    if (pack.lines.some((item) => item.lineId === lineId)) {
      pushError(errors, `${label}: item ${lineId} is duplicated on ${packingListCode}`);
    }
    pack.lines.push({ lineId, sortNo });
  });
}

/**
 * @param {object[]} records
 * @param {Map<string, object>} byNumber
 * @param {object} lookup
 * @param {string[]} errors
 */
function attachCartons(records, byNumber, lookup, errors) {
  const seenCodes = new Map();
  records.forEach((row) => {
    const label = `Cartons row ${row.rowNumber}`;
    const number = cellText(row['PO No.']);
    const order = byNumber.get(number);
    const packingListCode = cellText(row.packingListCode);
    const sortNo = cellText(row['Sort No.']);
    const cartonNumber = cellText(row['Carton No']);
    const grossWeight = numberOf(row.grossWeight);
    const netWeight = numberOf(row.netWeight);
    const qty = numberOf(row.qty);
    if (!order) pushError(errors, `${label}: ${number || 'blank PO no'} is not on the PO sheet`);
    if (!packingListCode) pushError(errors, `${label}: packingListCode is required`);
    if (!cartonNumber) pushError(errors, `${label}: Carton No is required`);
    if (!(grossWeight > 0)) pushError(errors, `${label}: grossWeight must be greater than 0`);
    if (!(netWeight > 0)) pushError(errors, `${label}: netWeight must be greater than 0`);
    if (!(qty > 0)) pushError(errors, `${label}: qty must be greater than 0`);
    const owner = seenCodes.get(packingListCode);
    if (packingListCode && owner && owner !== number) {
      pushError(errors, `${label}: ${packingListCode} is already used on ${owner}`);
    }
    if (packingListCode && !owner) seenCodes.set(packingListCode, number);
    const pack = order && order.packlists.find((item) => item.packingListCode === packingListCode);
    if (order && packingListCode && !pack) pushError(errors, `${label}: ${packingListCode} is not on the Packlist sheet for ${number}`);
    const fabric = sortNo ? findFabric(lookup.fabrics, sortNo) : null;
    if (sortNo && !fabric) pushError(errors, `${label}: sort ${sortNo} was not found`);
    if (pack && sortNo && !pack.lines.some((line) => line.sortNo.toLowerCase() === sortNo.toLowerCase())) {
      pushError(errors, `${label}: sort ${sortNo} is not on ${packingListCode}`);
    }
    if (!pack) return;
    pack.cartons.push({
      sortNo,
      cartonNumber,
      grossWeight: grossWeight || 0,
      netWeight: netWeight || 0,
      qty: qty || 0,
      fabric,
    });
  });
}

/**
 * @param {object[]} records
 * @param {Map<string, object>} byNumber
 * @param {string[]} errors
 */
function attachLots(records, byNumber, errors) {
  const grouped = new Map();
  records.forEach((row) => {
    const label = `Lot details row ${row.rowNumber}`;
    const number = cellText(row['PO no']);
    const order = byNumber.get(number);
    const lineId = itemNoOf(row['Item no']);
    const sortNo = cellText(row['Sort No']);
    const lotNumber = cellText(row.lotNumber);
    const receivedQuantity = numberOf(row.quantity);
    const rolls = numberOf(row.rolls);
    const grossWeight = numberOf(row.grossWeight);
    const netWeight = numberOf(row.netWeight);
    if (!order) pushError(errors, `${label}: ${number || 'blank PO no'} is not on the PO sheet`);
    if (!lotNumber) pushError(errors, `${label}: lotNumber is required`);
    if (!(receivedQuantity > 0)) pushError(errors, `${label}: quantity must be greater than 0`);
    if (!(rolls > 0)) pushError(errors, `${label}: rolls must be greater than 0`);
    if (!(grossWeight > 0)) pushError(errors, `${label}: grossWeight must be greater than 0`);
    if (!(netWeight > 0)) pushError(errors, `${label}: netWeight must be greater than 0`);
    const line = order && order.lines.find((item) => item.lineId === lineId);
    if (order && !line) pushError(errors, `${label}: item ${lineId || '(blank)'} is not on ${number}`);
    if (line && sortNo && line.sortNo.toLowerCase() !== sortNo.toLowerCase()) {
      pushError(errors, `${label}: sort ${sortNo} does not match item ${lineId}`);
    }
    if (!order || !lotNumber) return;
    const key = `${number}:${lotNumber}`;
    let lot = grouped.get(key);
    if (!lot) {
      lot = { lotNumber, grossWeight: grossWeight || 0, netWeight: netWeight || 0, lines: [] };
      grouped.set(key, lot);
      order.lots.push(lot);
    } else if (!sameNumber(lot.grossWeight, grossWeight || 0) || !sameNumber(lot.netWeight, netWeight || 0)) {
      pushError(errors, `${label}: ${lotNumber} does not repeat the same gross and net weight`);
    }
    if (lot.lines.some((item) => item.lineId === lineId)) {
      pushError(errors, `${label}: item ${lineId} is duplicated on ${lotNumber}`);
    }
    lot.lines.push({ lineId, sortNo, receivedQuantity: receivedQuantity || 0, rolls: rolls || 0 });
  });
}

/**
 * Carton rows, lot shares, and the lines each order still needs.
 * @param {object[]} orders
 * @param {string[]} errors
 */
function checkTotals(orders, errors) {
  orders.forEach((order) => {
    if (order.lines.length < 2) pushError(errors, `${order.number || 'PO'}: add at least two fabric items`);
    order.lines.forEach((line) => {
      const packed = order.packlists.some((pack) => pack.lines.some((item) => item.lineId === line.lineId));
      const received = order.lots.some((lot) => lot.lines.some((item) => item.lineId === line.lineId));
      if (!packed) pushError(errors, `${order.number}: item ${line.lineId} has no packlist row`);
      if (!received) pushError(errors, `${order.number}: item ${line.lineId} has no lot row`);
    });
    order.packlists.forEach((pack) => {
      if (pack.cartons.length !== pack.rolls) {
        pushError(errors, `${order.number} ${pack.packingListCode}: carton rows (${pack.cartons.length}) must equal rolls (${pack.rolls})`);
      }
      if (!sameNumber(sumField(pack.cartons, 'grossWeight'), pack.weight)) {
        pushError(errors, `${order.number} ${pack.packingListCode}: carton gross weight must equal packlist weight`);
      }
      if (!sameNumber(sumField(pack.cartons, 'qty'), pack.totalQty)) {
        pushError(errors, `${order.number} ${pack.packingListCode}: carton qty must equal packlist totalQty`);
      }
    });
    const tear = tearWeightOf(order.supplier);
    order.lots.forEach((lot) => {
      const rollCount = sumField(lot.lines, 'rolls');
      const grossShares = splitTotal(lot.grossWeight, rollCount);
      const netShares = tear == null ? splitTotal(lot.netWeight, rollCount) : grossShares.map((gross) => round3(gross - tear));
      if (grossShares.length !== rollCount || grossShares.some((share) => !(share > 0))) {
        pushError(errors, `${order.number} ${lot.lotNumber}: lot gross weight cannot be split across the rolls`);
      }
      if (netShares.length !== rollCount || netShares.some((share) => !(share > 0))) {
        pushError(errors, `${order.number} ${lot.lotNumber}: roll net weight must stay greater than 0`);
      }
      lot.lines.forEach((line) => {
        const metres = splitTotal(line.receivedQuantity, line.rolls);
        if (metres.length !== line.rolls || metres.some((share) => !(share > 0))) {
          pushError(errors, `${order.number} ${lot.lotNumber}: item ${line.lineId} metres cannot be split across the rolls`);
        }
      });
    });
  });
}

/**
 * @param {import('exceljs').Workbook} workbook
 * @param {{ fabrics: object[], suppliers: object[], units: object[] }} lookup
 */
function parseWorkbook(workbook, lookup) {
  const records = {
    po: readSheet(workbook, 'PO', PO_COLUMNS),
    lines: readSheet(workbook, 'PO Lines', LINE_COLUMNS),
    packs: readSheet(workbook, 'Packlist', PACK_COLUMNS),
    cartons: readSheet(workbook, 'Cartons', CARTON_COLUMNS),
    lots: readSheet(workbook, 'Lot details', LOT_COLUMNS),
  };
  const errors = [];
  const { orders, byNumber } = parseOrders(records, lookup, errors);
  attachLines(records.lines, byNumber, lookup, errors);
  attachPacklists(records.packs, byNumber, errors);
  attachCartons(records.cartons, byNumber, lookup, errors);
  attachLots(records.lots, byNumber, errors);
  checkTotals(orders, errors);
  if (errors.length) throw new Error(errors.join('\n'));
  return orders;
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
    millOldFabricSortNo: fabric.millOldFabricSortNo || '',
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
 * Numeric suffix of ROLL-{po}-{lot}-{sequence}.
 * @param {{ rollCode?: string }} roll
 */
function rollSequence(roll) {
  const parts = String(roll.rollCode || '').split('-');
  return Number(parts[parts.length - 1]) || 0;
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
    const netShares = tear == null ? splitTotal(lot.netWeight, lotRolls.length) : grossShares.map((gross) => round3(gross - tear));
    const metresByRoll = new Map();
    lot.lines.forEach((line) => {
      const lineRolls = lotRolls.filter((roll) => roll.lineId === line.lineId);
      if (lineRolls.length !== line.rolls) {
        throw new Error(`${order.number} ${lot.lotNumber}: item ${line.lineId} expected ${line.rolls} rolls and found ${lineRolls.length}`);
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
 * Create, submit, approve, pack, receive, barcode, weigh, and pass one order.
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
  const lotNumber = order.lots.length === 1 ? order.lots[0].lotNumber : '';
  for (let index = 0; index < order.packlists.length; index += 1) {
    const pack = order.packlists[index];
    const names = pack.lines
      .map((item) => order.lines.find((line) => line.lineId === item.lineId))
      .map((line) => (line && line.fabric ? line.fabric.name : ''))
      .filter(Boolean);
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
        courierName: pack.courierName,
        lineIds: pack.lines.map((item) => item.lineId),
        cartons: pack.cartons.map((carton) => cartonPayload(carton, lotNumber)),
      },
      {},
      LOAD_USER
    );
  }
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
      { poId: po.id, lotNumber: order.lots[index].lotNumber, action: 'pass', remarks: 'Pipeline load' },
      LOAD_USER
    );
  }
  return po;
}

/**
 * Rolls this order asked the lot sheet to mint.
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
  const movements = barcodes.length ? await StockMovement.countDocuments({ entityType: 'roll', entityId: { $in: barcodes } }) : 0;
  const passedLots = (po.receivedLots || []).filter((item) => item.qcStatus === 'passed').length;
  const unallocated = rolls.filter((roll) => {
    const received = (po.receivedLots || []).find((item) => item.lotNumber === roll.receivedLotNumber);
    return roll.qcStatus === 'passed' && roll.status === 'received' && received && received.qcStatus === 'passed';
  }).length;
  console.log(
    `${order.number} ${po.status} lot=${lot ? lot.status : 'none'} packlists=${lists.length} grn=${grn ? grn.number : 'none'} rolls=${
      rolls.length
    } unallocated=${movements === 0 ? unallocated : 0}`
  );
  if (!strict) return;
  const problems = [];
  if (po.status !== 'Received') problems.push(`${order.number} status is ${po.status}`);
  if (!lot || lot.status !== 'approved') problems.push(`${order.number} cutoff is not approved`);
  if (!lot || lot.qcStatus !== 'passed') problems.push(`${order.number} lot QC is not passed`);
  if (lists.length !== order.packlists.length) problems.push(`${order.number} packing list count is ${lists.length}`);
  if (!grn) problems.push(`${order.number} has no process GRN`);
  if (rolls.length !== expectedRolls(order)) problems.push(`${order.number} roll count is ${rolls.length}`);
  if (passedLots !== (po.receivedLots || []).length || passedLots < 1) problems.push(`${order.number} received lot is not passed`);
  if (movements !== 0) problems.push(`${order.number} has ${movements} rack movements`);
  const weighed = rolls.every((roll) => Number(roll.grossWeight) > 0 && Number(roll.netWeight) > 0 && Number(roll.qtyMeters) > 0);
  if (!weighed) problems.push(`${order.number} has a roll without gross, net, and metres`);
  const open = rolls.every((roll) => roll.qcStatus === 'passed' && roll.status === 'received');
  if (!open) problems.push(`${order.number} has a roll that is not passed and still received`);
  if (problems.length) throw new Error(problems.join('\n'));
}

/**
 * Reads sort numbers and the supplier, then rewrites the workbook.
 */
async function fillWorkbook() {
  const fabrics = usableFabrics(await FabricCatalog.find({}).lean());
  if (fabrics.length < 2) throw new Error('Need at least two fabric sort numbers in the catalog');
  const supplier = findSupplier(await FabricSupplier.find({}).lean(), SUPPLIER_NAME);
  if (!supplier) throw new Error(`Fabric supplier ${SUPPLIER_NAME} was not found`);
  if (!String(supplier.address || '').trim()) throw new Error(`Supplier ${supplier.name} has no address`);
  await writeCapture(fabrics, supplier);
}

/**
 * Loads every order in the workbook. Existing numbers are left as they are.
 */
async function loadWorkbook() {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(WORKBOOK);
  const lookup = {
    fabrics: await FabricCatalog.find({}).lean(),
    suppliers: await FabricSupplier.find({}).lean(),
    units: await FabricMeasurement.find({}).lean(),
  };
  const orders = parseWorkbook(workbook, lookup);
  const numbers = orders.map((order) => order.number);
  const existing = await PurchaseOrder.find({ number: { $in: numbers } }).select('number');
  if (existing.length === numbers.length) {
    console.log('Already loaded. Nothing was written.');
    for (let index = 0; index < orders.length; index += 1) await reportOrder(orders[index], false);
    return;
  }
  if (existing.length) {
    const names = existing.map((row) => row.number).join(', ');
    throw new Error(`Purchase order already exists: ${names}. Nothing was written.`);
  }
  for (let index = 0; index < orders.length; index += 1) {
    await loadOrder(orders[index]);
    console.log(`Loaded ${orders[index].number}`);
  }
  for (let index = 0; index < orders.length; index += 1) await reportOrder(orders[index], true);
}

async function main() {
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
    if (process.argv.includes('--fill')) await fillWorkbook();
    else await loadWorkbook();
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
