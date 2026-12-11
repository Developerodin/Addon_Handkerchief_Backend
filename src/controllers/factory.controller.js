import httpStatus from 'http-status';
import catchAsync from '../utils/catchAsync.js';
import { applyEvent, pullEvents, syncStatus, enqueueEvent } from '../services/sync/sync.service.js';
import * as store from '../services/store.service.js';
import * as packing from '../services/factory/packingList.service.js';
import * as packingPdf from '../services/factory/packingListPdf.service.js';
import * as receivedLots from '../services/factory/receivedLots.service.js';
import * as processRolls from '../services/factory/processRolls.service.js';
import * as grn from '../services/factory/grn.service.js';
import * as vendorReturns from '../services/factory/vendorReturn.service.js';
import * as production from '../services/production.service.js';
import * as verticalCut from '../services/production/verticalCut.service.js';
import * as rollQc from '../services/production/rollQc.service.js';
import * as selvage from '../services/production/selvage.service.js';
import * as halfMoon from '../services/production/halfMoon.service.js';
import * as verticalHem from '../services/production/verticalHem.service.js';
import * as singlePiece from '../services/production/singlePiece.service.js';
import * as horizontalHem from '../services/production/horizontalHem.service.js';
import * as inlineCheck from '../services/production/inlineCheck.service.js';
import * as threadCut from '../services/production/threadCut.service.js';
import * as finalQc from '../services/production/finalQc.service.js';
import * as toGround from '../services/production/toGround.service.js';
import * as iron from '../services/production/iron.service.js';
import * as bundleBreak from '../services/production/bundleBreak.service.js';
import * as embroidery from '../services/production/embroidery.service.js';
import * as sticker from '../services/production/sticker.service.js';
import * as embroideryThread from '../services/production/embroideryThread.service.js';
import * as ironAfter from '../services/production/ironAfter.service.js';
import * as finalChecking from '../services/production/finalChecking.service.js';
import * as floorCheck from '../services/production/floorCheck.service.js';
import * as orderRaise from '../services/production/orderRaise.service.js';
import * as orderViews from '../services/production/orderViews.service.js';
import * as quality from '../services/quality.service.js';
import * as warehouse from '../services/warehouse.service.js';
import * as packingFloor from '../services/warehouse/packingFloor.service.js';
import * as orderDispatch from '../services/warehouse/orderDispatch.js';
import * as dispatchShipment from '../services/warehouse/dispatchShipment.service.js';
import * as invoice from '../services/invoice.service.js';
import * as reports from '../services/reports.service.js';
import * as lists from '../services/factoryLists.service.js';
import { listRolls as queryRolls } from '../services/factory/rollQuery.service.js';
import * as rackSlots from '../services/factory/rackSlots.service.js';
import * as fabricIssue from '../services/factory/fabricIssue.service.js';
import * as fabricReturn from '../services/factory/fabricReturn.service.js';
import * as requisitions from '../services/store/fabricRequisition.service.js';
import * as consumption from '../services/factory/consumptionReport.service.js';
import * as supplierAnalytics from '../services/factory/supplierAnalytics.service.js';
import * as poAnalytics from '../services/factory/poAnalytics.service.js';
import * as liveInventory from '../services/factory/liveInventory.service.js';
import * as fabricAnalytics from '../services/factory/fabricAnalytics.service.js';

/** @param {(body: object, params: object) => Promise<unknown>} work */
const send = (work, status = httpStatus.OK) =>
  catchAsync(async (req, res) => {
    const result = await work(req.body, req.params, req.user);
    res.status(status).send(typeof result === 'number' ? { count: result } : result);
  });

export const status = send(async () => syncStatus());
export const pull = send(async (body) => pullEvents(body));
export const enqueue = send(async (body) => enqueueEvent(body), httpStatus.CREATED);
export const apply = send(async (body) => applyEvent(body));

