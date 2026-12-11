import express from 'express';
import multer from 'multer';
import auth from '../../middlewares/auth.js';
import validate from '../../middlewares/validate.js';
import { requireAnyCrudPath, requireCrud } from '../../middlewares/requireCrud.js';
import * as factory from '../../controllers/factory.controller.js';
import * as liveInventoryValidation from '../../validations/liveInventory.validation.js';
import getFabricAnalytics from '../../validations/fabricAnalytics.validation.js';

const router = express.Router();

/**
 * Guards one factory screen key.
 * @param {string} key
 * @param {'create'|'read'|'update'|'delete'} action
 */
const guard = (key, action) => [auth(), requireCrud(key, action)];

const SYNC = 'Sync';
const PO = 'Store / Purchase orders';
const RECEIPT = 'Store / Receipt';
const RACKS = 'Store / Racks and issue';
const ORDERS = 'Production / Orders';
const FLOOR = 'Production / Floor';
const ROLL_QC = 'Production / Roll validity';
const FLOOR_SCREENS = [
  FLOOR,
  'Production / Vertical cutting',
  'Production / Cut',
  'Production / Selvage cutting',
  'Production / Selvage',
  'Production / Half moon cutting',
  'Production / Half moon',
  'Production / Vertical hemming',
  'Production / Vertical hem',
  'Production / Single piece cutting',
  'Production / Bundle',
  'Production / Horizontal hemming',
  'Production / Horizontal hem',
  'Production / Inline checking',
  'Production / Thread cutting',
  'Production / Thread cut',
  'Production / Ironing',
  'Production / Iron',
  'Production / Move to ground',
  'Production / Route split',
  'Production / Embroidery',
  'Production / Sticker',
  'Production / Thread cutting after embroidery',
  'Production / Ironing after route',
];
const FABRIC_QC = 'Quality / Fabric QC';
const FLOOR_QC = 'Quality / Floor checks';
const FINAL_QC = 'Quality / Final QC';
const FINAL_CHECKING = 'Quality / Final checking';
const GRADES = 'Quality / Grades';
const PACKING = 'Packing & Dispatch / Packing';
const BOXES = 'Packing & Dispatch / Boxes';
const CLIENT_ORDERS = 'Warehouse / Orders';
const DISPATCH = 'Packing & Dispatch / Dispatch';
const INVOICES = 'Accounts / Invoices';
const REPORTS = 'Reports';
const F_PO = 'Fabric / Purchase orders';
const F_DRAFTS = 'Fabric / Drafts';
const F_REQUISITIONS = 'Fabric / Requisitions';
const F_RECEIPTS = 'Fabric / Receipts';
const F_GRN = 'Fabric / GRN history';
const F_VENDOR = 'Fabric / Vendor return';
const F_CHALLAN = 'Fabric / Return challan';
const F_ISSUE = 'Fabric / Issue';
const F_RETURN = 'Fabric / Return';
const F_STORAGE = 'Fabric / Storage';
const F_LIVE = 'Fabric / Live inventory';
const F_STOCK = 'Fabric / Stock report';
const F_PO_ANALYTICS = 'Fabric / PO analytics';
const F_FABRIC_ANALYTICS = 'Fabric / Fabric analytics';
const F_CONSUMPTION = 'Fabric / Consumption report';
const F_SUPPLIERS = 'Fabric / Suppliers report';

/**
 * Allow the older Store key or any Fabric Management screen that uses the route.
 * @param {'create'|'read'|'update'|'delete'} action
 * @param {string[]} keys
 */
const screens = (action, keys) => [auth(), requireAnyCrudPath(keys.map((path) => ({ path, action })))];

router.get('/sync/status', ...guard(SYNC, 'read'), factory.status);
router.post('/sync/pull', ...guard(SYNC, 'read'), factory.pull);
router.post('/sync/events', ...guard(SYNC, 'create'), factory.enqueue);
router.post('/sync/apply', ...guard(SYNC, 'update'), factory.apply);

