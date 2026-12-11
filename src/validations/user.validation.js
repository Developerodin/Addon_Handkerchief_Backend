import Joi from 'joi';
import { password, objectId } from './custom.validation.js';

const crudSchema = Joi.object().keys({
  create: Joi.boolean().required(),
  read: Joi.boolean().required(),
  update: Joi.boolean().required(),
  delete: Joi.boolean().required(),
});

const helpSupportSchema = Joi.object().keys({
  enabled: Joi.boolean().required(),
  Files: crudSchema,
  Tasks: crudSchema,
  Tickets: crudSchema,
});

const navigationSchema = Joi.object().keys({
  Dashboard: crudSchema,
  Catalog: Joi.object()
    .keys({
      Items: crudSchema,
      Category: crudSchema,
      'Style codes': crudSchema,
      'Fabric master': crudSchema,
      'Fabric Type': crudSchema,
      'Fabric Color': crudSchema,
      'Fabric Quality': crudSchema,
      'Fabric Yarn': crudSchema,
      'Fabric Count': crudSchema,
      'Fabric Measurement': crudSchema,
      'Fabric Suppliers': crudSchema,
      'Thread Catalog': crudSchema,
      'Thread Suppliers': crudSchema,
      'Packaging materials': crudSchema,
      'Process Master': crudSchema,
      'Attributes Master': crudSchema,
      // Legacy keys accepted then migrated in service
      Categories: crudSchema,
      'Style Codes': crudSchema,
      'Raw Material': crudSchema,
      Processes: crudSchema,
      Attributes: crudSchema,
    })
    .unknown(true),
  Users: crudSchema,
  'Revision review': crudSchema,
  Sync: crudSchema,
  'Store / Purchase orders': crudSchema,
  'Store / Receipt': crudSchema,
  'Store / Racks and issue': crudSchema,
  'Production / Orders': crudSchema,
  'Production / Floor': crudSchema,
  'Production / Roll validity': crudSchema,
  'Production / Vertical cutting': crudSchema,
  'Production / Cut': crudSchema,
  'Production / Selvage cutting': crudSchema,
  'Production / Selvage': crudSchema,
  'Production / Half moon cutting': crudSchema,
  'Production / Half moon': crudSchema,
  'Production / Vertical hemming': crudSchema,
  'Production / Vertical hem': crudSchema,
  'Production / Single piece cutting': crudSchema,
  'Production / Bundle': crudSchema,
  'Production / Horizontal hemming': crudSchema,
  'Production / Horizontal hem': crudSchema,
  'Production / Inline checking': crudSchema,
  'Production / Thread cutting': crudSchema,
  'Production / Thread cut': crudSchema,
  'Production / Move to ground': crudSchema,
  'Production / Ironing': crudSchema,
  'Production / Iron': crudSchema,
  'Production / Route split': crudSchema,
  'Production / Embroidery': crudSchema,
  'Production / Sticker': crudSchema,
  'Production / Thread cutting after embroidery': crudSchema,
  'Production / Ironing after route': crudSchema,
  'Quality / Fabric QC': crudSchema,
  'Quality / Floor checks': crudSchema,
  'Quality / Final QC': crudSchema,
  'Quality / Final checking': crudSchema,
  'Quality / Grades': crudSchema,
  'Packing & Dispatch / Packing': crudSchema,
  'Packing & Dispatch / Boxes': crudSchema,
  'Packing & Dispatch / Dispatch': crudSchema,
  'Warehouse / Packing': crudSchema,
  'Warehouse / Boxes': crudSchema,
  'Warehouse / Orders': crudSchema,
  'Warehouse / Dispatch': crudSchema,
  'Accounts / Invoices': crudSchema,
  Reports: crudSchema,
  'Fabric / Purchase orders': crudSchema,
  'Fabric / Requisitions': crudSchema,
  'Fabric / Drafts': crudSchema,
  'Fabric / Receipts': crudSchema,
  'Fabric / GRN history': crudSchema,
  'Fabric / Vendor return': crudSchema,
  'Fabric / Return challan': crudSchema,
  'Fabric / Issue': crudSchema,
  'Fabric / Return': crudSchema,
  'Fabric / Storage': crudSchema,
  'Fabric / Live inventory': crudSchema,
  'Fabric / Stock report': crudSchema,
  'Fabric / PO analytics': crudSchema,
  'Fabric / Fabric analytics': crudSchema,
  'Fabric / Consumption report': crudSchema,
  'Fabric / Suppliers report': crudSchema,
  'WHM / Stock': crudSchema,
  'WHM / Inward': crudSchema,
  'WHM / Orders': crudSchema,
  'WHM / Requisitions': crudSchema,
  'WHM / Pick and pack': crudSchema,
  'WHM / Boxes': crudSchema,
  'WHM / Dispatch': crudSchema,
  'WHM / Billing': crudSchema,
  'WHM / Returns': crudSchema,
  'Help & Support': helpSupportSchema,
});

const createUser = {
  body: Joi.object().keys({
    email: Joi.string().required().email(),
    password: Joi.string().required().custom(password),
    name: Joi.string().required(),
    role: Joi.string().required().valid('user', 'accounts', 'admin', 'super_admin'),
    phoneNumber: Joi.string().allow('', null),
    profilePicture: Joi.string().allow('', null),
    navigation: navigationSchema,
  }),
};

const getUsers = {
  query: Joi.object().keys({
    name: Joi.string(),
    role: Joi.string(),
    search: Joi.string(),
    sortBy: Joi.string(),
    limit: Joi.number().integer(),
    page: Joi.number().integer(),
  }),
};

const getUser = {
  params: Joi.object().keys({
    userId: Joi.string().custom(objectId),
  }),
};

const updateUser = {
  params: Joi.object().keys({
    userId: Joi.required().custom(objectId),
  }),
  body: Joi.object()
    .keys({
      email: Joi.string().email(),
      password: Joi.string().custom(password),
      name: Joi.string(),
      role: Joi.string().valid('user', 'accounts', 'admin', 'super_admin'),
      phoneNumber: Joi.string().allow('', null),
      profilePicture: Joi.string().allow('', null),
      navigation: navigationSchema,
    })
    .min(1),
};

const updateUserNavigation = {
  params: Joi.object().keys({
    userId: Joi.required().custom(objectId),
  }),
  body: Joi.object().keys({
    navigation: navigationSchema.required(),
  }),
};

const deleteUser = {
  params: Joi.object().keys({
    userId: Joi.string().custom(objectId),
  }),
};

export { createUser, getUsers, getUser, updateUser, updateUserNavigation, deleteUser };
