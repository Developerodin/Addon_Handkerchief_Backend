import Joi from 'joi';
import { objectId } from './custom.validation.js';
import {
  WHM_CLIENT_TYPES,
  WHM_FLOW_STATUSES,
  WHM_INWARD_SOURCES,
  WHM_INWARD_STATUSES,
  WHM_ORDER_STATUSES,
  WHM_RETURN_DISPOSITIONS,
} from '../models/whm/constants.js';

const address = Joi.object().keys({
  line1: Joi.string().allow(''),
  line2: Joi.string().allow(''),
  city: Joi.string().allow(''),
  state: Joi.string().allow(''),
  pincode: Joi.string().allow(''),
});

const pageQuery = {
  sortBy: Joi.string(),
  limit: Joi.number().integer(),
  page: Joi.number().integer(),
  q: Joi.string().allow(''),
};

export const createClient = {
  body: Joi.object().keys({
    code: Joi.string().trim().required(),
    name: Joi.string().trim().required(),
    type: Joi.string().valid(...WHM_CLIENT_TYPES).required(),
    phone: Joi.string().allow(''),
    gstin: Joi.string().allow(''),
    billingAddress: address,
    shippingAddress: address,
    status: Joi.string().valid('active', 'inactive'),
  }),
};

export const updateClient = {
  params: Joi.object().keys({ clientId: Joi.string().custom(objectId) }),
  body: Joi.object().keys({
    code: Joi.string().trim(),
    name: Joi.string().trim(),
    type: Joi.string().valid(...WHM_CLIENT_TYPES),
    phone: Joi.string().allow(''),
    gstin: Joi.string().allow(''),
    billingAddress: address,
    shippingAddress: address,
    status: Joi.string().valid('active', 'inactive'),
  }).min(1),
};

export const listQuery = {
  query: Joi.object().keys({
    ...pageQuery,
    type: Joi.string().valid(...WHM_CLIENT_TYPES),
    status: Joi.string().valid('active', 'inactive'),
  }),
};

export const listBatches = {
  query: Joi.object().keys({
    ...pageQuery,
    status: Joi.string().valid('active', 'sent-to-scanning'),
  }),
};

export const byId = (name) => ({
  params: Joi.object().keys({ [name]: Joi.string().custom(objectId) }),
});

export const createOrder = {
  body: Joi.object().keys({
    clientId: Joi.string().custom(objectId).required(),
    lines: Joi.array().items(
      Joi.object().keys({
        styleCodeId: Joi.string().custom(objectId).required(),
        quantity: Joi.number().integer().min(1).required(),
      })
    ),
    comboCode: Joi.string().allow(''),
    comboQuantity: Joi.number().integer().min(1),
    orderDate: Joi.date(),
    customerRef: Joi.string().allow(''),
  }),
};

export const updateOrder = {
  params: Joi.object().keys({ orderId: Joi.string().custom(objectId) }),
  body: createOrder.body,
};

export const listOrders = {
  query: Joi.object().keys({
    ...pageQuery,
    status: Joi.string().valid(...WHM_ORDER_STATUSES),
    flowStatus: Joi.string(),
    clientType: Joi.string().valid(...WHM_CLIENT_TYPES),
    clientId: Joi.string().custom(objectId),
    dateFrom: Joi.date(),
    dateTo: Joi.date(),
    dispatchFrom: Joi.date(),
    dispatchTo: Joi.date(),
  }),
};

export const flowStatus = {
  params: Joi.object().keys({ orderId: Joi.string().custom(objectId) }),
  body: Joi.object().keys({
    flowStatus: Joi.string().valid(...WHM_FLOW_STATUSES).required(),
    remarks: Joi.string().allow(''),
  }),
};

export const dispatchDetails = {
  params: Joi.object().keys({ orderId: Joi.string().custom(objectId) }),
  body: Joi.object().keys({
    courierName: Joi.string().allow(''),
    trackingNumber: Joi.string().allow(''),
    vehicleDetails: Joi.string().allow(''),
    dispatchDate: Joi.date(),
    boxCount: Joi.number().integer().min(1),
    shippingRemarks: Joi.string().allow(''),
    grossWeightKg: Joi.number().min(0),
    netWeightKg: Joi.number().min(0),
  }),
};

