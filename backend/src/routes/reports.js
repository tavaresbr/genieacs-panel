import express from 'express';
import ReportsController from '../controllers/reportsController.js';
import { authenticateToken, requirePermission } from '../middleware/auth.js';
import { reportSendLimiter } from '../middleware/rateLimit.js';

const router = express.Router();

// Só leitura. Listam assinantes e valores: capacidade própria, `reports.read`.
// A guarda vai escrita em cada rota, e não num `router.use`, porque o inventário
// de rotas (`route-coverage.test.js`) só enxerga o que está na linha da rota.
const guard = [authenticateToken, requirePermission('reports.read')];

router.get('/', ...guard, ReportsController.catalog);
router.get('/delinquency', ...guard, ReportsController.delinquency);
router.get('/customers', ...guard, ReportsController.customers);
router.get('/weak-signal', ...guard, ReportsController.weakSignal);
router.get('/offline', ...guard, ReportsController.offline);
router.get('/models', ...guard, ReportsController.models);
router.get('/swaps', ...guard, ReportsController.swaps);
router.get('/no-device', ...guard, ReportsController.noDevice);
router.get('/churn', ...guard, ReportsController.churn);
router.get('/outages', ...guard, ReportsController.outages);
router.get('/schedules', ...guard, ReportsController.schedules);
router.post('/schedules', ...guard, ReportsController.createSchedule);
router.patch('/schedules/:id', ...guard, ReportsController.updateSchedule);
router.delete('/schedules/:id', ...guard, ReportsController.deleteSchedule);
router.post('/schedules/:id/send', ...guard, reportSendLimiter, ReportsController.sendSchedule);
router.get('/receipts', ...guard, ReportsController.receipts);
router.get('/forecast', ...guard, ReportsController.forecast);
router.get('/dunning', ...guard, ReportsController.dunning);
router.get('/satisfaction', ...guard, ReportsController.satisfaction);

export default router;
