import express from 'express';
import auth from '../../../middlewares/auth.js';
import validate from '../../../middlewares/validate.js';
import { requireAnyCrudPath, requireCrud } from '../../../middlewares/requireCrud.js';
import * as validation from '../../../validations/whm.validation.js';
import * as controller from '../../../controllers/whm.controller.js';

const router = express.Router();

const STOCK = 'WHM / Stock';
const INWARD = 'WHM / Inward';
const ORDERS = 'WHM / Orders';
const REQUISITIONS = 'WHM / Requisitions';
const PICK = 'WHM / Pick and pack';
const BOXES = 'WHM / Boxes';
const DISPATCH = 'WHM / Dispatch';
const BILLING = 'WHM / Billing';
const RETURNS = 'WHM / Returns';

const guard = (key, action) => [auth(), requireCrud(key, action)];
const anyRead = (...keys) => [auth(), requireAnyCrudPath(keys.map((path) => ({ path, action: 'read' })))];

router
  .route('/warehouse-clients')
  .post(...guard(ORDERS, 'create'), validate(validation.createClient), controller.createClient)
  .get(...guard(ORDERS, 'read'), validate(validation.listQuery), controller.listClients);

router
  .route('/warehouse-clients/:clientId')
  .get(...guard(ORDERS, 'read'), validate(validation.byId('clientId')), controller.getClient)
  .patch(...guard(ORDERS, 'update'), validate(validation.updateClient), controller.updateClient);

router.get('/warehouse-orders/counts', ...guard(ORDERS, 'read'), controller.orderCounts);

router
  .route('/warehouse-orders')
  .post(...guard(ORDERS, 'create'), validate(validation.createOrder), controller.createOrder)
  .get(...guard(ORDERS, 'read'), validate(validation.listOrders), controller.listOrders);

router
  .route('/warehouse-orders/:orderId')
  .get(...guard(ORDERS, 'read'), validate(validation.byId('orderId')), controller.getOrder)
  .patch(...guard(ORDERS, 'update'), validate(validation.updateOrder), controller.updateOrder)
  .delete(...guard(ORDERS, 'delete'), validate(validation.byId('orderId')), controller.deleteOrder);

router.patch(
  '/warehouse-orders/:orderId/flow-status',
  ...guard(ORDERS, 'update'),
  validate(validation.flowStatus),
  controller.patchFlow
);
router.get(
  '/warehouse-orders/:orderId/flow-history',
  ...guard(ORDERS, 'read'),
  validate(validation.byId('orderId')),
  controller.flowHistory
);
router.patch(
  '/warehouse-orders/:orderId/dispatch-details',
  ...guard(DISPATCH, 'update'),
  validate(validation.dispatchDetails),
  controller.patchDispatchDetails
);
router.post(
  '/warehouse-orders/:orderId/dispatch',
  ...guard(DISPATCH, 'update'),
  validate(validation.dispatchOrder),
  controller.dispatchOrder
);
router.get('/warehouse-orders/:orderId/packing-list', ...anyRead(DISPATCH, BILLING), validate(validation.byId('orderId')), controller.packingList);
router.get('/warehouse-orders/:orderId/shipping-label', ...anyRead(DISPATCH, BOXES), validate(validation.byId('orderId')), controller.shippingLabel);

router
  .route('/inward-receives')
  .post(...guard(INWARD, 'create'), validate(validation.createInward), controller.createInward)
  .get(...guard(INWARD, 'read'), validate(validation.listInward), controller.listInward);

router
  .route('/inward-receives/:inwardId')
  .patch(...guard(INWARD, 'update'), validate(validation.updateInward), controller.updateInward);

router.get(
  '/inward-receives/:inwardId/note',
  ...guard(INWARD, 'read'),
  validate(validation.byId('inwardId')),
  controller.inwardNote
);

router
  .route('/warehouse-inventory')
  .get(...guard(STOCK, 'read'), validate(validation.listStock), controller.listStock)
  .post(...guard(STOCK, 'create'), validate(validation.setStock), controller.setStock)
  .patch(...guard(STOCK, 'update'), validate(validation.setStock), controller.setStock);

router.get('/warehouse-inventory/by-style-code', ...guard(STOCK, 'read'), validate(validation.byStyle), controller.stockByStyle);
router.get('/warehouse-inventory/:stockId/logs', ...guard(STOCK, 'read'), validate(validation.byId('stockId')), controller.stockLogs);

router.get('/pick-list/order/:orderId', ...guard(PICK, 'read'), validate(validation.byId('orderId')), controller.pickRows);
router
  .route('/pick-list-batches')
  .get(...guard(PICK, 'read'), validate(validation.listBatches), controller.listBatches)
  .post(...guard(PICK, 'create'), validate(validation.createBatch), controller.createBatch);
router.get('/pick-list-batches/:batchId', ...guard(PICK, 'read'), validate(validation.byId('batchId')), controller.getBatch);
router.patch('/pick-list-batches/:batchId/picks', ...guard(PICK, 'update'), validate(validation.savePicks), controller.savePicks);
router.post(
  '/pick-list-batches/:batchId/send-to-scanning',
  ...guard(PICK, 'update'),
  validate(validation.byId('batchId')),
  controller.sendToScanning
);
router.get('/pick-list-batches/:batchId/barcodes', ...guard(PICK, 'read'), validate(validation.byId('batchId')), controller.barcodes);

router
  .route('/scanning/sessions')
  .post(...guard(BOXES, 'create'), validate(validation.createSession), controller.createSession);
router.get('/scanning/sessions/:sessionId', ...guard(BOXES, 'read'), validate(validation.byId('sessionId')), controller.getSession);
router.post('/scanning/sessions/:sessionId/scan', ...guard(BOXES, 'update'), validate(validation.scan), controller.scan);
router.post(
  '/scanning/sessions/:sessionId/complete',
  ...guard(BOXES, 'update'),
  validate(validation.byId('sessionId')),
  controller.completeSession
);

router.get('/invoices', ...guard(BILLING, 'read'), validate(validation.listQuery), controller.listInvoices);
router.post(
  '/invoices/from-order/:orderId',
  ...guard(BILLING, 'create'),
  validate(validation.createInvoice),
  controller.createInvoice
);
router.get('/invoices/:invoiceId', ...guard(BILLING, 'read'), validate(validation.byId('invoiceId')), controller.getInvoice);

router
  .route('/returns')
  .get(...guard(RETURNS, 'read'), validate(validation.listQuery), controller.listReturns)
  .post(...guard(RETURNS, 'create'), validate(validation.createReturn), controller.createReturn);
router.post('/returns/:returnId/verify', ...guard(RETURNS, 'update'), validate(validation.byId('returnId')), controller.verifyReturn);

router.get('/requisitions', ...guard(REQUISITIONS, 'read'), controller.listRequisitions);
router.post(
  '/requisitions/order',
  ...guard(REQUISITIONS, 'create'),
  validate(validation.createPackagingOrder),
  controller.createPackagingOrder
);
router.patch('/requisitions/balance', ...guard(REQUISITIONS, 'update'), validate(validation.setBalance), controller.setBalance);
router.patch(
  '/requisitions/:rawMaterialId',
  ...guard(REQUISITIONS, 'update'),
  validate(validation.updateRequisition),
  controller.updateRequisition
);

export default router;