const poRead = [PO, F_PO, F_DRAFTS, F_PO_ANALYTICS, F_REQUISITIONS];
const poWrite = [PO, F_PO, F_DRAFTS];
const requisitionWrite = [PO, F_PO, F_DRAFTS, F_REQUISITIONS];
const receiptRead = [RECEIPT, F_RECEIPTS, F_GRN, F_VENDOR, F_CHALLAN, F_FABRIC_ANALYTICS];
const rackRead = [RACKS, F_STORAGE, F_ISSUE, F_RETURN, F_LIVE, F_STOCK];

router.get('/store/requisitions', ...screens('read', poRead), factory.listRequisitions);
router.patch(
  '/store/requisitions/:requisitionId/supplier',
  ...screens('update', requisitionWrite),
  factory.requisitionSupplier
);
router.post(
  '/store/requisitions/:requisitionId/draft-po',
  ...screens('update', requisitionWrite),
  factory.requisitionDraftPo
);
router.patch(
  '/store/requisitions/:requisitionId/dismiss',
  ...screens('update', requisitionWrite),
  factory.requisitionDismiss
);

router.get('/store/purchase-orders', ...screens('read', poRead), factory.listPurchaseOrders);
router.post('/store/purchase-orders', ...screens('create', poWrite), factory.createPo);
router.get('/store/purchase-orders/:poId', ...screens('read', poRead), factory.getPurchaseOrder);
router.post('/store/purchase-orders/:poId/submit', ...screens('update', poWrite), factory.submitPo);
router.patch('/store/purchase-orders/:poId/commercials', ...screens('update', poWrite), factory.commercials);
router.get(
  '/store/lots',
  auth(),
  requireAnyCrudPath([
    ...poRead.map((path) => ({ path, action: 'read' })),
    { path: F_RECEIPTS, action: 'read' },
    { path: F_FABRIC_ANALYTICS, action: 'read' },
    { path: FABRIC_QC, action: 'read' },
  ]),
  factory.listLots
);
router.post('/store/lots', ...screens('create', poWrite), factory.createLot);
router.post('/store/lots/:lotId/cutoffs', ...screens('update', poWrite), factory.decideCutoffs);
router.get('/store/receipts', ...screens('read', receiptRead), factory.listReceipts);
router.get('/store/receipt-summary', ...screens('read', receiptRead), factory.receiptSummary);
router.get('/store/receipts/:id', ...screens('read', receiptRead), factory.getReceipt);
router.patch('/store/receipts/:id', ...screens('update', [RECEIPT, F_GRN]), factory.updateReceipt);
router.get(
  '/store/rolls',
  auth(),
  requireAnyCrudPath([
    ...rackRead.map((path) => ({ path, action: 'read' })),
    ...receiptRead.map((path) => ({ path, action: 'read' })),
    { path: FLOOR_QC, action: 'read' },
  ]),
  factory.listRolls
);
router.get('/store/rolls/track/:code', ...screens('read', rackRead), factory.trackRoll);
router.patch('/store/rolls/:rollId', ...screens('update', [RECEIPT, F_RECEIPTS]), factory.updateProcessRoll);
router.get('/store/return-queue', ...screens('read', [RECEIPT, F_VENDOR, F_CHALLAN]), factory.listReturnQueue);
router.get('/store/vendor-returns', ...screens('read', [RECEIPT, F_VENDOR, F_CHALLAN, F_FABRIC_ANALYTICS]), factory.listVendorReturns);
const packingPdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

