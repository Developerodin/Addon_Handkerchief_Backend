import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import StyleCode from '../../models/styleCode.model.js';
import StyleCodeCombo from '../../models/styleCodeCombo.model.js';

/**
 * Copy the handkerchief fields we store on an order line.
 * @param {import('mongoose').Document} style
 * @param {number} quantity
 */
const lineFromStyle = (style, quantity) => ({
  styleCodeId: style._id,
  styleCode: style.styleCode,
  eanCode: style.eanCode || '',
  brand: style.brand || '',
  pack: style.pack || '',
  mrp: Number(style.mrp || 0),
  quantity,
});

/**
 * Turn request lines and an optional combo into style-code lines.
 * A combo expands into its components. No combo row is stored.
 * @param {{ lines?: object[], comboCode?: string, comboQuantity?: number }} body
 * @returns {Promise<object[]>}
 */
export const resolveOrderLines = async (body) => {
  const merged = new Map();
  const add = (line) => {
    const key = String(line.styleCodeId);
    const existing = merged.get(key);
    if (existing) existing.quantity += line.quantity;
    else merged.set(key, { ...line });
  };

  for (const row of body.lines || []) {
    const style = await StyleCode.findById(row.styleCodeId);
    if (!style) throw new ApiError(httpStatus.BAD_REQUEST, 'Style code not found');
    add(lineFromStyle(style, Number(row.quantity)));
  }

  if (body.comboCode) {
    const combo = await StyleCodeCombo.findOne({ comboCode: body.comboCode }).populate('components.styleCode');
    if (!combo) throw new ApiError(httpStatus.BAD_REQUEST, 'Style code combo not found');
    const times = Number(body.comboQuantity || 1);
    for (const component of combo.components || []) {
      const style = component.styleCode;
      if (!style?.styleCode) throw new ApiError(httpStatus.BAD_REQUEST, 'Combo component is missing a style code');
      add(lineFromStyle(style, Number(component.quantity || 1) * times));
    }
  }

  const lines = [...merged.values()];
  if (!lines.length) throw new ApiError(httpStatus.BAD_REQUEST, 'Order needs at least one style code');
  return lines;
};
