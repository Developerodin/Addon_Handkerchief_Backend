import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import RawMaterial from '../../models/rawMaterial.model.js';
import { WhmPackagingBalance, WhmRequisition } from '../../models/whm/whmPackaging.model.js';
import { nextNumber } from './sequence.js';

/**
 * Priority from how far on-hand sits under the minimum.
 * @param {number} onHand
 * @param {number} minimum
 */
const priorityFor = (onHand, minimum) => {
  if (minimum <= 0) return 'low';
  if (onHand <= minimum * 0.25) return 'urgent';
  if (onHand <= minimum * 0.6) return 'medium';
  return 'low';
};

/**
 * Packaging materials whose WHM on-hand is under minimum stock.
 * On-hand starts at 0 until a balance is saved. This does not read fabric stock.
 */
export const listShortMaterials = async () => {
  const materials = await RawMaterial.find({ status: 'active' }).lean();
  const balances = await WhmPackagingBalance.find({
    rawMaterialId: { $in: materials.map((row) => row._id) },
  }).lean();
  const onHandById = new Map(balances.map((row) => [String(row.rawMaterialId), Number(row.onHand || 0)]));
  const open = await WhmRequisition.find({ workflowStage: { $ne: 'dismissed' } }).lean();
  const stageByMaterial = new Map(open.map((row) => [String(row.rawMaterialId), row]));

  return materials
    .map((material) => {
      const onHand = onHandById.get(String(material._id)) ?? 0;
      const minimum = Number(material.minimumStock || 0);
      const existing = stageByMaterial.get(String(material._id));
      return {
        id: String(material._id),
        rawMaterialId: String(material._id),
        materialName: material.name,
        qty: existing?.qty || Math.max(minimum - onHand, 0) || 1,
        liveInventory: onHand,
        draftPoQuantity: existing?.workflowStage === 'order_created' ? existing.qty : null,
        minimumStock: minimum,
        priority: existing?.priority || priorityFor(onHand, minimum),
        workflowStage: existing?.workflowStage || 'in_requisition',
        requisitionNumber: existing?.requisitionNumber || '',
        lastUpdated: existing?.updatedAt || new Date(),
        short: onHand < minimum,
      };
    })
    .filter((row) => row.short || row.workflowStage !== 'in_requisition');
};

/**
 * Set the WHM on-hand for a packaging material.
 * @param {string} rawMaterialId
 * @param {number} onHand
 */
export const setBalance = async (rawMaterialId, onHand) => {
  const material = await RawMaterial.findById(rawMaterialId);
  if (!material) throw new ApiError(httpStatus.BAD_REQUEST, 'Packaging material not found');
  return WhmPackagingBalance.findOneAndUpdate(
    { rawMaterialId },
    { onHand },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
};

/**
 * Mark the selected materials as ordered. Does not create a fabric purchase order.
 * @param {string[]} rawMaterialIds
 */
export const createPackagingOrder = async (rawMaterialIds) => {
  const rows = await listShortMaterials();
  const selected = rows.filter((row) => rawMaterialIds.includes(row.rawMaterialId));
  if (!selected.length) throw new ApiError(httpStatus.BAD_REQUEST, 'Select at least one short material');
  const year = new Date().getFullYear();
  const requisitionNumber = await nextNumber(WhmRequisition, 'requisitionNumber', `PKG-${year}-`, 4);
  const saved = [];
  for (const row of selected) {
    const doc = await WhmRequisition.findOneAndUpdate(
      { rawMaterialId: row.rawMaterialId, workflowStage: { $ne: 'dismissed' } },
      {
        requisitionNumber,
        rawMaterialId: row.rawMaterialId,
        materialName: row.materialName,
        qty: row.qty || 1,
        liveInventory: row.liveInventory,
        minimumStock: row.minimumStock,
        priority: row.priority,
        workflowStage: 'order_created',
      },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    saved.push(doc);
  }
  return { requisitionNumber, rows: saved };
};

/**
 * Move a packaging row between requisition stages. Does not open a fabric PO.
 * @param {string} rawMaterialId
 * @param {string} workflowStage
 */
export const updateStage = async (rawMaterialId, workflowStage) => {
  const rows = await listShortMaterials();
  const row = rows.find((item) => item.rawMaterialId === String(rawMaterialId));
  if (!row) throw new ApiError(httpStatus.BAD_REQUEST, 'Material is not on the requisition list');
  return WhmRequisition.findOneAndUpdate(
    { rawMaterialId, workflowStage: { $ne: 'dismissed' } },
    {
      rawMaterialId,
      materialName: row.materialName,
      qty: row.qty || 1,
      liveInventory: row.liveInventory,
      minimumStock: row.minimumStock,
      priority: row.priority,
      workflowStage,
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
};
