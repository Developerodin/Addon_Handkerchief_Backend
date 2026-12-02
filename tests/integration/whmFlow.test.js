import mongoose from 'mongoose';
import moment from 'moment';
import request from 'supertest';
import httpStatus from 'http-status';
import app from '../utils/whmTestApp';
import setupTestDB from '../utils/setupTestDB';
import { insertUsers } from '../fixtures/user.fixture';
import { buildStyleCodePayload } from '../fixtures/catalog.fixture';
import { tokenTypes } from '../../src/config/tokens.js';
import { generateToken } from '../../src/services/token.service.js';
import config from '../../src/config/config.js';
import { getDefaultNavigationByRole } from '../../src/utils/navigationHelper.js';

setupTestDB();

const api = request(app);
const superId = new mongoose.Types.ObjectId();
const token = generateToken(superId, moment().add(config.jwt.accessExpirationMinutes, 'minutes'), tokenTypes.ACCESS);
const auth = { Authorization: `Bearer ${token}` };

beforeEach(async () => {
  await insertUsers([
    {
      _id: superId,
      name: 'WHM Super',
      email: 'whm-super@test.local',
      password: 'password1',
      role: 'super_admin',
      isEmailVerified: true,
      navigation: getDefaultNavigationByRole('super_admin'),
    },
  ]);
});

const stockOf = async (styleCode) => {
  const res = await api.get('/v1/whm/warehouse-inventory/by-style-code').set(auth).query({ styleCode }).expect(httpStatus.OK);
  return res.body;
};

describe('WHM fulfil path', () => {
  test(
    'inward, block, pick, scan, invoice, dispatch, restock',
    async () => {
    const styleRes = await api.post('/v1/style-codes').set(auth).send(buildStyleCodePayload({ mrp: 120 })).expect(httpStatus.CREATED);
    const style = styleRes.body;

    const inwardRes = await api
      .post('/v1/whm/inward-receives')
      .set(auth)
      .send({ styleCodeId: style.id, receivedQty: 30, source: 'production', productionOrderNumber: 'PO-1' })
      .expect(httpStatus.CREATED);

    await api.patch(`/v1/whm/inward-receives/${inwardRes.body.id}`).set(auth).send({ status: 'accepted' }).expect(httpStatus.OK);
    await api.patch(`/v1/whm/inward-receives/${inwardRes.body.id}`).set(auth).send({ status: 'accepted' }).expect(httpStatus.OK);

    let stock = await stockOf(style.styleCode);
    expect(stock.totalQuantity).toBe(30);
    expect(stock.blockedQuantity).toBe(0);
    expect(stock.availableQuantity).toBe(30);

    const clientRes = await api
      .post('/v1/whm/warehouse-clients')
      .set(auth)
      .send({ code: 'AHM', name: 'Addon Holding', type: 'holding' })
      .expect(httpStatus.CREATED);

    const orderRes = await api
      .post('/v1/whm/warehouse-orders')
      .set(auth)
      .send({ clientId: clientRes.body.id, lines: [{ styleCodeId: style.id, quantity: 6 }] })
      .expect(httpStatus.CREATED);

    stock = await stockOf(style.styleCode);
    expect(stock.totalQuantity).toBe(30);
    expect(stock.blockedQuantity).toBe(6);
    expect(stock.availableQuantity).toBe(24);

    const batchRes = await api
      .post('/v1/whm/pick-list-batches')
      .set(auth)
      .send({ orderIds: [orderRes.body.id] })
      .expect(httpStatus.CREATED);

    await api
      .patch(`/v1/whm/pick-list-batches/${batchRes.body.id}/picks`)
      .set(auth)
      .send({ picks: [{ itemKey: style.styleCode, pickedQty: 6 }] })
      .expect(httpStatus.OK);

    stock = await stockOf(style.styleCode);
    expect(stock.totalQuantity).toBe(24);
    expect(stock.blockedQuantity).toBe(0);

    await api.post(`/v1/whm/pick-list-batches/${batchRes.body.id}/send-to-scanning`).set(auth).send({}).expect(httpStatus.OK);

    const sessionRes = await api
      .post('/v1/whm/scanning/sessions')
      .set(auth)
      .send({ orderId: orderRes.body.id })
      .expect(httpStatus.CREATED);

    await api
      .post(`/v1/whm/scanning/sessions/${sessionRes.body.id}/scan`)
      .set(auth)
      .send({ barcode: style.eanCode, qty: 6 })
      .expect(httpStatus.OK);

    await api.post(`/v1/whm/scanning/sessions/${sessionRes.body.id}/complete`).set(auth).send({}).expect(httpStatus.OK);

    const invoiceRes = await api
      .post(`/v1/whm/invoices/from-order/${orderRes.body.id}`)
      .set(auth)
      .send({})
      .expect(httpStatus.CREATED);
    expect(invoiceRes.body.items[0].quantity).toBe(6);
    expect(invoiceRes.body.items[0].rate).toBe(120);

    await api
      .patch(`/v1/whm/warehouse-orders/${orderRes.body.id}/dispatch-details`)
      .set(auth)
      .send({ courierName: 'Own truck', boxCount: 1, vehicleDetails: 'MH-01' })
      .expect(httpStatus.OK);

    const beforeDispatch = await stockOf(style.styleCode);
    await api
      .post(`/v1/whm/warehouse-orders/${orderRes.body.id}/dispatch`)
      .set(auth)
      .send({ mode: 'dispatched' })
      .expect(httpStatus.OK);

    stock = await stockOf(style.styleCode);
    expect(stock.totalQuantity).toBe(beforeDispatch.totalQuantity);
    expect(stock.blockedQuantity).toBe(beforeDispatch.blockedQuantity);

    const returnRes = await api
      .post('/v1/whm/returns')
      .set(auth)
      .send({
        invoiceId: invoiceRes.body.id,
        items: [{ styleCode: style.styleCode, quantity: 2, disposition: 'restock' }],
      })
      .expect(httpStatus.CREATED);

    await api.post(`/v1/whm/returns/${returnRes.body.id}/verify`).set(auth).send({}).expect(httpStatus.OK);
    stock = await stockOf(style.styleCode);
    expect(stock.totalQuantity).toBe(beforeDispatch.totalQuantity + 2);
  },
  60000
);

  test('rejects an order above available stock', async () => {
    const styleRes = await api.post('/v1/style-codes').set(auth).send(buildStyleCodePayload()).expect(httpStatus.CREATED);
    const inwardRes = await api
      .post('/v1/whm/inward-receives')
      .set(auth)
      .send({ styleCodeId: styleRes.body.id, receivedQty: 30, source: 'transfer' })
      .expect(httpStatus.CREATED);
    await api.patch(`/v1/whm/inward-receives/${inwardRes.body.id}`).set(auth).send({ status: 'accepted' }).expect(httpStatus.OK);

    const clientRes = await api
      .post('/v1/whm/warehouse-clients')
      .set(auth)
      .send({ code: 'BUY-1', name: 'Buyer', type: 'buyer' })
      .expect(httpStatus.CREATED);

    const rejected = await api
      .post('/v1/whm/warehouse-orders')
      .set(auth)
      .send({ clientId: clientRes.body.id, lines: [{ styleCodeId: styleRes.body.id, quantity: 31 }] });

    expect(rejected.status).toBe(httpStatus.BAD_REQUEST);
    const stock = await stockOf(styleRes.body.styleCode);
    expect(stock.blockedQuantity).toBe(0);
    expect(stock.totalQuantity).toBe(30);
  },
  60000
);
});