export const createPo = send(store.createPurchaseOrder, httpStatus.CREATED);
export const submitPo = send((_body, params, user) => store.submitPurchaseOrder(params.poId, user));
export const commercials = send((body, params) => store.setDraftCommercials(params.poId, body));
export const createLot = send((body) => store.createLot(body.poId, body.cutoffs), httpStatus.CREATED);
export const decideCutoffs = send((body, params, user) => store.decideCutoffs(params.lotId, body.decisions, user));
export const packingList = send(packing.createPackingList, httpStatus.CREATED);
export const parsePackingListPdf = catchAsync(async (req, res) => {
  if (!req.file) {
    res.status(httpStatus.BAD_REQUEST).send({ message: 'Upload a packing list PDF' });
    return;
  }
  const result = await packingPdf.readPackingListPdf(req.file.buffer, req.file.mimetype, req.body?.millName || '');
  res.status(httpStatus.OK).send(result);
});
export const updatePackingList = send((body, params) => packing.updatePackingList(params.listId, body));
export const saveReceivedLots = send((body, params, user) => receivedLots.saveReceivedLots(params.poId, body, user));
export const ensureProcessRolls = send((_body, params, user) => processRolls.ensureProcessRolls(params.poId, user));
export const updateProcessRoll = send((body, params) => processRolls.updateProcessRoll(params.rollId, body));
export const receive = send(store.receiveLot, httpStatus.CREATED);
export const rackRoll = send(store.rackRoll, httpStatus.CREATED);
export const addStorageRacks = send(rackSlots.addStorageRacks, httpStatus.CREATED);
export const deleteStorageRack = send(rackSlots.deleteStorageRack);
export const unallocateRoll = send(rackSlots.unallocateRoll);
export const occupancy = send((_body, params) => store.rackOccupancy(params.rackCode));
export const issue = send(
  (body, _params, user) => (body.rollBarcode ? store.issueByBarcode(body, user) : store.issueRolls(body, user)),
  httpStatus.CREATED
);
export const returnRoll = send((body, _params, user) => store.receiveRollBack(body, null, user), httpStatus.CREATED);
export const vendorReturn = send((body, _params, user) => vendorReturns.createVendorReturn(body, user), httpStatus.CREATED);

export const updatePurchaseOrder = send((body, params) => store.updatePurchaseOrder(params.poId, body));
export const deletePurchaseOrder = send((_body, params) => store.deletePurchaseOrder(params.poId));
export const releaseOrder = send((body, params, user) => {
  if (Array.isArray(body.lines)) return orderRaise.createDraft(body, user);
  return production.releaseOrder(body, params, user);
}, httpStatus.CREATED);
export const updateOrder = send((body, params, user) => orderRaise.updateOrder(params.orderId, body, user));
export const releaseDraft = send((body, params, user) => orderRaise.releaseDraft(params.orderId, body, user));
export const assumeIssued = send((_body, params, user) => fabricIssue.assumeFabricIssued(params.orderId, user), httpStatus.CREATED);
export const holdOrder = send((body, params, user) => orderRaise.holdOrder(params.orderId, body, user));
export const deleteDraft = send((_body, params) => orderRaise.deleteDraft(params.orderId));
export const amendOrder = send((body, params, user) => production.amendOrder(params.orderId, body, user));
export const completeStage = send(production.completeStage, httpStatus.CREATED);
export const transferBundle = send((body, params, user) => production.transferBundle(params.orderId, body, user), httpStatus.CREATED);
export const receiveBundle = send(production.receiveBundle, httpStatus.CREATED);
export const cutRoll = send(verticalCut.cutRoll, httpStatus.CREATED);
export const passRollQc = send(rollQc.passRollQc);
export const rejectRollQc = send(rollQc.rejectRollQc);
export const placeIssuedRoll = send(rollQc.placeIssuedRoll);
export const placeCutPieces = send(verticalCut.placePieces);
export const startSelvage = send(selvage.startSelvage);
export const placeSelvage = send(selvage.placeSelvage);
export const startHalfMoon = send(halfMoon.startHalfMoon);
export const placeHalfMoon = send(halfMoon.placeHalfMoon);
export const startVerticalHem = send(verticalHem.startVerticalHem);
export const placeVerticalHem = send(verticalHem.placeVerticalHem);
export const startSinglePiece = send(singlePiece.startSinglePiece);
export const cutSinglePiece = send(singlePiece.cutSinglePiece, httpStatus.CREATED);
export const closeSinglePiece = send(singlePiece.closeSinglePiece);
export const reclassifySinglePieceOpenAsM4 = send(singlePiece.reclassifyOpenAsM4);
export const placeSinglePiece = send(singlePiece.placeSinglePiece);
export const startHorizontalHem = send(horizontalHem.startHorizontalHem);
export const placeHorizontalHem = send(horizontalHem.placeHorizontalHem);
export const recordInlineCheck = send(inlineCheck.recordInlineCheck);
export const startThreadCut = send(threadCut.startThreadCut);
export const placeThreadCut = send(threadCut.placeThreadCut);
export const recordFinalQc = send(finalQc.recordFinalQc);
export const recordFinalQcInspect = send(finalQc.recordFinalQcInspect, httpStatus.CREATED);
export const recordFinalQcPass = send(finalQc.recordFinalQcPass);
export const placeToGround = send(toGround.placeToGround);
export const startIron = send(iron.startIron);
export const placeIron = send(iron.placeIron);
export const breakForRoute = send(bundleBreak.breakForRoute);
export const startEmbroidery = send(embroidery.startEmbroidery);
export const placeEmbroidery = send(embroidery.placeEmbroidery);
export const startSticker = send(sticker.startSticker);
export const placeSticker = send(sticker.placeSticker);
export const startEmbroideryThread = send(embroideryThread.startEmbroideryThread);
export const placeEmbroideryThread = send(embroideryThread.placeEmbroideryThread);
export const startIronAfter = send(ironAfter.startIronAfter);
export const placeIronAfter = send(ironAfter.placeIronAfter);
export const recordFinalChecking = send(finalChecking.recordFinalChecking);
export const recordFinalCheckingInspect = send(finalChecking.recordFinalCheckingInspect, httpStatus.CREATED);
export const recordFinalCheckingPass = send(finalChecking.recordFinalCheckingPass);
export const closeBundle = send(production.closePartialBundle, httpStatus.CREATED);
export const hemBundle = send((_body, params) => production.hemBundle(params.bundleId));
export const breakBundle = send((body, params) => production.breakBundle(params.bundleId, body));
export const threadUse = send(production.recordThreadUse, httpStatus.CREATED);

