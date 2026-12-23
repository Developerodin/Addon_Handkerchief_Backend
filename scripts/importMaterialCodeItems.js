/**
 * Import every MATERIAL CODE from the "Material code" sheet of the working workbook
 * as a catalog item (Product).
 *
 * Only the item identity is created. Attributes, BOM, processes and style codes are left empty.
 * Existing items with the same material code are skipped, so the script is safe to re-run.
 *
 *   node scripts/importMaterialCodeItems.js            # dry run
 *   node scripts/importMaterialCodeItems.js --apply    # write to MONGODB_URL
 *   node scripts/importMaterialCodeItems.js --apply --file "/path/to/workbook.xlsx"
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import Category from '../src/models/category.model.js';
import Product from '../src/models/product.model.js';
import { createProduct } from '../src/services/product.service.js';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKBOOK = path.resolve(__dirname, '../../Handkerchief Software Working.xlsx');
const SHEET_NAME = 'Material code';
const CATEGORY_NAME = 'Handkerchiefs';
const PRODUCTION_TYPE = 'normal';
const IMPORT_TAG = 'Material code sheet import';

/** Python reader: prints the Material code sheet rows as JSON. */
const READER_PY = `
import json as jsonlib, sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1], data_only=True)
ws = wb[sys.argv[2]]
headers = [str(c.value or "").strip() for c in ws[1]]
idx = {h: i for i, h in enumerate(headers)}
def cell(row, key):
    v = row[idx[key]] if key in idx and idx[key] < len(row) else None
    return "" if v is None else str(v).strip()
out = []
for n, row in enumerate(ws.iter_rows(min_row=2, values_only=True), start=2):
    code = cell(row, "MATERIAL CODE")
    if not code:
        continue
    out.append({"row": n, "name": cell(row, "NAME"), "materialCode": code, "addonSortNo": cell(row, "ADDON SORT NO")})
print(jsonlib.dumps(out))
`;

/**
 * Reads a CLI flag value.
 * @param {string} flag - Flag such as "--file"
 * @returns {string|null} The value after the flag, or null
 */
const argValue = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
};

/**
 * Reads the Material code sheet from the workbook.
 * @param {string} workbookPath - Absolute path to the .xlsx file
 * @returns {Array<{row: number, name: string, materialCode: string, addonSortNo: string}>}
 */
const readMaterialCodes = (workbookPath) => {
  try {
    const raw = execFileSync('python3', ['-c', READER_PY, workbookPath, SHEET_NAME], {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    });
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`Could not read "${SHEET_NAME}" from ${workbookPath}: ${error.message}`);
  }
};

/**
 * Validates the sheet rows and rejects duplicate material codes.
 * @param {Array<{row: number, materialCode: string}>} rows
 * @returns {Array<object>} The same rows when valid
 */
const assertUniqueMaterialCodes = (rows) => {
  const seen = new Map();
  const duplicates = [];
  for (const row of rows) {
    if (seen.has(row.materialCode)) duplicates.push(`${row.materialCode} (rows ${seen.get(row.materialCode)}, ${row.row})`);
    else seen.set(row.materialCode, row.row);
  }
  if (duplicates.length) throw new Error(`Duplicate material codes in sheet: ${duplicates.join(', ')}`);
  return rows;
};

/**
 * Finds the Handkerchiefs category.
 * @returns {Promise<import('mongoose').Document>}
 */
const findCategory = async () => {
  const category = await Category.findOne({ name: CATEGORY_NAME, status: 'active' });
  if (!category) throw new Error(`Category "${CATEGORY_NAME}" not found`);
  return category;
};

/**
 * Builds the Product payload for one sheet row.
 * @param {{name: string, materialCode: string, addonSortNo: string}} row
 * @param {import('mongoose').Types.ObjectId} categoryId
 * @returns {object}
 */
const toProductPayload = (row, categoryId) => ({
  materialCode: row.materialCode,
  name: row.name,
  factoryCode: row.addonSortNo,
  category: categoryId,
  productionType: PRODUCTION_TYPE,
  description: IMPORT_TAG,
  attributes: {},
  bom: [],
  processes: [],
  rawMaterials: [],
  styleCodes: [],
  status: 'active',
});

/**
 * Creates missing items for the given rows.
 * @param {Array<object>} rows
 * @param {import('mongoose').Types.ObjectId} categoryId
 * @param {boolean} apply
 */
const importItems = async (rows, categoryId, apply) => {
  const codes = rows.map((r) => r.materialCode);
  const existing = await Product.find({ materialCode: { $in: codes } }).select('materialCode').lean();
  const existingCodes = new Set(existing.map((p) => p.materialCode));
  const pending = rows.filter((r) => !existingCodes.has(r.materialCode));
  const result = { sheetRows: rows.length, skippedExisting: existingCodes.size, created: 0, failed: [] };

  if (!apply) {
    result.pending = pending.length;
    result.sample = pending.slice(0, 5).map((r) => toProductPayload(r, categoryId));
    return result;
  }

  for (const row of pending) {
    try {
      await createProduct(toProductPayload(row, categoryId));
      result.created += 1;
    } catch (error) {
      result.failed.push(`${row.materialCode}: ${error.message}`);
    }
  }
  return result;
};

/** Entry point. */
const main = async () => {
  const apply = process.argv.includes('--apply');
  const workbookPath = path.resolve(argValue('--file') || DEFAULT_WORKBOOK);
  if (!process.env.MONGODB_URL) throw new Error('MONGODB_URL is required');

  const rows = assertUniqueMaterialCodes(readMaterialCodes(workbookPath));
  await mongoose.connect(process.env.MONGODB_URL, { useNewUrlParser: true, useUnifiedTopology: true });
  try {
    const category = await findCategory();
    console.log(`Mode: ${apply ? 'APPLY' : 'DRY RUN'} | db: ${mongoose.connection.name} | category: ${category.name}`);
    const result = await importItems(rows, category._id, apply);
    console.log(JSON.stringify(result, null, 2));
    console.log(`Total products now: ${await Product.countDocuments()}`);
    if (result.failed.length) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
};

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
