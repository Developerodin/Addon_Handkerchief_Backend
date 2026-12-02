import express from 'express';
import passport from 'passport';
import mongoSanitize from 'express-mongo-sanitize';
import compression from 'compression';
import cors from 'cors';
import xss from 'xss-clean';
import { jwtStrategy } from '../../src/config/passport.js';
import categoryRoute from '../../src/routes/v1/category.route.js';
import productAttributeRoute from '../../src/routes/v1/productAttribute.route.js';
import rawMaterialRoute from '../../src/routes/v1/rawMaterial.route.js';
import processRoute from '../../src/routes/v1/process.route.js';
import productRoute from '../../src/routes/v1/product.route.js';
import styleCodeRoute from '../../src/routes/v1/styleCode.route.js';
import styleCodePairsRoute from '../../src/routes/v1/styleCodePairs.route.js';
import fabricTypeRoute from '../../src/routes/v1/fabricType.route.js';
import fabricColorRoute from '../../src/routes/v1/fabricColor.route.js';
import fabricQualityRoute from '../../src/routes/v1/fabricQuality.route.js';
import fabricYarnCountRoute from '../../src/routes/v1/fabricYarnCount.route.js';
import fabricYarnRoute from '../../src/routes/v1/fabricYarn.route.js';
import fabricCountRoute from '../../src/routes/v1/fabricCount.route.js';
import fabricMeasurementRoute from '../../src/routes/v1/fabricMeasurement.route.js';
import fabricCatalogRoute from '../../src/routes/v1/fabricCatalog.route.js';
import threadCatalogRoute from '../../src/routes/v1/threadCatalog.route.js';
import threadSupplierRoute from '../../src/routes/v1/threadSupplier.route.js';
import phase3CatalogRoute from '../../src/routes/v1/phase3Catalog.route.js';
import { errorConverter, errorHandler } from '../../src/middlewares/error.js';

/**
 * Minimal Express app for catalog integration tests (no swagger/docs).
 */
const app = express();

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(xss());
app.use(mongoSanitize());
app.use(compression());
app.use(cors());
app.use(passport.initialize());
passport.use('jwt', jwtStrategy);

app.use('/v1/categories', categoryRoute);
app.use('/v1/product-attributes', productAttributeRoute);
app.use('/v1/raw-materials', rawMaterialRoute);
app.use('/v1/processes', processRoute);
app.use('/v1/products', productRoute);
app.use('/v1/style-codes', styleCodeRoute);
app.use('/v1/style-code-pairs', styleCodePairsRoute);
app.use('/v1/fabric-types', fabricTypeRoute);
app.use('/v1/fabric-colors', fabricColorRoute);
app.use('/v1/fabric-qualities', fabricQualityRoute);
app.use('/v1/fabric-yarn-counts', fabricYarnCountRoute);
app.use('/v1/fabric-yarns', fabricYarnRoute);
app.use('/v1/fabric-counts', fabricCountRoute);
app.use('/v1/fabric-measurements', fabricMeasurementRoute);
app.use('/v1/fabric-catalogs', fabricCatalogRoute);
app.use('/v1/thread-catalogs', threadCatalogRoute);
app.use('/v1/thread-suppliers', threadSupplierRoute);
app.use('/v1', phase3CatalogRoute);

app.use(errorConverter);
app.use(errorHandler);

export default app;
