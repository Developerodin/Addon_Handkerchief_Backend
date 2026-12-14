/**
 * Moves mill old/new sort numbers from FabricCatalog onto Alok Industry supplier fabricDetails.
 * Mill values are supplier-specific and should not live on the fabric master.
 *
 *   NODE_ENV=development node --disable-warning=DEP0170 scripts/migrate-mill-sort-to-alok-supplier.js
 *
 * Optional:
 *   SUPPLIER_NAME="Alok Industry" CLEAR_CATALOG_MILL=1 node ...
 */
import mongoose from 'mongoose';
import cfg from '../src/config/config.js';
import FabricCatalog from '../src/models/fabricCatalog.model.js';
import FabricSupplier from '../src/models/fabricSupplier.model.js';

const SUPPLIER_NAME = String(process.env.SUPPLIER_NAME || 'ALOK INDUSTRIES LIMITED').trim();
const CLEAR_CATALOG_MILL = String(process.env.CLEAR_CATALOG_MILL || '1') !== '0';

/**
 * @param {unknown} value
 */
function idOf(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value && '_id' in value) return String(value._id);
  return String(value);
}

async function main() {
  await mongoose.connect(cfg.mongoose.url, cfg.mongoose.options);

  const supplier = await FabricSupplier.findOne({
    name: new RegExp(`^${SUPPLIER_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
  });
  if (!supplier) {
    throw new Error(`Supplier not found: ${SUPPLIER_NAME}`);
  }

  const catalogs = await FabricCatalog.find({
    $or: [
      { millOldFabricSortNo: { $nin: [null, ''] } },
      { millNewFabricSortNo: { $nin: [null, ''] } },
    ],
  }).lean();

  const details = Array.isArray(supplier.fabricDetails) ? [...supplier.fabricDetails.map((row) => row.toObject?.() || { ...row })] : [];
  const byFabricId = new Map(details.map((row) => [idOf(row.fabricCatalogId), row]));

  let linked = 0;
  let updated = 0;
  for (const catalog of catalogs) {
    const fabricId = idOf(catalog._id);
    const millOld = String(catalog.millOldFabricSortNo || '').trim();
    const millNew = String(catalog.millNewFabricSortNo || '').trim();
    const existing = byFabricId.get(fabricId);
    if (!existing) {
      const row = {
        fabricCatalogId: catalog._id,
        fabricName: catalog.name || '',
        fabricSortNo: catalog.fabricSortNo || '',
        millOldFabricSortNo: millOld,
        millNewFabricSortNo: millNew,
        fabricTypeName: catalog.fabricTypeName || '',
        colourName: catalog.colourName || '',
      };
      details.push(row);
      byFabricId.set(fabricId, row);
      linked += 1;
      continue;
    }
    const nextOld = String(existing.millOldFabricSortNo || '').trim() || millOld;
    const nextNew = String(existing.millNewFabricSortNo || '').trim() || millNew;
    if (nextOld !== String(existing.millOldFabricSortNo || '').trim() || nextNew !== String(existing.millNewFabricSortNo || '').trim()) {
      existing.millOldFabricSortNo = nextOld;
      existing.millNewFabricSortNo = nextNew;
      updated += 1;
    }
  }

  supplier.set('fabricDetails', details);
  supplier.markModified('fabricDetails');
  await supplier.save();

  let cleared = 0;
  if (CLEAR_CATALOG_MILL && catalogs.length) {
    const result = await FabricCatalog.updateMany(
      { _id: { $in: catalogs.map((row) => row._id) } },
      { $set: { millOldFabricSortNo: '', millNewFabricSortNo: '' } }
    );
    cleared = result.modifiedCount || 0;
  }

  console.log(
    JSON.stringify(
      {
        supplier: supplier.name,
        catalogsWithMill: catalogs.length,
        fabricDetailsLinked: linked,
        fabricDetailsUpdated: updated,
        fabricDetailsTotal: details.length,
        catalogMillCleared: cleared,
      },
      null,
      2
    )
  );

  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  try {
    await mongoose.disconnect();
  } catch {
    // ignore disconnect errors after failure
  }
  process.exit(1);
});