router.post(
  '/store/packing-lists/parse',
  auth(),
  requireAnyCrudPath([
    ...poWrite.map((screen) => ({ path: screen, action: 'update' })),
    { path: RECEIPT, action: 'create' },
    { path: F_RECEIPTS, action: 'create' },
  ]),
  packingPdfUpload.single('file'),
  factory.parsePackingListPdf
);
router.get('/store/packing-lists', ...screens('read', [...poRead, RECEIPT, F_RECEIPTS]), factory.listPackingLists);
router.post(
  '/store/packing-lists',
  auth(),
  requireAnyCrudPath([
    ...poWrite.map((path) => ({ path, action: 'update' })),
    { path: RECEIPT, action: 'create' },
    { path: F_RECEIPTS, action: 'create' },
  ]),
  factory.packingList
);
router.patch('/store/packing-lists/:listId', ...screens('update', poWrite), factory.updatePackingList);
router.patch('/store/purchase-orders/:poId/received-lots', ...screens('create', [RECEIPT, F_RECEIPTS]), factory.saveReceivedLots);
router.post('/store/purchase-orders/:poId/process-rolls', ...screens('create', [RECEIPT, F_RECEIPTS]), factory.ensureProcessRolls);
router.patch('/store/purchase-orders/:poId', ...screens('update', poWrite), factory.updatePurchaseOrder);
router.delete('/store/purchase-orders/:poId', ...screens('delete', poWrite), factory.deletePurchaseOrder);
router.post('/store/receipts', ...screens('create', [RECEIPT, F_RECEIPTS]), factory.receive);
router.post('/store/vendor-returns', ...screens('create', [RECEIPT, F_VENDOR]), factory.vendorReturn);
router.post('/store/racks', ...screens('create', [RACKS, F_STORAGE]), factory.rackRoll);
router.post('/store/racks/unallocate', ...screens('create', [RACKS, F_STORAGE]), factory.unallocateRoll);
router.post('/store/rack-slots', ...screens('create', [RACKS, F_STORAGE]), factory.addStorageRacks);
router.delete('/store/racks/:rackCode', ...screens('delete', [RACKS, F_STORAGE]), factory.deleteStorageRack);
router.get('/store/racks/:rackCode/occupancy', ...screens('read', rackRead), factory.occupancy);
router.get('/store/rack-board', ...screens('read', rackRead), factory.rackBoard);
router.get('/store/storage-report', ...screens('read', rackRead), factory.storageReport);
router.get('/store/racks/:rackCode', ...screens('read', rackRead), factory.rollsOnRack);
router.get('/store/issues', ...screens('read', rackRead), factory.listFabricIssues);
router.get('/store/reports/consumption/detail', ...screens('read', [F_CONSUMPTION]), factory.consumptionDetail);
router.get('/store/reports/consumption', ...screens('read', [F_CONSUMPTION]), factory.consumptionReport);
router.get(
  '/store/reports/live-inventory/unallocated',
  ...screens('read', [F_LIVE]),
  validate(liveInventoryValidation.getUnallocatedRolls),
  factory.liveInventoryUnallocated
);
router.get(
  '/store/reports/live-inventory',
  ...screens('read', [F_LIVE]),
  validate(liveInventoryValidation.getLiveInventory),
  factory.liveInventoryReport
);
router.get(
  '/store/reports/fabric',
  ...screens('read', [F_FABRIC_ANALYTICS]),
  validate(getFabricAnalytics),
  factory.fabricAnalyticsReport
);
router.get('/store/reports/suppliers/detail', ...screens('read', [F_SUPPLIERS]), factory.supplierDetail);
router.get('/store/reports/suppliers', ...screens('read', [F_SUPPLIERS]), factory.suppliersReport);
router.get('/store/reports/po', ...screens('read', [F_PO_ANALYTICS]), factory.poAnalyticsReport);
router.get('/store/reports/po/:poId', ...screens('read', [F_PO_ANALYTICS]), factory.poDossier);
router.get('/store/returns', ...screens('read', rackRead), factory.listFabricReturns);
router.post('/store/issues', ...screens('create', [RACKS, F_ISSUE]), factory.issue);
router.post(
  '/store/returns',
  auth(),
  requireAnyCrudPath([
    { path: RACKS, action: 'create' },
    { path: F_RETURN, action: 'create' },
    { path: RECEIPT, action: 'create' },
  ]),
  factory.returnRoll
);

const logRead = [
  { path: ORDERS, action: 'read' },
  ...FLOOR_SCREENS.map((path) => ({ path, action: 'read' })),
  { path: RACKS, action: 'read' },
  { path: RECEIPT, action: 'read' },
  { path: FLOOR_QC, action: 'read' },
  { path: PACKING, action: 'read' },
  { path: BOXES, action: 'read' },
  { path: DISPATCH, action: 'read' },
];