export const grades = send(quality.ensureGrades);
export const renameGrade = send((body, params) => quality.renameGrade(params.code, body.name));
export const fabricSample = send(quality.recordFabricSample, httpStatus.CREATED);
export const passLot = send((_body, params) => quality.passLot(params.lotId));
export const decideReceivedLot = send((body, _params, user) => quality.decideReceivedLot(body, user));
export const passQcRoll = send((body, _params, user) => quality.passQcRoll(body, user));
export const rejectQcRoll = send((body, _params, user) => quality.rejectQcRoll(body, user));
export const rejectRoll = send(quality.rejectRollToRack, httpStatus.CREATED);
export const bundleCheck = send(quality.recordBundleCheck, httpStatus.CREATED);
export const bundleCheckInspect = send(quality.recordBundleInspect, httpStatus.CREATED);
export const bundleCheckPass = send(quality.recordBundlePass, httpStatus.CREATED);
export const finalCheck = send(quality.recordFinalCheck, httpStatus.CREATED);

export const client = send(warehouse.createClient, httpStatus.CREATED);
export const clientOrder = send(warehouse.createClientOrder, httpStatus.CREATED);
export const packingBundle = send(warehouse.createPackingBundle, httpStatus.CREATED);
export const box = send(warehouse.createBox, httpStatus.CREATED);
export const rackBox = send(warehouse.rackBox);
export const dispatchBox = send(warehouse.dispatchBox);
export const packPieces = send(packingFloor.packPieces, httpStatus.CREATED);
export const sealBox = send(packingFloor.sealBox, httpStatus.CREATED);
export const openDispatchBox = send(packingFloor.openBox, httpStatus.CREATED);
export const addPackingBundleToBox = send(packingFloor.addBundleToBox);
export const weighBox = send(packingFloor.weighBox);
export const markBoxReadyForDispatch = send(packingFloor.markBoxReady);
export const storeBox = send(packingFloor.storeBox);
export const shipBox = send(packingFloor.shipBox);
export const traceBox = send((_body, params) => warehouse.traceBox(params.boxBarcode));

