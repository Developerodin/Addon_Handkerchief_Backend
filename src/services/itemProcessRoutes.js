import Process from '../models/process.model.js';

const PREFIX = [
  'vertical cutting',
  'selvage cutting',
  'half moon cutting',
  'vertical hemming',
  'single piece cutting',
  'floor checks',
  'horizontal hemming',
  'inline checking',
  'thread cutting',
  'final qc',
];

const TAIL = {
  normal: ['ironing', 'final checking'],
  embroidery: ['embroidery', 'thread cutting after embroidery', 'ironing', 'final checking'],
  sticker: ['ironing', 'sticker', 'final checking'],
};

const KNOWN = new Set([...PREFIX, 'ironing', 'embroidery', 'thread cutting after embroidery', 'sticker', 'final checking']);

/**
 * Normalizes a production type onto a floor route.
 * @param {string | undefined} productionType
 * @returns {'normal' | 'embroidery' | 'sticker'}
 */
export const itemProcessRoute = (productionType) => {
  const value = String(productionType || '').trim().toLowerCase();
  if (value === 'embroidery' || value === 'sticker') return value;
  return 'normal';
};

/**
 * Lower-cased process name.
 * @param {object} process
 * @returns {string}
 */
const processKey = (process) => String(process?.name || '').trim().toLowerCase();

/**
 * Builds the default process sequence for a production type from the process master.
 * Final checking is always last.
 * @param {object[]} masters
 * @param {string | undefined} productionType
 * @returns {object[]} Ordered process master documents
 */
export const orderedProcessesForType = (masters, productionType) => {
  const route = itemProcessRoute(productionType);
  const active = (masters || [])
    .filter((process) => process && process.status !== 'inactive' && processKey(process))
    .sort((left, right) => (Number(left.sortOrder) || 0) - (Number(right.sortOrder) || 0));
  const byName = new Map();
  active.forEach((process) => {
    const key = processKey(process);
    if (!byName.has(key)) byName.set(key, process);
  });
  const prefix = PREFIX.map((name) => byName.get(name)).filter(Boolean);
  const extras = active.filter((process) => !KNOWN.has(processKey(process)));
  const tail = TAIL[route].map((name) => byName.get(name)).filter(Boolean);
  const finalChecking = tail.filter((process) => processKey(process) === 'final checking');
  const beforeFinal = tail.filter((process) => processKey(process) !== 'final checking');
  return [...prefix, ...beforeFinal, ...extras, ...finalChecking];
};

/**
 * Process ids for a production type.
 * @param {object[]} masters
 * @param {string | undefined} productionType
 * @returns {{ processId: string }[]}
 */
export const defaultProcessRows = (masters, productionType) =>
  orderedProcessesForType(masters, productionType).map((process) => ({
    processId: String(process._id || process.id),
  }));

/**
 * Loads active process masters.
 * @returns {Promise<object[]>}
 */
export const loadProcessMasters = async () => Process.find({ status: { $ne: 'inactive' } }).lean();

/**
 * Reads a process id from an item process row.
 * @param {object} row
 * @returns {string}
 */
const rowProcessId = (row) => {
  const value = row?.processId || row?.process || row?._id || row?.id;
  if (!value) return '';
  if (typeof value === 'object') return String(value._id || value.id || '');
  return String(value).trim();
};

/**
 * True when two process lists contain the same ids in the same order.
 * @param {object[]} left
 * @param {object[]} right
 * @returns {boolean}
 */
export const sameProcessSequence = (left, right) => {
  const a = (left || []).map(rowProcessId).filter(Boolean);
  const b = (right || []).map(rowProcessId).filter(Boolean);
  return a.length === b.length && a.every((id, index) => id === b[index]);
};

/**
 * Chooses the process list to store for an item.
 * A production-type change rebuilds the route for the new type unless the same request also customized the processes.
 * @param {object} input
 * @param {object[]} input.masters
 * @param {string | undefined} input.productionType
 * @param {object[] | undefined} input.incoming
 * @param {object[] | undefined} input.existing
 * @param {string | undefined} input.previousType
 * @param {boolean} input.isCreate
 * @returns {object[] | undefined} Processes to store, or undefined to leave existing processes
 */
export const resolveItemProcesses = ({ masters, productionType, incoming, existing, previousType, isCreate }) => {
  const nextType = itemProcessRoute(productionType);
  const defaults = defaultProcessRows(masters, nextType);
  const incomingRows = Array.isArray(incoming) ? incoming.filter((row) => rowProcessId(row)) : undefined;
  if (isCreate) {
    return incomingRows && incomingRows.length ? incomingRows : defaults;
  }
  const previous = itemProcessRoute(previousType);
  const typeChanged = previous !== nextType;
  if (!incomingRows) {
    if (typeChanged || !(existing || []).length) return defaults;
    return undefined;
  }
  if (!incomingRows.length) {
    return typeChanged || !(existing || []).length ? defaults : incomingRows;
  }
  if (typeChanged) {
    const previousDefaults = defaultProcessRows(masters, previous);
    const unchangedFromExisting = sameProcessSequence(incomingRows, existing || []);
    const unchangedFromPreviousDefault = sameProcessSequence(incomingRows, previousDefaults);
    if (unchangedFromExisting || unchangedFromPreviousDefault) return defaults;
  }
  return incomingRows;
};
