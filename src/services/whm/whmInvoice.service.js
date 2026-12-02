import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import WhmOrder from '../../models/whm/whmOrder.model.js';
import WhmInvoice from '../../models/whm/whmInvoice.model.js';
import WhmScanSession from '../../models/whm/whmScan.model.js';
import { WHM_FLOW } from '../../models/whm/constants.js';
import { nextNumber } from './sequence.js';
import { transitionOrder } from './whmFlow.service.js';

/**
 * Bill the completed scan. Rate defaults to the style MRP on the order line.
 * @param {string} orderId
 * @param {{ rates?: { styleCode: string, rate: number }[], remarks?: string }} body
 */
export const createInvoiceFromOrder = async (orderId, body = {}) => {
  const order = await WhmOrder.findById(orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse order not found');
  if (order.flowStatus !== WHM_FLOW.SENT_TO_BILLING) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Order must be sent-to-billing (current ${order.flowStatus})`);
  }
  const existing = await WhmInvoice.findOne({ orderId, status: 'issued' });
  if (existing) throw new ApiError(httpStatus.BAD_REQUEST, `Invoice ${existing.invoiceNumber} already exists`);

  const session = await WhmScanSession.findOne({ orderId, status: 'completed' }).sort({ completedAt: -1 });
  if (!session) throw new ApiError(httpStatus.BAD_REQUEST, 'No completed scan session');

  const rateByStyle = new Map((body.rates || []).map((row) => [row.styleCode, Number(row.rate)]));
  const mrpByStyle = new Map(order.lines.map((line) => [line.styleCode, Number(line.mrp || 0)]));
  const items = session.items
    .filter((item) => Number(item.scannedQty) > 0)
    .map((item) => {
      const quantity = Number(item.scannedQty);
      const rate = rateByStyle.has(item.styleCode) ? rateByStyle.get(item.styleCode) : mrpByStyle.get(item.styleCode) || 0;
      return {
        styleCode: item.styleCode,
        eanCode: item.eanCode,
        brand: item.brand,
        pack: item.pack,
        quantity,
        rate,
        amount: rate * quantity,
      };
    });
  if (!items.length) throw new ApiError(httpStatus.BAD_REQUEST, 'Scan session has no quantity to bill');

  const year = new Date().getFullYear();
  const invoice = await WhmInvoice.create({
    invoiceNumber: await nextNumber(WhmInvoice, 'invoiceNumber', `WH-INV-${year}-`, 5),
    orderId: order._id,
    orderNumber: order.orderNumber,
    clientName: order.clientName,
    items,
    remarks: body.remarks || '',
  });
  order.invoiceId = invoice._id;
  await order.save();
  await transitionOrder(orderId, WHM_FLOW.BILLED, null, { remarks: invoice.invoiceNumber }, { viaInvoice: true, system: true });
  return invoice;
};

/**
 * @param {string} id
 */
export const getInvoice = async (id) => {
  const invoice = await WhmInvoice.findById(id);
  if (!invoice) throw new ApiError(httpStatus.NOT_FOUND, 'Invoice not found');
  return invoice;
};

/**
 * @param {object} filter
 * @param {object} options
 */
export const queryInvoices = (filter, options) => WhmInvoice.paginate(filter, options);
