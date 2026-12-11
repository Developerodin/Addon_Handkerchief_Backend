/**
 * Release order for Demo Embroidery Logo Hanky (HK-D-EMB-01) and issue dummy fabric rolls.
 *
 *   NODE_ENV=development node --disable-warning=DEP0170 scripts/seed-demo-embroidery-order.js
 */
import mongoose from 'mongoose';
import cfg from '../src/config/config.js';
import Product from '../src/models/product.model.js';
import StorageRack from '../src/models/storageRack.model.js';
import { FabricLot, FabricRoll, GoodsReceipt, PurchaseOrder } from '../src/models/store.model.js';
import { createDraft, releaseDraft } from '../src/services/production/orderRaise.service.js';
import { issueFabricRoll, bypassFabricIssueForOrder } from '../src/services/factory/fabricIssue.service.js';
import { passRollQc } from '../src/services/production/rollQc.service.js';
import { placeRoll } from '../src/services/factory/rackSlots.service.js';
import { upcomingCuts } from '../src/services/production/verticalCut.service.js';
import { nextCode } from '../src/services/factory/ids.js';

const FACTORY_CODE = process.env.DEMO_FACTORY_CODE || 'HK-D-EMB-01';
const ROLL_COUNT = Number(process.env.DEMO_ROLL_COUNT) || 4;
const RACK_CODE = process.env.DEMO_RACK_CODE || 'DEMO-EMB-RACK';
const ORDER_QTY = Number(process.env.DEMO_ORDER_QTY) || 180;
const BUYER = process.env.DEMO_BUYER || 'Embroidery flow test';
const ORDER_NOTE = process.env.DEMO_ORDER_NOTE || 'Demo embroidery — manual test';

function fabricFromProduct(product) {
  const row = (product?.bom || []).find((line) => line.fabricCatalogId || line.fabricName);
  if (!row) return null;
  return {
    bomLineId: String(row.bomLineId || row._id || 'bom-1'),
    fabricCatalogId: String(row.fabricCatalogId?._id || row.fabricCatalogId || ''),
    fabricName: row.fabricName || 'Demo fabric',
    metresPerPiece: Number(row.quantity) || 0.13,
  };
}

async function ensureRack() {
  let rack = await StorageRack.findOne({ code: RACK_CODE });
  if (!rack) {
    rack = await StorageRack.create({
      code: RACK_CODE,
      barcode: RACK_CODE,
      name: 'Demo embroidery order rack',
      stockType: 'fabric',
      status: 'active',
    });
  }
  return rack.code;
}

async function createDemoRolls(fabric, count) {
  const po = await PurchaseOrder.create({
    number: nextCode('PO'),
    supplierName: 'Demo embroidery supplier',
    status: 'Received',
    lines: [{ lineId: 'L1', fabricId: fabric.fabricCatalogId, fabricName: fabric.fabricName, quantity: 500 }],
  });
  const lot = await FabricLot.create({
    poId: po.id,
    status: 'approved',
    qcStatus: 'passed',
    cutoffs: fabric.fabricCatalogId ? [{ fabricId: fabric.fabricCatalogId, approved: true }] : [],
  });
  const grn = await GoodsReceipt.create({
    number: nextCode('GRN'),
    lotId: lot.id,
    poId: po.id,
    netWeight: 40,
    grossWeight: 42,
  });
  const barcodes = [];
  for (let index = 0; index < count; index += 1) {
    const barcode = nextCode('RL');
    await FabricRoll.create({
      barcode,
      lotId: lot.id,
      grnId: grn.id,
      poId: po.id,
      fabricId: fabric.fabricCatalogId,
      fabricName: fabric.fabricName,
      rollCode: barcode,
      grossWeight: 10,
      netWeight: 9,
      qtyMeters: 50,
      currentGrossWeight: 10,
      currentNetWeight: 9,
      currentQtyMeters: 50,
      scaleWeight: 10,
      qcStatus: 'passed',
      status: 'stored',
    });
    barcodes.push(barcode);
  }
  return barcodes;
}

async function main() {
  if (cfg.env !== 'development') throw new Error('NODE_ENV=development only');
  await mongoose.connect(cfg.mongoose.url, cfg.mongoose.options);
  try {
    const product = await Product.findOne({ factoryCode: FACTORY_CODE });
    if (!product) {
      throw new Error(`Item ${FACTORY_CODE} not found. Run: FORCE_CATALOG_DEMO=true npm run seed:production-catalog-demo`);
    }
    const fabric = fabricFromProduct(product);
    if (!fabric?.fabricCatalogId) throw new Error('Item has no fabric BOM line');

    const order = await createDraft(
      {
        buyer: BUYER,
        priority: 'High',
        orderNote: ORDER_NOTE,
        lines: [
          {
            itemId: String(product.id),
            quantity: ORDER_QTY,
            priority: 'High',
            piecesPerCut: product.piecesPerCut || 3,
            remarks: 'embroidery demo',
          },
        ],
      },
      null
    );
    const released = await releaseDraft(order.id, { confirm: true }, null);
    const line = released.lines[0];
    const lineId = String(line.id || line._id);
    const bomLine = line.snapshot?.fabricBom?.[0] || fabric;

    const rackCode = await ensureRack();
    const barcodes = await createDemoRolls(fabric, ROLL_COUNT);
    for (const barcode of barcodes) {
      await placeRoll({ rollBarcode: barcode, rackCode, eventId: `emb-seed-rack-${barcode}` }, null);
    }

    for (const barcode of barcodes) {
      await issueFabricRoll(
        {
          orderId: String(released.id),
          lineId,
          bomLineId: String(bomLine.bomLineId || fabric.bomLineId),
          rollBarcode: barcode,
          eventId: `emb-seed-issue-${barcode}`,
        },
        null
      );
      await passRollQc({ orderId: String(released.id), rollBarcode: barcode }, {}, null);
    }
    await bypassFabricIssueForOrder(String(released.id), null);

    const upcoming = await upcomingCuts();
    const forOrder = (upcoming.results || []).filter((row) => String(row.orderId) === String(released.id));

    console.log(`\n=== ${product.name} order ready ===`);
    console.log(`Order: ${released.orderNumber} (${released.id})`);
    console.log(`Article: ${product.name} · type ${line.productionType} · qty ${line.quantity}`);
    console.log(`Floors on order (${(released.floors || []).length}):`);
    (released.floors || []).forEach((row, index) => {
      console.log(`  ${index + 1}. ${row.name} [${row.floor}]`);
    });
    console.log(`Fabric: ${fabric.fabricName}`);
    console.log(`Issued rolls: ${barcodes.join(', ')}`);
    console.log(`Vertical cutting upcoming: ${forOrder.length} roll(s)`);
    console.log('\nNext: http://localhost:3000/production/floor/vertical-cutting/');
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});