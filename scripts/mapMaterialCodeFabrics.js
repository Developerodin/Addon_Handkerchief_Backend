/**
 * Attach the fabric named by ADDON SORT NO on the "Material code" sheet
 * to each catalog item's fabric BOM.
 *
 * Size and consumption come from the BOM SHEET for the same material code.
 * Missing fabrics are reported and those items are left unchanged.
 * Items that already have a fabric BOM are skipped.
 *
 *   NODE_ENV=development node scripts/mapMaterialCodeFabrics.js
 *   NODE_ENV=development node scripts/mapMaterialCodeFabrics.js --apply
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import FabricCatalog from '../src/models/fabricCatalog.model.js';
import Product from '../src/models/product.model.js';
import { updateProductById } from '../src/services/product.service.js';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKBOOK = path.resolve(__dirname, '../../Handkerchief Software Working.xlsx');

/** Python reader: prints material-code rows joined with BOM sheet fabric details. */
const READER_PY = `
import json as jsonlib, sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1], data_only=True)

def text(v):
    return "" if v is None else str(v).strip()

mat = wb["Material code"]
headers = [text(c.value) for c in mat[1]]
idx = {h: i for i, h in enumerate(headers)}

def cell(row, key):
    if key not in idx or idx[key] >= len(row):
        return ""
    return text(row[idx[key]])

bom_ws = wb["BOM SHEET"]
bom_headers = [text(c.value) for c in bom_ws[2]]
bom_idx = {h: i for i, h in enumerate(bom_headers)}

def bom_cell(row, key):
    if key not in bom_idx or bom_idx[key] >= len(row):
        return ""
    return text(row[bom_idx[key]])

bom = {}
for row in bom_ws.iter_rows(min_row=3, values_only=True):
    code = bom_cell(row, "MATERIAL CODE")
    if not code:
        continue
    bom[code] = {
        "fabricMaster": bom_cell(row, "Fabric Master"),
        "size": bom_cell(row, "Size"),
        "uom": bom_cell(row, "UOM"),
        "piecesPerMeter": bom_cell(row, "FABRIC CONSUMPTION (Pcs output per Meter)"),
    }

out = []
for n, row in enumerate(mat.iter_rows(min_row=2, values_only=True), start=2):
    code = cell(row, "MATERIAL CODE")
    if not code:
        continue
    details = bom.get(code, {})
    out.append({
        "row": n,
        "materialCode": code,
        "addonSortNo": cell(row, "ADDON SORT NO"),
        "size": details.get("size") or cell(row, "Size"),
        "uom": details.get("uom") or cell(row, "Measurement") or "CM",
        "piecesPerMeter": details.get("piecesPerMeter") or "",
        "bomFabric": details.get("fabricMaster") or "",
    })
print(jsonlib.dumps(out))
`;

/**
 * Reads a CLI flag value.
 * @param {string} flag - Flag such as "--file"
 * @returns {string|null}
 */
const argValue = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
};

/**
 * Normalizes a sort number for matching.
 * @param {unknown} value
 * @returns {string}
 */
const sortKey = (value) => String(value || '').trim().toUpperCase();

/**
 * Reads material-code rows and their BOM fabric details.
 * @param {string} workbookPath
 * @returns {Array<object>}
 */
const readRows = (workbookPath) => {
  try {
    const raw = execFileSync('python3', ['-c', READER_PY, workbookPath], {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    });
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`Could not read workbook ${workbookPath}: ${error.message}`);
  }
};

/**
 * Builds one fabric BOM line for an item.
 * @param {object} row - Sheet row
 * @param {object} fabric - Matched fabric catalog document
 * @returns {object}
 */
const toBomLine = (row, fabric) => {
  const piecesPerMeter = Number(row.piecesPerMeter) || 0;
  return {
    fabricCatalogId: String(fabric._id),
    fabricName: fabric.name || '',
    piecesPerMeter,
    quantity: piecesPerMeter > 0 ? Number((1 / piecesPerMeter).toFixed(6)) : 0,
    sizeLabel: row.size || '',
    uom: row.uom || 'CM',
    unitCost: Number(fabric.rate) || 0,
    bomLineId: `fabric-${sortKey(row.addonSortNo)}`,
  };
};

