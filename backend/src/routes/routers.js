import express from 'express';
import RouterController from '../controllers/routerController.js';
import { authenticateToken, requirePermission } from '../middleware/auth.js';

const router = express.Router();

const read = [authenticateToken, requirePermission('routers.read')];
const act = [authenticateToken, requirePermission('routers.act')];
const config = [authenticateToken, requirePermission('routers.config')];

router.get('/', ...read, RouterController.list);
router.post('/', ...config, RouterController.create);
// Teste de um cadastro ainda não salvo. Antes de `/:id` para não virar um id.
router.post('/test', ...config, RouterController.test);
// Suspensão automática por inadimplência. Antes de `/:id` para não virar um id.
router.get('/autosuspend', ...config, RouterController.autoSuspendStatus);
router.put('/autosuspend', ...config, RouterController.autoSuspendSave);
router.post('/autosuspend/preview', ...config, RouterController.autoSuspendPreview);
router.post('/autosuspend/run', ...config, RouterController.autoSuspendRun);
router.post('/autosuspend/release', ...config, RouterController.autoSuspendRelease);
router.get('/:id', ...read, RouterController.get);
router.put('/:id', ...config, RouterController.update);
router.delete('/:id', ...config, RouterController.remove);
router.post('/:id/test', ...config, RouterController.test);

router.get('/:id/clients', ...read, RouterController.clients);
// Criar credencial e trocar plano (velocidade) é de quem configura, não do plantão.
router.post('/:id/clients', ...config, RouterController.createClient);
router.post('/:id/clients/bulk', ...act, RouterController.bulk);
router.post('/:id/clients/:secretId/disabled', ...act, RouterController.setDisabled);
router.post('/:id/clients/:secretId/kick', ...act, RouterController.kick);
router.put('/:id/clients/:secretId/profile', ...config, RouterController.setProfile);
// Apagar o cliente da RB não tem volta: é de quem configura, não do plantão.
router.delete('/:id/clients/:secretId', ...config, RouterController.removeClient);

export default router;
