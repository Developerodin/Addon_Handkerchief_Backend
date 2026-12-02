import httpStatus from 'http-status';
import pick from '../utils/pick.js';
import catchAsync from '../utils/catchAsync.js';
import * as clientService from '../services/whm/whmClient.service.js';
import * as orderService from '../services/whm/whmOrder.service.js';
import * as inwardService from '../services/whm/whmInward.service.js';
import * as stockService from '../services/whm/whmStock.service.js';
import * as pickService from '../services/whm/whmPick.service.js';
import * as scanService from '../services/whm/whmScan.service.js';
import * as invoiceService from '../services/whm/whmInvoice.service.js';
import * as dispatchService from '../services/whm/whmDispatch.service.js';
import * as returnService from '../services/whm/whmReturn.service.js';
import * as requisitionService from '../services/whm/whmRequisition.service.js';
import { getFlowHistory, transitionOrder } from '../services/whm/whmFlow.service.js';
import { WHM_FLOW } from '../models/whm/constants.js';

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const endOfDay = (value) => {
  const date = new Date(value);
  date.setHours(23, 59, 59, 999);
  return date;
};

export const createClient = catchAsync(async (req, res) => {
  const client = await clientService.createClient(req.body);
  res.status(httpStatus.CREATED).send(client);
});

export const listClients = catchAsync(async (req, res) => {
  const filter = {};
  if (req.query.type) filter.type = req.query.type;
  if (req.query.status) filter.status = req.query.status;
  if (req.query.q) {
    const pattern = new RegExp(escapeRegex(req.query.q), 'i');
    filter.$or = [{ code: pattern }, { name: pattern }];
  }
  const result = await clientService.queryClients(filter, pick(req.query, ['sortBy', 'limit', 'page']));
  res.send(result);
});

export const getClient = catchAsync(async (req, res) => {
  res.send(await clientService.getClient(req.params.clientId));
});

export const updateClient = catchAsync(async (req, res) => {
  const client = await clientService.updateClient(req.params.clientId, req.body);
  res.send(client);
});

export const createOrder = catchAsync(async (req, res) => {
  const order = await orderService.createOrder(req.body);
  res.status(httpStatus.CREATED).send(order);
});

export const listOrders = catchAsync(async (req, res) => {
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.clientType) filter.clientType = req.query.clientType;
  if (req.query.clientId) filter.clientId = req.query.clientId;
  if (req.query.flowStatus) {
    const list = String(req.query.flowStatus).split(',').filter(Boolean);
    filter.flowStatus = list.length > 1 ? { $in: list } : list[0];
  }
  if (req.query.dateFrom || req.query.dateTo) {
    filter.createdAt = {};
    if (req.query.dateFrom) filter.createdAt.$gte = new Date(req.query.dateFrom);
    if (req.query.dateTo) filter.createdAt.$lte = endOfDay(req.query.dateTo);
  }
  if (req.query.dispatchFrom || req.query.dispatchTo) {
    filter['dispatch.dispatchDate'] = {};
    if (req.query.dispatchFrom) filter['dispatch.dispatchDate'].$gte = new Date(req.query.dispatchFrom);
    if (req.query.dispatchTo) filter['dispatch.dispatchDate'].$lte = endOfDay(req.query.dispatchTo);
  }
  if (req.query.q) {
    const pattern = new RegExp(escapeRegex(req.query.q), 'i');
    filter.$or = [{ orderNumber: pattern }, { clientName: pattern }];
  }
  const result = await orderService.queryOrders(filter, pick(req.query, ['sortBy', 'limit', 'page']));
  res.send(result);
});

export const orderCounts = catchAsync(async (req, res) => {
  res.send(await orderService.statusCounts());
});

export const getOrder = catchAsync(async (req, res) => {
  res.send(await orderService.getOrder(req.params.orderId));
});

export const updateOrder = catchAsync(async (req, res) => {
  res.send(await orderService.updateOrder(req.params.orderId, req.body));
});

export const deleteOrder = catchAsync(async (req, res) => {
  await orderService.deleteOrder(req.params.orderId);
  res.status(httpStatus.NO_CONTENT).send();
});

export const patchFlow = catchAsync(async (req, res) => {
  if (req.body.flowStatus === WHM_FLOW.CANCELLED) {
    res.send(await orderService.cancelOrder(req.params.orderId, req.user));
    return;
  }
  res.send(await transitionOrder(req.params.orderId, req.body.flowStatus, req.user, { remarks: req.body.remarks }));
});

export const flowHistory = catchAsync(async (req, res) => {
  res.send(await getFlowHistory(req.params.orderId));
});

export const patchDispatchDetails = catchAsync(async (req, res) => {
  res.send(await dispatchService.setDispatchDetails(req.params.orderId, req.body));
});

export const dispatchOrder = catchAsync(async (req, res) => {
  res.send(await dispatchService.dispatchOrder(req.params.orderId, req.body, req.user));
});

export const packingList = catchAsync(async (req, res) => {
  res.send(await dispatchService.packingList(req.params.orderId));
});

export const shippingLabel = catchAsync(async (req, res) => {
  res.send(await dispatchService.shippingLabel(req.params.orderId));
});