/**
 * Plans fabric mappings and reports sort numbers with no fabric master.
 * @param {Array<object>} rows
 * @returns {Promise<object>}
 */
const planMappings = async (rows) => {
  const fabrics = await FabricCatalog.find().select('name fabricSortNo rate status').lean();
  const fabricBySort = new Map();
  for (const fabric of fabrics) {
    const key = sortKey(fabric.fabricSortNo);
    if (key && !fabricBySort.has(key)) fabricBySort.set(key, fabric);
  }

  const products = await Product.find({ materialCode: { $in: rows.map((r) => r.materialCode) } })
    .select('materialCode bom')
    .lean();
  const productByCode = new Map(products.map((p) => [p.materialCode, p]));

  const plan = {
    sheetRows: rows.length,
    fabricsInDb: fabrics.length,
    ready: [],
    missingFabrics: [],
    missingItems: [],
    alreadyMapped: [],
    sheetMismatches: [],
  };

  for (const row of rows) {
    const sort = sortKey(row.addonSortNo);
    if (row.bomFabric && sortKey(row.bomFabric) !== sort) {
      plan.sheetMismatches.push(`${row.materialCode}: ADDON SORT NO ${row.addonSortNo}, BOM SHEET ${row.bomFabric}`);
    }
    const product = productByCode.get(row.materialCode);
    if (!product) {
      plan.missingItems.push(row.materialCode);
      continue;
    }
    const fabric = fabricBySort.get(sort);
    if (!fabric) {
      plan.missingFabrics.push({ materialCode: row.materialCode, addonSortNo: row.addonSortNo, row: row.row });
      continue;
    }
    if (Array.isArray(product.bom) && product.bom.length > 0) {
      plan.alreadyMapped.push(row.materialCode);
      continue;
    }
    plan.ready.push({
      productId: product._id,
      materialCode: row.materialCode,
      addonSortNo: row.addonSortNo,
      bom: [toBomLine(row, fabric)],
    });
  }
  return plan;
};

/**
 * Writes planned fabric BOM lines onto items.
 * @param {Array<object>} ready
 * @returns {Promise<{updated: number, failed: string[]}>}
 */
const applyMappings = async (ready) => {
  const result = { updated: 0, failed: [] };
  for (const entry of ready) {
    try {
      await updateProductById(entry.productId, { bom: entry.bom });
      result.updated += 1;
    } catch (error) {
      result.failed.push(`${entry.materialCode}: ${error.message}`);
    }
  }
  return result;
};

/** Entry point. */
const main = async () => {
  const apply = process.argv.includes('--apply');
  const workbookPath = path.resolve(argValue('--file') || DEFAULT_WORKBOOK);
  if (!process.env.MONGODB_URL) throw new Error('MONGODB_URL is required');

  const rows = readRows(workbookPath);
  await mongoose.connect(process.env.MONGODB_URL, { useNewUrlParser: true, useUnifiedTopology: true });
  try {
    const plan = await planMappings(rows);
    const summary = {
      mode: apply ? 'APPLY' : 'DRY RUN',
      db: mongoose.connection.name,
      sheetRows: plan.sheetRows,
      fabricsInDb: plan.fabricsInDb,
      ready: plan.ready.length,
      alreadyMapped: plan.alreadyMapped.length,
      missingItems: plan.missingItems,
      missingFabrics: plan.missingFabrics,
      sheetMismatches: plan.sheetMismatches,
      sample: plan.ready.slice(0, 3).map((e) => ({
        materialCode: e.materialCode,
        addonSortNo: e.addonSortNo,
        bom: e.bom[0],
      })),
    };
    if (apply) {
      const applied = await applyMappings(plan.ready);
      summary.updated = applied.updated;
      summary.failed = applied.failed;
      if (applied.failed.length) process.exitCode = 1;
    }
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await mongoose.disconnect();
  }
};

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
