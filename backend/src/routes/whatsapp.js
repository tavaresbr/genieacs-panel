import express from 'express';
import WhatsAppController from '../controllers/whatsappController.js';
import { authenticateToken, requirePermission } from '../middleware/auth.js';
import { whatsappSendLimiter, whatsappSignupLimiter, whatsappTestLimiter } from '../middleware/rateLimit.js';
import { requireAddon } from '../middleware/addonGate.js';

const router = express.Router();

// A instância e o servidor Evolution são `whatsapp.config`: mudar por onde o
// provedor fala é decisão de quem administra. O que responde "está
// funcionando?" — a lista de números, o estado de um deles, a saúde da fila — é
// `whatsapp.read`, porque é a primeira coisa que o plantão olha quando o
// atendimento para, e mandar procurar um administrador às três da manhã para
// descobrir que a instância caiu não é política de acesso, é atraso.
router.get('/config', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.getConfig);
router.put('/config', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.updateConfig);
// A aba Chatbot: o que o atendimento automático diz e quando.
router.get('/bot-config', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.getBotConfig);
router.put('/bot-config', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.updateBotConfig);
// A IA (0127): atrás do add-on `ai` quando o catálogo o exige.
router.post('/bot-config/ai-test', authenticateToken, requirePermission('whatsapp.config'), requireAddon('ai'), whatsappSendLimiter, WhatsAppController.testBotAi);
router.post('/bot-config/ai-improve-message', authenticateToken, requirePermission('whatsapp.config'), requireAddon('ai'), whatsappSendLimiter, WhatsAppController.improveBotMessage);
// "Parar promoções": as palavras que o cliente manda e o que o painel responde.
router.get('/marketing-opt-out', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.getMarketingOptOutConfig);
router.put('/marketing-opt-out', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.updateMarketingOptOutConfig);
// O relatório do bot é leitura de quem atende, não de quem configura.
router.get('/bot-report', authenticateToken, requirePermission('whatsapp.read'), WhatsAppController.getBotReport);
// As vendas que a IA entregou à equipe e como terminaram.
router.get('/ai-usage', authenticateToken, requirePermission('whatsapp.read'), WhatsAppController.getAiUsage);
router.get('/sales-report', authenticateToken, requirePermission('whatsapp.read'), WhatsAppController.getSalesReport);
// A pesquisa de satisfação: leitura de quem atende, como o relatório do bot.
router.get('/response-time-report', authenticateToken, requirePermission('whatsapp.read'), WhatsAppController.getResponseTimeReport);
router.get('/satisfaction-report', authenticateToken, requirePermission('whatsapp.read'), WhatsAppController.getSatisfactionReport);
router.get('/accounts', authenticateToken, requirePermission('whatsapp.read'), WhatsAppController.listAccounts);

// O diagnóstico da configuração, e a única rota deste roteador com limitador.
//
// `whatsapp.config` pelo mesmo motivo que a sonda por conta: ela FAZ o painel
// emitir requisições para endereços que quem administra escolheu, e o resultado
// revela estado do servidor. `POST` e não `GET` porque age e escreve na trilha.
// O precedente é o vizinho na mesma tela, `POST /api/sgp/test`.
router.post('/test', authenticateToken, requirePermission('whatsapp.config'), whatsappTestLimiter, WhatsAppController.testConfig);

// The one read that answers "is this working?". A screen polls it, so it is
// declared with the other reads and stays as cheap as they are.
router.get('/health', authenticateToken, requirePermission('whatsapp.read'), WhatsAppController.getHealth);
router.post('/accounts', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.createAccount);
// O cadastro guiado do número oficial (Embedded Signup). As duas rotas fixas
// vêm antes das `:id`, e as duas levam o limitador: cada `complete` faz o
// painel falar com a Meta e gasta um `code` que vale 30 segundos.
router.post('/accounts/embedded-signup/start', authenticateToken, requirePermission('whatsapp.config'), whatsappSignupLimiter, WhatsAppController.startEmbeddedSignup);
router.post('/accounts/embedded-signup/complete', authenticateToken, requirePermission('whatsapp.config'), whatsappSignupLimiter, WhatsAppController.completeEmbeddedSignup);
// A ponte de eventos da Meta, por número: muda para onde a Meta chama (painel ou Evolution).
router.post('/accounts/:id/meta-bridge', authenticateToken, requirePermission('whatsapp.config'), whatsappSignupLimiter, WhatsAppController.setMetaBridge);
router.post('/accounts/:id/coexistence-sync', authenticateToken, requirePermission('whatsapp.config'), whatsappSignupLimiter, WhatsAppController.retryCoexistenceSync);

// Declared before the `:id` routes so the matcher can never read
// `check-number` as an account id.
router.post('/accounts/check-number', authenticateToken, requirePermission('whatsapp.send'), whatsappSendLimiter, WhatsAppController.checkNumbers);

router.get('/accounts/:id/qr', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.getQr);
// Modelos aprovados da Meta (número oficial): buscar na Meta é configuração;
// listar serve a quem responde fora da janela de 24 h.
router.post('/accounts/:id/templates/sync', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.syncMetaTemplates);
// Token da Meta vencido ou revogado: a instância é recriada no servidor com o
// mesmo nome e o mesmo webhook, só com o token novo.
router.post('/accounts/:id/meta-token', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.updateMetaToken);
// O webhook da conta WABA, registrado de novo na Meta pelo painel. Mesma
// permissão da troca de token: mexe na configuração do número na Meta.
router.post('/accounts/:id/meta-webhook', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.registerMetaWebhook);
// A qualidade e o limite do número na Meta, consultados agora. Mesma permissão
// do webhook: usa o token da Meta do número e grava na linha dele.
router.post('/accounts/:id/meta-health', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.refreshMetaHealth);
// Criar pede a mesma permissão da sincronização: o modelo vai para a conta
// WABA do número (custo por categoria, nota de qualidade, revisão da Meta) —
// é configuração do número, não campanha.
router.post('/accounts/:id/templates', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.createMetaTemplate);
// Editar e apagar, pela mesma razão: mexem no modelo na conta WABA. Vão
// direto à Graph API (o servidor Evolution não tem essas rotas).
router.put('/accounts/:id/templates/:templateId', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.updateMetaTemplate);
router.delete('/accounts/:id/templates/:templateId', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.deleteMetaTemplate);
router.get('/meta-templates', authenticateToken, requirePermission('whatsapp.read'), WhatsAppController.listMetaTemplates);
router.get('/accounts/:id/status', authenticateToken, requirePermission('whatsapp.read'), WhatsAppController.getStatus);
router.post('/accounts/:id/restart', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.restartAccount);
// Conferir é leitura e pede `whatsapp.read`; reescrever muda o servidor e pede
// `whatsapp.config`. Quem está de plantão descobre a causa sem ter a permissão
// que também cria e apaga número.
router.get('/accounts/:id/webhook', authenticateToken, requirePermission('whatsapp.read'), WhatsAppController.checkWebhook);
router.post('/accounts/:id/webhook', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.reapplyWebhook);
// A volta completa. `whatsapp.config` porque ela FAZ o painel emitir uma
// requisição para um endereço que quem administra escolheu — a mesma permissão
// que já decide para qual servidor Evolution o painel fala.
router.post('/accounts/:id/webhook/probe', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.probeWebhook);
router.post('/accounts/:id/disconnect', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.disconnectAccount);
router.patch('/accounts/:id', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.updateAccount);
router.delete('/accounts/:id', authenticateToken, requirePermission('whatsapp.config'), WhatsAppController.deleteAccount);

export default router;
