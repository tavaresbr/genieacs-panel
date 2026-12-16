import express from 'express';
import ReportsController from '../controllers/reportsController.js';
import { authenticateToken, requirePermission } from '../middleware/auth.js';

const router = express.Router();

// Só leitura. Listam assinantes e valores: capacidade própria, ver `reports.read`.
router.use(authenticateToken, requirePermission('reports.read'));
router.get('/', ReportsController.catalog);
router.get('/delinquency', ReportsController.delinquency);
router.get('/customers', ReportsController.customers);
router.get('/weak-signal', ReportsController.weakSignal);

export default router;
