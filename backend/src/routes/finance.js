import express from 'express';
import AsaasProviderController from '../controllers/asaasProviderController.js';
import FinanceController from '../controllers/financeController.js';
import { requireAddon } from '../middleware/addonGate.js';
import { authenticateToken, requirePermission } from '../middleware/auth.js';
import { requireModule } from '../middleware/moduleGate.js';
import { asaasAdminLimiter } from '../middleware/rateLimit.js';

const router = express.Router();

// O financeiro do provedor: capacidade própria, `finance.manage`.
// A guarda vai escrita em cada rota, e não num `router.use`, porque o inventário
// de rotas (`route-coverage.test.js`) só enxerga o que está na linha da rota.
const guard = [authenticateToken, requirePermission('finance.manage')];
// O que vai ao Asaas passa também pelas portas de `/api/asaas`.
const asaasGate = [requireModule('asaas'), requireAddon('asaas')];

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
router.get('/receivables', ...guard, FinanceController.listReceivables);
router.post('/receivables', ...guard, FinanceController.createReceivable);
router.post('/receivables/asaas/refresh', ...guard, ...asaasGate, requirePermission('asaas.config'), asaasAdminLimiter, AsaasProviderController.startImport);
router.post('/receivables/asaas/:chargeId/receive', ...guard, ...asaasGate, requirePermission('asaas.act'), asaasAdminLimiter, FinanceController.receiveAsaasCharge);
router.patch('/receivables/:id', ...guard, FinanceController.updateReceivable);
router.delete('/receivables/:id', ...guard, FinanceController.removeReceivable);
router.post('/receivables/:id/receive', ...guard, FinanceController.receiveReceivable);
router.post('/receivables/:id/unreceive', ...guard, FinanceController.unreceiveReceivable);

export default router;
