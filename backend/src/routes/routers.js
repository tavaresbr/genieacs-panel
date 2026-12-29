import express from 'express';
import RouterController from '../controllers/routerController.js';
import { authenticateToken, requirePermission } from '../middleware/auth.js';
import { routerOutboundLimiter as outbound } from '../middleware/rateLimit.js';

const router = express.Router();

const read = [authenticateToken, requirePermission('routers.read')];
const act = [authenticateToken, requirePermission('routers.act')];
const config = [authenticateToken, requirePermission('routers.config')];

router.get('/', ...read, outbound, RouterController.list);
router.post('/', ...config, RouterController.create);
// Teste de um cadastro ainda não salvo. Antes de `/:id` para não virar um id.
router.post('/test', ...config, outbound, RouterController.test);
// Suspensão automática por inadimplência. Antes de `/:id` para não virar um id.
router.get('/autosuspend', ...config, RouterController.autoSuspendStatus);
router.put('/autosuspend', ...config, RouterController.autoSuspendSave);
router.post('/autosuspend/preview', ...config, outbound, RouterController.autoSuspendPreview);
router.post('/autosuspend/run', ...config, outbound, RouterController.autoSuspendRun);
router.post('/autosuspend/release', ...config, RouterController.autoSuspendRelease);
// O agente do provedor (para RB em rede privada). Antes de `/:id`.
router.get('/agent', ...config, RouterController.agentStatus);
// A chave é a mesma do agente do GenieACS (`settings.write` em /settings/genieacs-connection/agent-token):
// quem a gera/rotaciona derruba o agente e passa a receber a credencial das RBs, então exige as duas.
router.post('/agent/token', ...config, requirePermission('settings.write'), RouterController.agentToken);
// O túnel WireGuard do painel (RB que disca para o servidor). Antes de `/:id`.
router.get('/tunnel', ...config, RouterController.tunnelInfo);
router.get('/:id', ...read, RouterController.get);
router.put('/:id', ...config, RouterController.update);
router.delete('/:id', ...config, RouterController.remove);
router.post('/:id/test', ...config, outbound, RouterController.test);
// Par de chaves novo para a RB no túnel; a chave privada sai só nesta resposta.
router.post('/:id/tunnel/rekey', ...config, RouterController.tunnelRekey);

router.get('/:id/clients', ...read, outbound, RouterController.clients);
// Criar credencial e trocar plano (velocidade) é de quem configura, não do plantão.
router.post('/:id/clients', ...config, RouterController.createClient);
router.post('/:id/clients/bulk', ...act, RouterController.bulk);
router.post('/:id/clients/:secretId/disabled', ...act, RouterController.setDisabled);
router.post('/:id/clients/:secretId/kick', ...act, RouterController.kick);
router.put('/:id/clients/:secretId/profile', ...config, RouterController.setProfile);
router.put('/:id/clients/:secretId/comment', ...config, RouterController.setComment);
// Apagar o cliente da RB não tem volta: é de quem configura, não do plantão.
router.delete('/:id/clients/:secretId', ...config, RouterController.removeClient);

export default router;
