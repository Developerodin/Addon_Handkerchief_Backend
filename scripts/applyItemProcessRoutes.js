import mongoose from 'mongoose';
import config from '../src/config/config.js';
import Product from '../src/models/product.model.js';
import { defaultProcessRows, itemProcessRoute, loadProcessMasters, sameProcessSequence } from '../src/services/itemProcessRoutes.js';
import { publishItemDefinition } from '../src/services/catalogPublish.service.js';

const apply = process.argv.includes('--apply');

/**
 * Sets every item's processes from its production type.
 */
const applyItemProcessRoutes = async () => {
  await mongoose.connect(config.mongoose.url, config.mongoose.options);
  try {
    const masters = await loadProcessMasters();
    const products = await Product.find().select('materialCode productionType processes');
    const counts = { normal: 0, embroidery: 0, sticker: 0, unchanged: 0, updated: 0 };
    for (const product of products) {
      const route = itemProcessRoute(product.productionType);
      counts[route] += 1;
      const next = defaultProcessRows(masters, route);
      if (!next.length) throw new Error('Process master is empty');
      if (sameProcessSequence(product.processes, next)) {
        counts.unchanged += 1;
        continue;
      }
      counts.updated += 1;
      if (apply) {
        product.processes = next;
        await product.save();
        await publishItemDefinition(product, null);
      }
    }
    console.log(apply ? 'Applied' : 'Dry run', JSON.stringify(counts));
    for (const route of ['normal', 'embroidery', 'sticker']) {
      const names = defaultProcessRows(masters, route).map((row) => {
        const master = masters.find((process) => String(process._id) === row.processId);
        return master?.name || row.processId;
      });
      console.log(`${route}: ${names.join(' > ')}`);
    }
  } finally {
    await mongoose.disconnect();
  }
};

applyItemProcessRoutes().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