export const dispatchOrder = {
  params: Joi.object().keys({ orderId: Joi.string().custom(objectId) }),
  body: Joi.object().keys({
    mode: Joi.string().valid('dispatched', 'partial-dispatched', 'ready-for-pickup').required(),
    remarks: Joi.string().allow(''),
  }),
};

export const createInward = {
  body: Joi.object().keys({
    styleCodeId: Joi.string().custom(objectId).required(),
    receivedQty: Joi.number().integer().min(1).required(),
    source: Joi.string().valid(...WHM_INWARD_SOURCES).required(),
    productionOrderNumber: Joi.string().allow(''),
  }),
};

export const updateInward = {
  params: Joi.object().keys({ inwardId: Joi.string().custom(objectId) }),
  body: Joi.object().keys({
    status: Joi.string().valid(...WHM_INWARD_STATUSES).required(),
  }),
};

export const listInward = {
  query: Joi.object().keys({
    ...pageQuery,
    status: Joi.string().valid(...WHM_INWARD_STATUSES),
    source: Joi.string().valid(...WHM_INWARD_SOURCES),
    q: Joi.string().allow(''),
  }),
};

export const setStock = {
  body: Joi.object().keys({
    styleCodeId: Joi.string().custom(objectId).required(),
    totalQuantity: Joi.number().integer().min(0).required(),
  }),
};

export const listStock = {
  query: Joi.object().keys({
    ...pageQuery,
    styleCode: Joi.string(),
  }),
};

export const byStyle = {
  query: Joi.object().keys({ styleCode: Joi.string().required() }),
};

export const createBatch = {
  body: Joi.object().keys({
    orderIds: Joi.array().items(Joi.string().custom(objectId)).min(1).required(),
  }),
};

export const savePicks = {
  params: Joi.object().keys({ batchId: Joi.string().custom(objectId) }),
  body: Joi.object().keys({
    picks: Joi.array().items(
      Joi.object().keys({
        itemKey: Joi.string().required(),
        pickedQty: Joi.number().integer().min(0).required(),
      })
    ).min(1).required(),
  }),
};

export const createSession = {
  body: Joi.object().keys({ orderId: Joi.string().custom(objectId).required() }),
};

export const scan = {
  params: Joi.object().keys({ sessionId: Joi.string().custom(objectId) }),
  body: Joi.object().keys({
    barcode: Joi.string().required(),
    qty: Joi.number().integer().min(1),
  }),
};

export const createInvoice = {
  params: Joi.object().keys({ orderId: Joi.string().custom(objectId) }),
  body: Joi.object().keys({
    remarks: Joi.string().allow(''),
    rates: Joi.array().items(
      Joi.object().keys({
        styleCode: Joi.string().required(),
        rate: Joi.number().min(0).required(),
      })
    ),
  }),
};

export const createReturn = {
  body: Joi.object().keys({
    invoiceId: Joi.string().custom(objectId).required(),
    remarks: Joi.string().allow(''),
    items: Joi.array().items(
      Joi.object().keys({
        styleCode: Joi.string().required(),
        quantity: Joi.number().integer().min(1).required(),
        disposition: Joi.string().valid(...WHM_RETURN_DISPOSITIONS).required(),
      })
    ).min(1).required(),
  }),
};

export const createPackagingOrder = {
  body: Joi.object().keys({
    rawMaterialIds: Joi.array().items(Joi.string().custom(objectId)).min(1).required(),
  }),
};

export const setBalance = {
  body: Joi.object().keys({
    rawMaterialId: Joi.string().custom(objectId).required(),
    onHand: Joi.number().min(0).required(),
  }),
};

export const updateRequisition = {
  params: Joi.object().keys({ rawMaterialId: Joi.string().custom(objectId) }),
  body: Joi.object().keys({
    workflowStage: Joi.string().valid('in_requisition', 'sent_to_draft', 'order_created', 'dismissed').required(),
  }),
};
