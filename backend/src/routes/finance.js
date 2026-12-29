import express from 'express';
import FinanceController from '../controllers/financeController.js';
import { authenticateToken, requirePermission } from '../middleware/auth.js';

const router = express.Router();

// O financeiro do provedor: capacidade própria, `finance.manage`.
// A guarda vai escrita em cada rota, e não num `router.use`, porque o inventário
// de rotas (`route-coverage.test.js`) só enxerga o que está na linha da rota.
const guard = [authenticateToken, requirePermission('finance.manage')];

router.get('/', ...guard, FinanceController.options);
router.get('/payables', ...guard, FinanceController.listPayables);
router.post('/payables', ...guard, FinanceController.createPayable);
router.patch('/payables/:id', ...guard, FinanceController.updatePayable);
router.delete('/payables/:id', ...guard, FinanceController.removePayable);
router.post('/payables/:id/pay', ...guard, FinanceController.payPayable);
router.post('/payables/:id/unpay', ...guard, FinanceController.unpayPayable);
router.get('/payables/:id/attachment', ...guard, FinanceController.payableAttachment);
router.post('/payables/:id/attachment', ...guard, FinanceController.attachPayable);
router.delete('/payables/:id/attachment', ...guard, FinanceController.detachPayable);

export default router;