router.get('/production/logs', auth(), requireAnyCrudPath(logRead), factory.listOrderLogs);
router.get(
  '/production/orders',
  auth(),
  requireAnyCrudPath([
    { path: ORDERS, action: 'read' },
    ...FLOOR_SCREENS.map((path) => ({ path, action: 'read' })),
    { path: RACKS, action: 'read' },
    { path: F_ISSUE, action: 'read' },
    { path: PACKING, action: 'read' },
    { path: BOXES, action: 'read' },
    { path: FLOOR_QC, action: 'read' },
    { path: INVOICES, action: 'read' },
  ]),
  factory.listProductionOrders
);
router.get('/production/orders/articles', ...guard(ORDERS, 'read'), factory.listArticleLines);
router.get(
  '/production/orders/fabric-estimation',
  ...screens('read', [ORDERS, RACKS, F_ISSUE]),
  factory.fabricEstimation
);
router.get('/production/orders/upcoming', ...guard(ORDERS, 'read'), factory.upcomingFloors);
router.get(
  '/production/orders/:orderId/logs',
  auth(),
  requireAnyCrudPath(logRead),
  factory.listOrderLogsForOrder
);
router.get(
  '/production/orders/:orderId',
  auth(),
  requireAnyCrudPath([
    { path: ORDERS, action: 'read' },
    { path: FLOOR_QC, action: 'read' },
  ]),
  factory.getProductionOrder
);
router.post('/production/orders', ...guard(ORDERS, 'create'), factory.releaseOrder);
router.patch('/production/orders/:orderId', ...guard(ORDERS, 'update'), factory.updateOrder);
router.post('/production/orders/:orderId/release', ...guard(ORDERS, 'update'), factory.releaseDraft);
router.post('/production/orders/:orderId/assume-issued', ...guard(ORDERS, 'update'), factory.assumeIssued);
router.post('/production/orders/:orderId/hold', ...guard(ORDERS, 'update'), factory.holdOrder);
router.delete('/production/orders/:orderId', ...guard(ORDERS, 'delete'), factory.deleteDraft);
router.post('/production/orders/:orderId/amend', ...guard(ORDERS, 'update'), factory.amendOrder);
router.patch(
  '/production/orders/:orderId/lines/:lineId/fabric-issue-status',
  auth(),
  requireAnyCrudPath([
    { path: RACKS, action: 'update' },
    { path: F_ISSUE, action: 'update' },
    { path: RACKS, action: 'create' },
    { path: F_ISSUE, action: 'create' },
  ]),
  factory.completeFabricIssue
);
router.post(
  '/production/orders/:orderId/fabric-issue-bypass',
  auth(),
  requireAnyCrudPath([
    { path: RACKS, action: 'update' },
    { path: F_ISSUE, action: 'update' },
    { path: RACKS, action: 'create' },
    { path: F_ISSUE, action: 'create' },
  ]),
  factory.bypassFabricIssue
);
router.post('/production/orders/:orderId/transfer', ...screens('create', FLOOR_SCREENS), factory.transferBundle);
router.post('/production/completions', ...screens('create', FLOOR_SCREENS), factory.completeStage);
router.post('/production/bundles/receive', ...screens('create', FLOOR_SCREENS), factory.receiveBundle);
router.get('/production/roll-qc/upcoming', ...screens('read', [ROLL_QC, FLOOR]), factory.upcomingRollQc);
router.post('/production/roll-qc/place', ...screens('create', [ROLL_QC, FLOOR]), factory.placeIssuedRoll);
router.post('/production/roll-qc/pass', ...screens('create', [ROLL_QC, FLOOR]), factory.passRollQc);
router.post('/production/roll-qc/reject', ...screens('create', [ROLL_QC, FLOOR]), factory.rejectRollQc);
router.get('/production/cuts/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingCuts);
router.post('/production/cuts', ...screens('create', FLOOR_SCREENS), factory.cutRoll);
router.post('/production/cuts/place', ...screens('create', FLOOR_SCREENS), factory.placeCutPieces);
router.get('/production/selvage/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingSelvage);
router.post('/production/selvage/start', ...screens('create', FLOOR_SCREENS), factory.startSelvage);
router.post('/production/selvage/place', ...screens('create', FLOOR_SCREENS), factory.placeSelvage);
router.get('/production/half-moon/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingHalfMoon);
router.post('/production/half-moon/start', ...screens('create', FLOOR_SCREENS), factory.startHalfMoon);
router.post('/production/half-moon/place', ...screens('create', FLOOR_SCREENS), factory.placeHalfMoon);
router.get('/production/vertical-hem/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingVerticalHem);
router.post('/production/vertical-hem/start', ...screens('create', FLOOR_SCREENS), factory.startVerticalHem);
router.post('/production/vertical-hem/place', ...screens('create', FLOOR_SCREENS), factory.placeVerticalHem);
router.get('/production/single-piece/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingSinglePiece);
router.post('/production/single-piece/start', ...screens('create', FLOOR_SCREENS), factory.startSinglePiece);
router.post('/production/single-piece/cut', ...screens('create', FLOOR_SCREENS), factory.cutSinglePiece);
router.post('/production/single-piece/close', ...screens('create', FLOOR_SCREENS), factory.closeSinglePiece);
router.post('/production/single-piece/open/reclassify-m4', ...screens('create', FLOOR_SCREENS), factory.reclassifySinglePieceOpenAsM4);
router.post('/production/single-piece/place', ...screens('create', FLOOR_SCREENS), factory.placeSinglePiece);
router.get('/production/horizontal-hem/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingHorizontalHem);
router.post('/production/horizontal-hem/start', ...screens('create', FLOOR_SCREENS), factory.startHorizontalHem);
router.post('/production/horizontal-hem/place', ...screens('create', FLOOR_SCREENS), factory.placeHorizontalHem);
router.get('/production/inline-check/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingInlineCheck);
router.get('/production/inline-check/lookup', ...screens('read', FLOOR_SCREENS), factory.lookupInlineCheckBundle);
router.get('/production/inline-check/machines', ...screens('read', FLOOR_SCREENS), factory.listInlineCheckMachines);
router.post('/production/inline-check/record', ...screens('create', FLOOR_SCREENS), factory.recordInlineCheck);
router.get('/production/thread-cut/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingThreadCut);
router.post('/production/thread-cut/start', ...screens('create', FLOOR_SCREENS), factory.startThreadCut);
router.post('/production/thread-cut/place', ...screens('create', FLOOR_SCREENS), factory.placeThreadCut);
router.get('/quality/final-qc/upcoming', ...screens('read', [FLOOR_QC, FINAL_QC]), factory.upcomingFinalQc);
router.post('/quality/final-qc/inspect', ...screens('create', [FLOOR_QC, FINAL_QC]), factory.recordFinalQcInspect);
router.post('/quality/final-qc/pass', ...screens('create', [FLOOR_QC, FINAL_QC]), factory.recordFinalQcPass);
router.post('/quality/final-qc', ...screens('create', [FLOOR_QC, FINAL_QC]), factory.recordFinalQc);
router.get('/production/to-ground/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingToGround);
router.post('/production/to-ground/place', ...screens('create', FLOOR_SCREENS), factory.placeToGround);
router.get('/production/iron/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingIron);
router.post('/production/iron/start', ...screens('create', FLOOR_SCREENS), factory.startIron);
router.post('/production/iron/place', ...screens('create', FLOOR_SCREENS), factory.placeIron);
router.get('/production/route-split/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingBundleBreak);
router.post('/production/route-split/break', ...screens('create', FLOOR_SCREENS), factory.breakForRoute);
router.get('/production/embroidery/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingEmbroidery);
router.post('/production/embroidery/start', ...screens('create', FLOOR_SCREENS), factory.startEmbroidery);
router.post('/production/embroidery/place', ...screens('create', FLOOR_SCREENS), factory.placeEmbroidery);
router.get('/production/sticker/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingSticker);
router.post('/production/sticker/start', ...screens('create', FLOOR_SCREENS), factory.startSticker);
router.post('/production/sticker/place', ...screens('create', FLOOR_SCREENS), factory.placeSticker);
router.get('/production/embroidery-thread-cut/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingEmbroideryThread);
router.post('/production/embroidery-thread-cut/start', ...screens('create', FLOOR_SCREENS), factory.startEmbroideryThread);
router.post('/production/embroidery-thread-cut/place', ...screens('create', FLOOR_SCREENS), factory.placeEmbroideryThread);
router.get('/production/iron-after/upcoming', ...screens('read', FLOOR_SCREENS), factory.upcomingIronAfter);
router.post('/production/iron-after/start', ...screens('create', FLOOR_SCREENS), factory.startIronAfter);
router.post('/production/iron-after/place', ...screens('create', FLOOR_SCREENS), factory.placeIronAfter);
router.get('/quality/final-checking/upcoming', ...screens('read', [FLOOR_QC, FINAL_CHECKING]), factory.upcomingFinalChecking);
router.post('/quality/final-checking/inspect', ...screens('create', [FLOOR_QC, FINAL_CHECKING]), factory.recordFinalCheckingInspect);
router.post('/quality/final-checking/pass', ...screens('create', [FLOOR_QC, FINAL_CHECKING]), factory.recordFinalCheckingPass);
router.post('/quality/final-checking', ...screens('create', [FLOOR_QC, FINAL_CHECKING]), factory.recordFinalChecking);
router.post('/production/bundles/close', ...screens('create', FLOOR_SCREENS), factory.closeBundle);
router.post('/production/bundles/:bundleId/hem', ...screens('update', FLOOR_SCREENS), factory.hemBundle);
router.post('/production/bundles/:bundleId/break', ...screens('update', FLOOR_SCREENS), factory.breakBundle);
router.post('/production/thread', ...screens('create', FLOOR_SCREENS), factory.threadUse);

router.get('/quality/grades', ...guard(GRADES, 'read'), factory.grades);
router.patch('/quality/grades/:code', ...guard(GRADES, 'update'), factory.renameGrade);
router.post('/quality/fabric-samples', ...guard(FABRIC_QC, 'create'), factory.fabricSample);
router.post('/quality/lots/:lotId/pass', ...guard(FABRIC_QC, 'update'), factory.passLot);
router.get('/quality/fabric-orders', ...guard(FABRIC_QC, 'read'), factory.listFabricQcOrders);
router.get('/quality/fabric-orders/:poId', ...guard(FABRIC_QC, 'read'), factory.getFabricQcOrder);
router.post('/quality/received-lots', ...guard(FABRIC_QC, 'update'), factory.decideReceivedLot);
router.post('/quality/rolls/pass', ...guard(FABRIC_QC, 'update'), factory.passQcRoll);
router.post('/quality/rolls/reject', ...guard(FABRIC_QC, 'update'), factory.rejectQcRoll);
router.post('/quality/roll-rejections', ...guard(FLOOR_QC, 'create'), factory.rejectRoll);
router.get('/quality/floor/upcoming', ...guard(FLOOR_QC, 'read'), factory.upcomingFloorChecks);
router.get('/quality/floor/defect-logs', ...guard(FLOOR_QC, 'read'), factory.floorDefectLogs);
router.post('/quality/bundle-checks/inspect', ...guard(FLOOR_QC, 'create'), factory.bundleCheckInspect);
router.post('/quality/bundle-checks/pass', ...guard(FLOOR_QC, 'create'), factory.bundleCheckPass);
router.post('/quality/bundle-checks', ...guard(FLOOR_QC, 'create'), factory.bundleCheck);
router.post('/quality/final-checks', ...guard(FLOOR_QC, 'create'), factory.finalCheck);

router.get('/warehouse/clients', ...guard(CLIENT_ORDERS, 'read'), factory.listClients);
router.post('/warehouse/clients', ...guard(CLIENT_ORDERS, 'create'), factory.client);
router.get(
  '/warehouse/orders',
  auth(),
  requireAnyCrudPath([
    { path: CLIENT_ORDERS, action: 'read' },
    { path: BOXES, action: 'read' },
  ]),
  factory.listClientOrders
);
router.post('/warehouse/orders', ...guard(CLIENT_ORDERS, 'create'), factory.clientOrder);
router.get(
  '/warehouse/packing-bundles',
  auth(),
  requireAnyCrudPath([
    { path: PACKING, action: 'read' },
    { path: BOXES, action: 'read' },
  ]),
  factory.listPackingBundles
);
router.post('/warehouse/packing-bundles', ...guard(PACKING, 'create'), factory.packingBundle);
router.get('/warehouse/packing/upcoming', ...guard(PACKING, 'read'), factory.upcomingPacking);
router.post('/warehouse/packing/pack', ...guard(PACKING, 'create'), factory.packPieces);
router.post('/warehouse/packing/box', ...guard(PACKING, 'create'), factory.sealBox);
router.post('/warehouse/packing/box/open', ...guard(PACKING, 'create'), factory.openDispatchBox);
router.post('/warehouse/packing/box/add', ...guard(PACKING, 'create'), factory.addPackingBundleToBox);
router.get('/warehouse/packing/box/lookup', ...guard(PACKING, 'read'), factory.lookupOpenDispatchBox);
router.get(
  '/warehouse/boxes',
  auth(),
  requireAnyCrudPath([
    { path: BOXES, action: 'read' },
    { path: DISPATCH, action: 'read' },
    { path: INVOICES, action: 'read' },
  ]),
  factory.listBoxes
);
router.post('/warehouse/boxes', ...guard(BOXES, 'create'), factory.box);
router.post('/warehouse/boxes/rack', ...guard(BOXES, 'update'), factory.rackBox);
router.get('/warehouse/boxes/upcoming', ...guard(BOXES, 'read'), factory.upcomingBoxes);
router.post('/warehouse/boxes/weigh', ...guard(BOXES, 'create'), factory.weighBox);
router.post('/warehouse/boxes/ready', ...guard(BOXES, 'update'), factory.markBoxReadyForDispatch);
router.post('/warehouse/boxes/store', ...guard(BOXES, 'create'), factory.storeBox);
router.post('/warehouse/dispatch', ...guard(DISPATCH, 'create'), factory.dispatchBox);
router.get('/warehouse/dispatch/upcoming', ...guard(DISPATCH, 'read'), factory.upcomingDispatch);
router.get('/warehouse/dispatch/orders', ...guard(DISPATCH, 'read'), factory.dispatchOrdersSummary);
router.get('/warehouse/dispatch/order/:orderId', ...guard(DISPATCH, 'read'), factory.dispatchPackForOrder);
router.post('/warehouse/dispatch/ship', ...guard(DISPATCH, 'create'), factory.shipBox);
router.post('/warehouse/dispatch/shipments', ...guard(DISPATCH, 'create'), factory.createDispatchShipment);
router.get('/warehouse/dispatch/shipments', ...guard(DISPATCH, 'read'), factory.listDispatchShipments);
router.get('/warehouse/dispatch/shipments/:id', ...guard(DISPATCH, 'read'), factory.getDispatchShipment);
router.post('/warehouse/dispatch/shipments/:id/scan', ...guard(DISPATCH, 'update'), factory.scanDispatchShipment);
router.delete('/warehouse/dispatch/shipments/:id/lines/:barcode', ...guard(DISPATCH, 'update'), factory.removeDispatchShipmentLine);
router.post('/warehouse/dispatch/shipments/:id/dispatch', ...guard(DISPATCH, 'create'), factory.dispatchDispatchShipment);
router.post('/warehouse/dispatch/order/:orderId/close-tracking', ...guard(DISPATCH, 'update'), factory.closeDispatchTracking);
router.get('/warehouse/boxes/:boxBarcode/trace', ...guard(DISPATCH, 'read'), factory.traceBox);

router.get('/accounts/invoices', ...guard(INVOICES, 'read'), factory.listInvoices);
router.post('/accounts/invoices', ...guard(INVOICES, 'create'), factory.openInvoice);
router.post('/accounts/credit-notes', ...guard(INVOICES, 'create'), factory.creditNote);
router.post('/accounts/supplier-bills', ...guard(INVOICES, 'create'), factory.supplierBill);

router.get(
  '/reports/board',
  ...screens('read', [REPORTS, F_LIVE, F_STOCK, F_PO_ANALYTICS, F_FABRIC_ANALYTICS]),
  factory.board
);
router.post(
  '/reports/completions',
  ...screens('read', [REPORTS, F_LIVE, F_STOCK, F_PO_ANALYTICS, F_FABRIC_ANALYTICS]),
  factory.completions
);
router.get(
  '/reports/racks/:rackCode',
  ...screens('read', [REPORTS, F_LIVE, F_STOCK, F_FABRIC_ANALYTICS]),
  factory.rackReport
);

export default router;