export const createInward = catchAsync(async (req, res) => {
  res.status(httpStatus.CREATED).send(await inwardService.createInward(req.body));
});

export const listInward = catchAsync(async (req, res) => {
  const filter = pick(req.query, ['status', 'source']);
  if (req.query.q) {
    const pattern = new RegExp(escapeRegex(req.query.q), 'i');
    filter.$or = [{ inwardNumber: pattern }, { styleCode: pattern }, { productionOrderNumber: pattern }];
  }
  res.send(await inwardService.queryInward(filter, pick(req.query, ['sortBy', 'limit', 'page'])));
});

export const updateInward = catchAsync(async (req, res) => {
  res.send(await inwardService.updateInward(req.params.inwardId, req.body));
});

export const inwardNote = catchAsync(async (req, res) => {
  res.send(await inwardService.inwardNote(req.params.inwardId));
});

export const listStock = catchAsync(async (req, res) => {
  const filter = {};
  if (req.query.styleCode) filter.styleCode = req.query.styleCode;
  if (req.query.q) {
    const pattern = new RegExp(escapeRegex(req.query.q), 'i');
    filter.$or = [{ styleCode: pattern }, { eanCode: pattern }, { brand: pattern }, { pack: pattern }];
  }
  res.send(await stockService.queryStock(filter, pick(req.query, ['sortBy', 'limit', 'page'])));
});

export const setStock = catchAsync(async (req, res) => {
  const row = await stockService.setStockTotal(req.body);
  res.status(httpStatus.CREATED).send(row);
});

export const stockByStyle = catchAsync(async (req, res) => {
  res.send(await stockService.getStockByStyle(req.query.styleCode));
});

export const stockLogs = catchAsync(async (req, res) => {
  res.send(await stockService.queryLogs(req.params.stockId, pick(req.query, ['sortBy', 'limit', 'page'])));
});

export const pickRows = catchAsync(async (req, res) => {
  res.send(await pickService.listPickRows(req.params.orderId));
});

export const getBatch = catchAsync(async (req, res) => {
  res.send(await pickService.getBatch(req.params.batchId));
});

export const createBatch = catchAsync(async (req, res) => {
  res.status(httpStatus.CREATED).send(await pickService.createBatch(req.body.orderIds));
});

export const listBatches = catchAsync(async (req, res) => {
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.q) filter.batchNumber = new RegExp(escapeRegex(req.query.q), 'i');
  res.send(await pickService.queryBatches(filter, pick(req.query, ['sortBy', 'limit', 'page'])));
});

export const savePicks = catchAsync(async (req, res) => {
  res.send(await pickService.savePicks(req.params.batchId, req.body.picks));
});

export const sendToScanning = catchAsync(async (req, res) => {
  res.send(await pickService.sendBatchToScanning(req.params.batchId));
});

export const barcodes = catchAsync(async (req, res) => {
  res.send(await pickService.batchBarcodes(req.params.batchId));
});

export const createSession = catchAsync(async (req, res) => {
  res.status(httpStatus.CREATED).send(await scanService.createSession(req.body.orderId));
});

export const scan = catchAsync(async (req, res) => {
  res.send(await scanService.scanBarcode(req.params.sessionId, req.body));
});

export const completeSession = catchAsync(async (req, res) => {
  res.send(await scanService.completeSession(req.params.sessionId));
});

export const getSession = catchAsync(async (req, res) => {
  res.send(await scanService.getSession(req.params.sessionId));
});

export const createInvoice = catchAsync(async (req, res) => {
  res.status(httpStatus.CREATED).send(await invoiceService.createInvoiceFromOrder(req.params.orderId, req.body));
});

export const getInvoice = catchAsync(async (req, res) => {
  res.send(await invoiceService.getInvoice(req.params.invoiceId));
});

export const listInvoices = catchAsync(async (req, res) => {
  const filter = {};
  if (req.query.q) {
    const pattern = new RegExp(escapeRegex(req.query.q), 'i');
    filter.$or = [{ invoiceNumber: pattern }, { orderNumber: pattern }, { clientName: pattern }];
  }
  res.send(await invoiceService.queryInvoices(filter, pick(req.query, ['sortBy', 'limit', 'page'])));
});

export const createReturn = catchAsync(async (req, res) => {
  res.status(httpStatus.CREATED).send(await returnService.createReturn(req.body));
});

export const verifyReturn = catchAsync(async (req, res) => {
  res.send(await returnService.verifyReturn(req.params.returnId));
});

export const listReturns = catchAsync(async (req, res) => {
  res.send(await returnService.queryReturns({}, pick(req.query, ['sortBy', 'limit', 'page'])));
});

export const listRequisitions = catchAsync(async (req, res) => {
  res.send(await requisitionService.listShortMaterials());
});

export const createPackagingOrder = catchAsync(async (req, res) => {
  res.status(httpStatus.CREATED).send(await requisitionService.createPackagingOrder(req.body.rawMaterialIds));
});

export const setBalance = catchAsync(async (req, res) => {
  res.send(await requisitionService.setBalance(req.body.rawMaterialId, req.body.onHand));
});

export const updateRequisition = catchAsync(async (req, res) => {
  res.send(await requisitionService.updateStage(req.params.rawMaterialId, req.body.workflowStage));
});
