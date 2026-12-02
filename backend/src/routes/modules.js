import express from 'express';
import ModuleController from '../controllers/moduleController.js';
import { authenticateToken, requirePermission } from '../middleware/auth.js';

const router = express.Router();

// Todos os logados leem: o menu de cada pessoa depende dela. O que é de cobrança só sai para quem lê as configurações.
router.get('/', authenticateToken, ModuleController.list);
router.put('/access', authenticateToken, requirePermission('operators.manage'), ModuleController.setAccess);
router.put('/me', authenticateToken, ModuleController.setHidden);
router.put('/', authenticateToken, requirePermission('settings.write'), ModuleController.setEnabled);

export default router;