export const openInvoice = send(invoice.openInvoice, httpStatus.CREATED);
export const creditNote = send(invoice.createCreditNote, httpStatus.CREATED);
export const supplierBill = send(invoice.createSupplierBill, httpStatus.CREATED);

export const board = send(reports.reportBoard);
export const completions = send((body) => reports.completionReport(body));
export const rackReport = send((_body, params) => reports.rackReport(params.rackCode));

/** @param {(query: object, params: object) => Promise<unknown>} work */
const sendQuery = (work) =>
  catchAsync(async (req, res) => {
    res.send(await work(req.query, req.params));
  });

export const upcomingCuts = sendQuery(() => verticalCut.upcomingCuts());
export const upcomingRollQc = sendQuery(() => rollQc.upcomingRollQc());
export const upcomingSelvage = sendQuery(() => selvage.upcomingSelvage());
export const upcomingHalfMoon = sendQuery(() => halfMoon.upcomingHalfMoon());
export const upcomingVerticalHem = sendQuery(() => verticalHem.upcomingVerticalHem());
export const upcomingSinglePiece = sendQuery(() => singlePiece.upcomingSinglePiece());
export const upcomingHorizontalHem = sendQuery(() => horizontalHem.upcomingHorizontalHem());
export const upcomingInlineCheck = sendQuery(() => inlineCheck.upcomingInlineCheck());
export const lookupInlineCheckBundle = sendQuery((query) => inlineCheck.lookupInlineCheckBundle(query));
export const listInlineCheckMachines = sendQuery(() => inlineCheck.listInlineCheckMachines());
export const upcomingThreadCut = sendQuery(() => threadCut.upcomingThreadCut());
export const upcomingPacking = sendQuery(() => packingFloor.upcomingPacking());
export const lookupOpenDispatchBox = sendQuery((query) => packingFloor.lookupOpenBox(query));
export const upcomingBoxes = sendQuery(() => packingFloor.upcomingBoxes());
export const upcomingDispatch = sendQuery(() => packingFloor.upcomingDispatch());
export const dispatchOrdersSummary = sendQuery((query) => orderDispatch.dispatchOrdersSummary(query));
export const dispatchPackForOrder = sendQuery((_q, params) => orderDispatch.dispatchPackForOrder(params.orderId));
export const createDispatchShipment = send(dispatchShipment.createOrOpenDraft, httpStatus.CREATED);
export const listDispatchShipments = sendQuery((query) => dispatchShipment.listShipments(query));
export const getDispatchShipment = sendQuery((_q, params) => dispatchShipment.getShipment(params.id));
export const scanDispatchShipment = send(dispatchShipment.scanBoxIntoShipment);
export const removeDispatchShipmentLine = send(dispatchShipment.removeLineFromShipment);
export const dispatchDispatchShipment = send(dispatchShipment.dispatchShipment);
export const closeDispatchTracking = send(dispatchShipment.closeDispatchTracking);
export const upcomingFinalQc = sendQuery(() => finalQc.upcomingFinalQc());
export const upcomingToGround = sendQuery(() => toGround.upcomingToGround());
export const upcomingIron = sendQuery(() => iron.upcomingIron());
export const upcomingBundleBreak = sendQuery(() => bundleBreak.upcomingBundleBreak());
export const upcomingEmbroidery = sendQuery(() => embroidery.upcomingEmbroidery());
export const upcomingSticker = sendQuery(() => sticker.upcomingSticker());
export const upcomingEmbroideryThread = sendQuery(() => embroideryThread.upcomingEmbroideryThread());
export const upcomingIronAfter = sendQuery(() => ironAfter.upcomingIronAfter());
export const upcomingFinalChecking = sendQuery(() => finalChecking.upcomingFinalChecking());
export const upcomingFloorChecks = sendQuery(() => floorCheck.upcomingFloorChecks());
export const floorDefectLogs = sendQuery((query) => quality.listFloorDefectLogs(query));

