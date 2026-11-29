import express from 'express';
import ModuleController from '../controllers/moduleController.js';
import { authenticateToken, requirePermission } from '../middleware/auth.js';

const router = express.Router();

router.get('/', authenticateToken, requirePermission('settings.read'), ModuleController.list);
router.put('/:code', authenticateToken, requirePermission('settings.write'), ModuleController.setEnabled);

export default router;
