import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import WhmInvoice from '../../models/whm/whmInvoice.model.js';
import WhmReturn from '../../models/whm/whmReturn.model.js';
import StyleCode from '../../models/styleCode.model.js';
import { nextNumber } from './sequence.js';
import { applyDamaged, applyTotalDelta } from './whmStock.service.js';

/**
 * Open a return from an issued invoice. Quantities cannot pass the billed qty.
 * @param {{ invoiceId: string, items: { styleCode: string, quantity: number, disposition: string }[], remarks?: string }} body
 */
export const createReturn = async (body) => {
  const invoice = await WhmInvoice.findById(body.invoiceId);
  if (!invoice || invoice.status !== 'issued') throw new ApiError(httpStatus.BAD_REQUEST, 'Invoice not found');
  const billed = new Map(invoice.items.map((item) => [item.styleCode, Number(item.quantity)]));
  for (const item of body.items) {
    const max = billed.get(item.styleCode);
    if (max == null) throw new ApiError(httpStatus.BAD_REQUEST, `${item.styleCode} is not on the invoice`);
    if (Number(item.quantity) > max) {
      throw new ApiError(httpStatus.BAD_REQUEST, `Return qty for ${item.styleCode} is above the billed qty`);
    }
  }
  const year = new Date().getFullYear();
  return WhmReturn.create({
    returnNumber: await nextNumber(WhmReturn, 'returnNumber', `WR-${year}-`, 5),
    invoiceId: invoice._id,
    orderId: invoice.orderId,
    items: body.items,
    remarks: body.remarks || '',
  });
};

/**
 * Apply restock or damaged once.
 * @param {string} id
 */
export const verifyReturn = async (id) => {
  const doc = await WhmReturn.findById(id);
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Return not found');
  if (doc.status === 'verified') throw new ApiError(httpStatus.BAD_REQUEST, 'Return is already verified');
  for (const item of doc.items) {
    const style = await StyleCode.findOne({ styleCode: item.styleCode });
    if (item.disposition === 'restock') {
      await applyTotalDelta({
        styleCodeId: style?._id,
        styleCode: item.styleCode,
        eanCode: style?.eanCode || '',
        brand: style?.brand || '',
        pack: style?.pack || '',
        mrp: style?.mrp || 0,
        delta: Number(item.quantity),
        action: 'return_restock',
        message: `Return ${doc.returnNumber} restock +${item.quantity}`,
        meta: { returnId: String(doc._id) },
      });
    } else {
      await applyDamaged({
        styleCode: item.styleCode,
        qty: Number(item.quantity),
        meta: { returnId: String(doc._id) },
      });
    }
  }
  doc.status = 'verified';
  await doc.save();
  return doc;
};

/**
 * @param {object} filter
 * @param {object} options
 */
export const queryReturns = (filter, options) => WhmReturn.paginate(filter, options);
