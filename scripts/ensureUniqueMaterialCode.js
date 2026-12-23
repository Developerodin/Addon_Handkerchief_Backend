import mongoose from 'mongoose';
import config from '../src/config/config.js';
import Product from '../src/models/product.model.js';

/**
 * Replaces the non-unique materialCode index with a unique partial index.
 */
const ensureUniqueMaterialCode = async () => {
  await mongoose.connect(config.mongoose.url, config.mongoose.options);
  try {
    const duplicates = await Product.aggregate([
      { $match: { materialCode: { $type: 'string', $gt: '' } } },
      {
        $group: {
          _id: { $toLower: { $trim: { input: '$materialCode' } } },
          count: { $sum: 1 },
          codes: { $push: '$materialCode' },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ]);
    if (duplicates.length) {
      console.error('Duplicate material codes exist. Resolve them before creating the unique index.');
      console.error(JSON.stringify(duplicates, null, 2));
      process.exitCode = 1;
      return;
    }

    const indexes = await Product.collection.indexes();
    if (indexes.some((index) => index.name === 'materialCode_1')) {
      await Product.collection.dropIndex('materialCode_1');
      console.log('Dropped non-unique materialCode_1 index');
    }
    await Product.collection.createIndex(
      { materialCode: 1 },
      {
        unique: true,
        name: 'materialCode_unique',
        collation: { locale: 'en', strength: 2 },
        partialFilterExpression: { materialCode: { $gt: '' } },
      }
    );
    const after = await Product.collection.indexes();
    console.log(JSON.stringify(after.filter((index) => index.key?.materialCode).map((index) => index.name)));
  } finally {
    await mongoose.disconnect();
  }
};

ensureUniqueMaterialCode().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