export const listPurchaseOrders = sendQuery(lists.listPurchaseOrders);
export const listFabricQcOrders = sendQuery((query) =>
  lists.listPurchaseOrders({ ...query, qcQueue: query.qcQueue === 'done' ? 'done' : 'pending' })
);
export const getFabricQcOrder = sendQuery((_query, params) => quality.getFabricQcOrder(params.poId));
export const getPurchaseOrder = sendQuery((_query, params) => lists.getPurchaseOrder(params.poId));
export const listLots = sendQuery(lists.listLots);
export const listPackingLists = sendQuery(lists.listPackingLists);
export const listReceipts = sendQuery(lists.listReceipts);
export const getReceipt = sendQuery((_query, params) => grn.getReceipt(params.id));
export const updateReceipt = send((body, params) => grn.updateReceipt(params.id, body));
export const receiptSummary = sendQuery((query) => grn.receiptSummary(query));
export const listRolls = sendQuery(queryRolls);
export const trackRoll = sendQuery((_query, params) => lists.trackRoll(params.code));
export const listReturnQueue = sendQuery(() => lists.listReturnQueue());
export const listVendorReturns = sendQuery(lists.listVendorReturns);
export const rollsOnRack = sendQuery((_query, params) => lists.rollsOnRack(params.rackCode));
export const rackBoard = sendQuery((query) => lists.rackBoard(query));
export const storageReport = sendQuery(() => rackSlots.storageReport());
export const listFabricIssues = sendQuery((query) => fabricIssue.listFabricIssues(query));
export const listFabricReturns = sendQuery((query) => fabricReturn.listFabricReturns(query));
export const completeFabricIssue = send((body, params, user) => fabricIssue.completeFabricIssue(body, params, user));
export const bypassFabricIssue = send(
  (_body, params, user) => fabricIssue.bypassFabricIssueForOrder(params.orderId, user),
  httpStatus.OK
);
export const listOrderLogs = sendQuery((query) => lists.listOrderLogs(query));
export const listOrderLogsForOrder = sendQuery((query, params) =>
  lists.listOrderLogs({ ...query, orderId: params.orderId })
);
export const listProductionOrders = sendQuery(lists.listProductionOrders);
export const listArticleLines = sendQuery(orderViews.listArticleLines);
export const fabricEstimation = sendQuery(orderViews.fabricEstimation);
export const upcomingFloors = sendQuery(orderViews.upcomingByFloor);
export const getProductionOrder = sendQuery((_query, params) => lists.getProductionOrder(params.orderId));
export const listClients = sendQuery(lists.listClients);
export const listClientOrders = sendQuery(lists.listClientOrders);
export const listPackingBundles = sendQuery(lists.listPackingBundles);
export const listBoxes = sendQuery(lists.listBoxes);
export const listInvoices = sendQuery(lists.listInvoices);
export const listRequisitions = sendQuery(requisitions.listRequisitions);
export const requisitionSupplier = send((body, params) => requisitions.setSupplier(params.requisitionId, body));
export const requisitionDraftPo = send((body, params) => requisitions.sendToDraft(params.requisitionId, body));
export const requisitionDismiss = send((_body, params) => requisitions.dismiss(params.requisitionId));
export const consumptionReport = sendQuery((query) => consumption.consumptionReport(query));
export const consumptionDetail = sendQuery((query) => consumption.consumptionDetail(query));
/** Live fabric inventory as JSON, or CSV when format=csv. */
export const liveInventoryReport = catchAsync(async (req, res) => {
  if (req.query.format === 'csv') {
    const csv = await liveInventory.liveInventoryCsv(req.query);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="live-inventory.csv"');
    res.send(csv);
    return;
  }
  res.send(await liveInventory.liveInventory(req.query));
});
export const liveInventoryUnallocated = sendQuery((query) => liveInventory.unallocatedRolls(query));
export const fabricAnalyticsReport = sendQuery((query) => fabricAnalytics.fabricAnalytics(query));
export const suppliersReport = sendQuery(() => supplierAnalytics.suppliersReport());
export const supplierDetail = sendQuery((query) => supplierAnalytics.supplierDetail(query));
export const poAnalyticsReport = sendQuery((query) => poAnalytics.poAnalytics(query));
export const poDossier = sendQuery((_query, params) => poAnalytics.poDossier(params.poId));
