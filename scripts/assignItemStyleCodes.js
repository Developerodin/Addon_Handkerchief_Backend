/**
 * Assign workbook style codes to items by material code.
 * Each item keeps its own sort numbers. Sort No 1 is that item's new style, and higher numbers are older.
 * Dry run by default. Pass --apply to write.
 */
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import config from '../src/config/config.js';
import StyleCode from '../src/models/styleCode.model.js';
import Product from '../src/models/product.model.js';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const workbookPath = path.resolve(here, '../../Handkerchief Software Working.xlsx');
const SHEET = 'Material code';
const UNITS = 'Units of each material code to make Style Code';

/**
 * Normalize a spreadsheet cell to trimmed text.
 * @param {*} value
 * @returns {string}
 */
const clean = (value) => String(value ?? '').trim();

/**
 * Read material-to-style groups and assign sort numbers.
 * @returns {{ links: Map<string, string[]>, sorts: Map<string, number>, skipped: string[], newCount: number }}
 */
const readAssignments = () => {
  const XLSX = require(path.resolve(here, '../../Addon_Handkerchief_Frontend/node_modules/xlsx'));
  const workbook = XLSX.readFile(workbookPath);
  const sheet = workbook.Sheets[SHEET];
  if (!sheet) throw new Error(`Sheet "${SHEET}" was not found`);
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });

  /** @type {Map<string, { oldCode: string, newCode: string }>} */
  const groups = new Map();
  const newCodes = [];
  const oldCodes = [];
  const skipped = [];
  let current = null;

  for (const row of rows) {
    const material = clean(row['MATERIAL CODE']);
    const oldCode = clean(row['Style code']);
    const newCode = clean(row['NEW STYLE']);
    const units = clean(row[UNITS]);
    if (!material) continue;

    if (oldCode || newCode) {
      current = { oldCode, newCode };
      if (newCode && !newCodes.includes(newCode)) newCodes.push(newCode);
      if (oldCode && !oldCodes.includes(oldCode)) oldCodes.push(oldCode);
    } else if (!current || !units) {
      skipped.push(material);
      continue;
    }

    const key = material.toLowerCase();
    const existing = groups.get(key) || [];
    if (current.newCode && !existing.includes(current.newCode)) existing.push(current.newCode);
    if (current.oldCode && !existing.includes(current.oldCode)) existing.push(current.oldCode);
    groups.set(key, existing);
  }

  const sorts = new Map();
  let next = 1;
  for (const code of newCodes) {
    sorts.set(code.toLowerCase(), next);
    next += 1;
  }
  const newCount = newCodes.length;
  for (const code of oldCodes) {
    const key = code.toLowerCase();
    if (sorts.has(key)) continue;
    sorts.set(key, next);
    next += 1;
  }

  return { groups, sorts, skipped, newCount };
};

/**
 * Order style-code ids by the assigned sort number.
 * @param {string[]} codes
 * @param {Map<string, number>} sorts
 * @returns {string[]}
 */
const orderedCodes = (codes, sorts) =>
  [...codes].sort((left, right) => {
    const sortDiff = (sorts.get(left.toLowerCase()) || 1) - (sorts.get(right.toLowerCase()) || 1);
    if (sortDiff !== 0) return sortDiff;
    return left.localeCompare(right);
  });

/**
 * Write sort numbers and item style-code links.
 * @returns {Promise<void>}
 */
const run = async () => {
  const apply = process.argv.includes('--apply');
  const { groups, sorts, skipped, newCount } = readAssignments();
  await mongoose.connect(config.mongoose.url, config.mongoose.options);

  try {
    const styles = await StyleCode.find({}).select('styleCode').lean();
    const styleByCode = new Map(styles.map((row) => [clean(row.styleCode).toLowerCase(), row]));
    const products = await Product.find({}).select('materialCode styleCodes styleCodeSorts').lean();
    const productByMaterial = new Map(
      products.filter((row) => clean(row.materialCode)).map((row) => [clean(row.materialCode).toLowerCase(), row])
    );

    const missingStyles = [...sorts.keys()].filter((code) => !styleByCode.has(code));
    const missingItems = [...groups.keys()].filter((material) => !productByMaterial.has(material));

    console.log(`Materials with a style: ${groups.size}`);
    console.log(`Materials skipped without a style: ${skipped.length}${skipped.length ? ` (${skipped.join(', ')})` : ''}`);
    console.log(`Sheet new styles: ${newCount}`);
    console.log(`Sheet old-only styles: ${sorts.size - newCount}`);
    console.log('Each item uses its own sort numbers: 1 = new, 2 = old.');
    console.log(`Missing style codes: ${missingStyles.length}`);
    console.log(`Missing items: ${missingItems.length}`);
    if (missingStyles.length) console.log(missingStyles.join(', '));
    if (missingItems.length) console.log(missingItems.join(', '));

    const sample = groups.get('mfwch01h0001w');
    if (sample) {
      console.log(
        'MFWCH01H0001W:',
        orderedCodes(sample, sorts)
          .map((code, index) => `${code} (item sort ${index + 1})`)
          .join(', ')
      );
    }

    if (missingStyles.length || missingItems.length) {
      throw new Error('Cannot assign style codes while sheet values are missing from the masters');
    }

    if (!apply) {
      console.log('Dry run. Pass --apply to write.');
      return;
    }

    await StyleCode.collection.updateMany({}, { $unset: { sortNo: '' } });

    const sortById = new Map();
    for (const [code, sortNo] of sorts.entries()) {
      sortById.set(String(styleByCode.get(code)._id), sortNo);
    }

    const productOps = [];
    for (const [material, codes] of groups.entries()) {
      const product = productByMaterial.get(material);
      const ids = new Set((product.styleCodes || []).map((id) => String(id)));
      for (const code of codes) ids.add(String(styleByCode.get(code.toLowerCase())._id));
      const ordered = [...ids].sort((left, right) => (sortById.get(left) || Number.MAX_SAFE_INTEGER) - (sortById.get(right) || Number.MAX_SAFE_INTEGER));
      productOps.push({
        updateOne: {
          filter: { _id: product._id },
          update: {
            $set: {
              styleCodes: ordered.map((id) => new mongoose.Types.ObjectId(id)),
              styleCodeSorts: ordered.map((id, index) => ({
                styleCode: new mongoose.Types.ObjectId(id),
                sortNo: index + 1,
              })),
            },
          },
        },
      });
    }
    if (productOps.length) await Product.bulkWrite(productOps);

    const linked = await Product.countDocuments({ styleCodes: { $exists: true, $ne: [] } });
    console.log('Cleared master-level style sort numbers');
    console.log(`Items updated: ${productOps.length}`);
    console.log(`Items with style codes: ${linked}`);
  } finally {
    await mongoose.disconnect();
  }
};

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
