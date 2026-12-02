/**
 * Next document number for a prefix and year, using the highest existing suffix.
 * @param {import('mongoose').Model} Model
 * @param {string} field
 * @param {string} prefix - includes the year, e.g. WO-2026-
 * @param {number} width
 * @returns {Promise<string>}
 */
export async function nextNumber(Model, field, prefix, width) {
  const last = await Model.findOne({ [field]: new RegExp(`^${prefix}`) })
    .sort({ [field]: -1 })
    .select(field)
    .lean();
  const current = last ? String(last[field]) : '';
  const match = current.match(/(\d+)$/);
  const seq = match ? parseInt(match[1], 10) + 1 : 1;
  return `${prefix}${String(seq).padStart(width, '0')}`;
}
