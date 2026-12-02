/** Client kinds for finished-goods orders. Socks store profiles are not used. */
export const WHM_CLIENT_TYPES = ['buyer', 'holding', 'internal'];

export const WHM_ORDER_STATUSES = ['draft', 'pending', 'in-progress', 'packed', 'dispatched', 'cancelled'];

export const WHM_FLOW = {
  ORDER_CREATED: 'order-created',
  PICKING: 'picking',
  PICKING_DONE: 'picking-done',
  BARCODE_IN_PROGRESS: 'barcode-in-progress',
  PACKING_DONE: 'packing-done',
  SENT_TO_SCANNING: 'sent-to-scanning',
  SCANNING_IN_PROGRESS: 'scanning-in-progress',
  SCANNING_DONE: 'scanning-done',
  SENT_TO_BILLING: 'sent-to-billing',
  BILLED: 'billed',
  READY_TO_DISPATCH: 'ready-to-dispatch',
  DISPATCHED: 'dispatched',
  PARTIAL_DISPATCHED: 'partial-dispatched',
  READY_FOR_PICKUP: 'ready-for-pickup',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled',
};

export const WHM_FLOW_STATUSES = Object.values(WHM_FLOW);

export const WHM_INWARD_STATUSES = ['pending', 'accepted', 'rejected', 'onhold'];

export const WHM_INWARD_SOURCES = ['production', 'transfer'];

export const WHM_RETURN_DISPOSITIONS = ['restock', 'damaged'];

/**
 * Coarse list status for a flow stage.
 * @param {string} flowStatus
 * @returns {string}
 */
export const coarseStatusForFlow = (flowStatus) => {
  if (flowStatus === WHM_FLOW.CANCELLED) return 'cancelled';
  if (flowStatus === WHM_FLOW.ORDER_CREATED) return 'pending';
  if (
    flowStatus === WHM_FLOW.DISPATCHED ||
    flowStatus === WHM_FLOW.PARTIAL_DISPATCHED ||
    flowStatus === WHM_FLOW.DELIVERED ||
    flowStatus === WHM_FLOW.READY_FOR_PICKUP
  ) {
    return 'dispatched';
  }
  if (
    flowStatus === WHM_FLOW.PACKING_DONE ||
    flowStatus === WHM_FLOW.SENT_TO_SCANNING ||
    flowStatus === WHM_FLOW.SCANNING_IN_PROGRESS ||
    flowStatus === WHM_FLOW.SCANNING_DONE ||
    flowStatus === WHM_FLOW.SENT_TO_BILLING ||
    flowStatus === WHM_FLOW.BILLED ||
    flowStatus === WHM_FLOW.READY_TO_DISPATCH
  ) {
    return 'packed';
  }
  return 'in-progress';
};
