/**
 * Create style-code masters from the Single pair and Multi pair sheets.
 * Both the old Style code and NEW STYLE are stored as separate style codes.
 * Dry run by default. Pass --apply to write.
 */
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import config from '../src/config/config.js';
import StyleCode from '../src/models/styleCode.model.js';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const workbookPath = path.resolve(here, '../../Handkerchief Software Working.xlsx');
const SHEETS = ['Single pair', 'Multi pair'];

/**
 * Normalize a spreadsheet cell to trimmed text.
 * @param {*} value
 * @returns {string}
 */
const clean = (value) => String(value ?? '').trim();

/**
 * Collect unique old and new style codes from the workbook.
 * @returns {{ codes: string[], oldCount: number, newCount: number, shared: number }}
 */
const readStyleCodes = () => {
  const XLSX = require(path.resolve(here, '../../Addon_Handkerchief_Frontend/node_modules/xlsx'));
  const workbook = XLSX.readFile(workbookPath);
  const oldCodes = new Set();
  const newCodes = new Set();

  for (const sheetName of SHEETS) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) throw new Error(`Sheet "${sheetName}" was not found`);
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
    for (const row of rows) {
      const oldCode = clean(row['Style code']);
      const newCode = clean(row['NEW STYLE']);
      if (oldCode) oldCodes.add(oldCode);
      if (newCode) newCodes.add(newCode);
    }
  }

  const codes = [...new Set([...oldCodes, ...newCodes])].sort((a, b) => a.localeCompare(b));
  const shared = [...oldCodes].filter((code) => newCodes.has(code)).length;
  return { codes, oldCount: oldCodes.size, newCount: newCodes.size, shared };
};

/**
 * Insert missing style codes. Existing style codes are left unchanged.
 * @returns {Promise<void>}
 */
const run = async () => {
  const apply = process.argv.includes('--apply');
  const { codes, oldCount, newCount, shared } = readStyleCodes();
  await mongoose.connect(config.mongoose.url, config.mongoose.options);

  try {
    const existing = await StyleCode.find({ styleCode: { $in: codes } }).select('styleCode').lean();
    const existingCodes = new Set(existing.map((row) => clean(row.styleCode)));
    const missing = codes.filter((code) => !existingCodes.has(code));

    console.log(`Old style codes: ${oldCount}`);
    console.log(`New style codes: ${newCount}`);
    console.log(`Old and new identical: ${shared}`);
    console.log(`Unique style codes: ${codes.length}`);
    console.log(`Already present: ${existingCodes.size}`);
    console.log(`To create: ${missing.length}`);

    if (!apply) {
      console.log('Dry run. Pass --apply to create.');
      return;
    }

    if (missing.length) {
      await StyleCode.insertMany(
        missing.map((styleCode) => ({
          styleCode,
          eanCode: '',
          mrp: null,
          status: 'active',
        })),
        { ordered: false }
      );
    }

    const total = await StyleCode.countDocuments({ styleCode: { $in: codes } });
    console.log(`Created: ${missing.length}`);
    console.log(`Style codes present from sheet: ${total}`);
  } finally {
    await mongoose.disconnect();
  }
};

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
