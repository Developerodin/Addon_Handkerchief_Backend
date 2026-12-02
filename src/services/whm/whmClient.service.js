import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import WhmClient from '../../models/whm/whmClient.model.js';

/**
 * @param {object} body
 */
export const createClient = (body) => WhmClient.create(body);

/**
 * @param {object} filter
 * @param {object} options
 */
export const queryClients = (filter, options) => WhmClient.paginate(filter, options);

/**
 * @param {string} id
 */
export const getClient = async (id) => {
  const client = await WhmClient.findById(id);
  if (!client) throw new ApiError(httpStatus.NOT_FOUND, 'Client not found');
  return client;
};

/**
 * @param {string} id
 * @param {object} body
 */
export const updateClient = async (id, body) => {
  const client = await getClient(id);
  Object.assign(client, body);
  await client.save();
  return client;
};
