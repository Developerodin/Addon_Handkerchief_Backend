import Machine from '../models/machine.model.js';
import Worker from '../models/worker.model.js';
import StorageRack from '../models/storageRack.model.js';
import ProductionRack from '../models/productionRack.model.js';
import Container from '../models/container.model.js';
import LabelTemplate from '../models/labelTemplate.model.js';
import DeviceRegistry from '../models/deviceRegistry.model.js';
import { createCatalogCrud } from '../utils/catalogCrud.js';

export const machineService = createCatalogCrud(Machine, {
  resourceName: 'Machine',
  uniqueField: 'code',
  populate: 'assignedSupervisor assignedOperator',
  extraUniqueFields: ['barcode'],
  searchFields: ['code', 'barcode', 'machineType', 'makeModel', 'department', 'floor', 'maintenanceNotes'],
});

export const workerService = createCatalogCrud(Worker, {
  resourceName: 'Worker',
  uniqueField: 'employeeCode',
  populate: 'supervisor',
  searchFields: ['name', 'employeeCode', 'department', 'skill', 'shift', 'contactNumber', 'barcode'],
});

export const storageRackService = createCatalogCrud(StorageRack, {
  resourceName: 'Storage rack',
  uniqueField: 'code',
  searchFields: ['code', 'name', 'floor', 'zone', 'stockType', 'barcode'],
});

export const productionRackService = createCatalogCrud(ProductionRack, {
  resourceName: 'Production rack',
  uniqueField: 'code',
  searchFields: ['code', 'name', 'floor', 'zone', 'stockType', 'barcode'],
});

const containerCrud = createCatalogCrud(Container, {
  resourceName: 'Container',
  uniqueField: 'code',
  extraUniqueFields: ['barcode'],
  searchFields: ['code', 'name', 'type', 'barcode', 'department', 'floor'],
});

/** Create without requiring code/name — model assigns auto name + id barcode. */
export const containerService = {
  ...containerCrud,
  create: async (body) => {
    const payload = { ...body };
    delete payload.code;
    delete payload.name;
    delete payload.barcode;
    return containerCrud.create(payload);
  },
};

export const labelTemplateService = createCatalogCrud(LabelTemplate, {
  resourceName: 'Label template',
  populate: 'printerDevice',
  searchFields: ['name', 'labelType', 'size', 'barcodeScheme'],
});

export const deviceRegistryService = createCatalogCrud(DeviceRegistry, {
  resourceName: 'Device',
  searchFields: ['name', 'deviceType', 'model', 'location', 'labelSize', 'scannerType'],
});
