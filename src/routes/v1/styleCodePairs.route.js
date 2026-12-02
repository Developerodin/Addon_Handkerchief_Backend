import express from 'express';
import validate from '../../middlewares/validate.js';
import auth from '../../middlewares/auth.js';
import { requireCrud, requireAnyCrud, itemsReferenceRead } from '../../middlewares/requireCrud.js';
import * as styleCodePairsValidation from '../../validations/styleCodePairs.validation.js';
import * as styleCodePairsController from '../../controllers/styleCodePairs.controller.js';

const router = express.Router();
const MODULE = 'Catalog.Style codes';

router
  .route('/')
  .post(
    auth(),
    requireCrud(MODULE, 'create'),
    validate(styleCodePairsValidation.createStyleCodePairs),
    styleCodePairsController.createStyleCodePairs
  )
  .get(
    auth(),
    itemsReferenceRead(MODULE),
    validate(styleCodePairsValidation.getStyleCodePairsList),
    styleCodePairsController.getStyleCodePairsList
  );

router
  .route('/bulk-import')
  .post(
    auth(),
    requireAnyCrud(MODULE, ['create', 'update']),
    validate(styleCodePairsValidation.bulkImportStyleCodePairs),
    styleCodePairsController.bulkImportStyleCodePairs
  );

router
  .route('/bulk-import-bom')
  .post(
    auth(),
    requireAnyCrud(MODULE, ['create', 'update']),
    validate(styleCodePairsValidation.bulkImportBom),
    styleCodePairsController.bulkImportBom
  );

router
  .route('/:styleCodePairsId')
  .get(
    auth(),
    itemsReferenceRead(MODULE),
    validate(styleCodePairsValidation.getStyleCodePairs),
    styleCodePairsController.getStyleCodePairs
  )
  .patch(
    auth(),
    requireCrud(MODULE, 'update'),
    validate(styleCodePairsValidation.updateStyleCodePairs),
    styleCodePairsController.updateStyleCodePairs
  )
  .delete(
    auth(),
    requireCrud(MODULE, 'delete'),
    validate(styleCodePairsValidation.deleteStyleCodePairs),
    styleCodePairsController.deleteStyleCodePairs
  );

export default router;
