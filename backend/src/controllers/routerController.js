import RouterService, { parseRouterInput } from '../services/routerService.js';
import { RouterError } from '../services/routerosClient.js';
import AutoSuspend from '../services/routerAutoSuspendService.js';
import AuditLog from '../models/AuditLog.js';
import { createResponse, createErrorResponse } from '../utils/helpers.js';
import { translateError } from '../i18n/index.js';
import { agentStatus, issueAgentToken } from '../services/genieacs/agent.js';

function handleError(req, res, error, fallbackKey) {
  if (error instanceof RouterError) {
    return res.status(error.status).json({
      ...createErrorResponse(translateError(req.t, error), error.code),
      code: error.code
    });
  }
  console.error(`${fallbackKey}:`, error);
  return res.status(500).json(createErrorResponse(req.t(fallbackKey), error.message));
}

const audit = (req, action, router, detail) => AuditLog.fromRequest(req, {
  action,
  subjectType: 'router',
  subjectId: router.id,
  detail: { router: router.name, ...detail }
});

/** Quem leu o corpo e a razão do corte: o motivo livre que o operador digitou. */
const reasonOf = (req) => {
  const reason = String(req.body?.reason ?? '').trim();
  return reason ? reason.slice(0, 200) : undefined;
};

class RouterController {
  static async list(req, res) {
    try {
      return res.json(createResponse(req.t('routers.loaded'), { routers: await RouterService.list() }));
    } catch (error) { return handleError(req, res, error, 'routers.loadFailed'); }
  }

  static async get(req, res) {
    try {
      return res.json(createResponse(req.t('routers.loaded'), { router: await RouterService.get(req.params.id) }));
    } catch (error) { return handleError(req, res, error, 'routers.loadFailed'); }
  }

  /** `tunnel` (as peças, com a chave privada da RB) só quando o túnel nasceu nesta chamada. */
  static async create(req, res) {
    try {
      const { router, tunnel } = await RouterService.create(req.body);
      // A auditoria leva só o que identifica a RB: nunca as peças do túnel.
      await audit(req, AuditLog.ACTIONS.ROUTER_ADDED, router, { host: router.host, port: router.port });
      return res.status(201).json(createResponse(req.t('routers.saved'), tunnel ? { router, tunnel } : { router }));
    } catch (error) { return handleError(req, res, error, 'routers.saveFailed'); }
  }

  static async update(req, res) {
    try {
      const { router, tunnel } = await RouterService.update(req.params.id, req.body);
      await audit(req, AuditLog.ACTIONS.ROUTER_UPDATED, router, { host: router.host, port: router.port });
      return res.json(createResponse(req.t('routers.saved'), tunnel ? { router, tunnel } : { router }));
    } catch (error) { return handleError(req, res, error, 'routers.saveFailed'); }
  }

  /** O túnel do painel está instalado? A tela decide por aqui se oferece a opção. */
  static async tunnelInfo(req, res) {
    try {
      return res.json(createResponse(req.t('routers.loaded'), RouterService.tunnelInfo()));
    } catch (error) { return handleError(req, res, error, 'routers.loadFailed'); }
  }

  /** Gera um par de chaves novo para a RB no túnel. A privada aparece só nesta resposta. */
  static async tunnelRekey(req, res) {
    try {
      const { router, tunnel } = await RouterService.rekeyTunnel(req.params.id);
      await audit(req, AuditLog.ACTIONS.ROUTER_UPDATED, router, { host: router.host, port: router.port, tunnelRekeyed: true });
      return res.json(createResponse(req.t('routers.saved'), { router, tunnel }));
    } catch (error) { return handleError(req, res, error, 'routers.saveFailed'); }
  }

  static async remove(req, res) {
    try {
      const router = await RouterService.remove(req.params.id);
      await AutoSuspend.forgetRouter(router.id);
      await audit(req, AuditLog.ACTIONS.ROUTER_REMOVED, router, {});
      return res.json(createResponse(req.t('routers.removed')));
    } catch (error) { return handleError(req, res, error, 'routers.saveFailed'); }
  }

  /** Testa um cadastro ainda não salvo (o formulário) ou, com `:id`, o salvo. */
  static async test(req, res) {
    try {
      const info = req.params.id
        ? await RouterService.testStored(req.params.id, req.body)
        : await RouterService.probe(parseRouterInput(req.body));
      return res.json(createResponse(req.t('routers.connectionOk', { version: info.version }), info));
    } catch (error) { return handleError(req, res, error, 'routers.actionFailed'); }
  }

  static async clients(req, res) {
    try {
      const data = await RouterService.clients(req.params.id);
      const auto = await AutoSuspend.suspendedLogins(data.router.id);
      const clients = data.clients.map((client) => ({ ...client, autoSuspended: auto.has(String(client.name ?? '').toLowerCase()) }));
      return res.json(createResponse(req.t('routers.loaded'), { ...data, clients }));
    } catch (error) { return handleError(req, res, error, 'routers.loadFailed'); }
  }

  /** O agente do provedor: chave (só a dica), conexão e se já sabe falar com RB. */
  static async agentStatus(req, res) {
    try {
      return res.json(createResponse(req.t('routers.agentLoaded'), await agentStatus()));
    } catch (error) { return handleError(req, res, error, 'routers.loadFailed'); }
  }

  /** Gera a chave do agente. Em qualquer modo; a chave aparece só nesta resposta. */
  static async agentToken(req, res) {
    try {
      const { token, agent } = await issueAgentToken();
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.ROUTER_AGENT_TOKEN_GENERATED,
        subjectType: 'router',
        detail: { tokenHint: agent.tokenHint }
      });
      return res.status(201).json(createResponse(req.t('routers.agentTokenGenerated'), { token, agent }));
    } catch (error) { return handleError(req, res, error, 'routers.saveFailed'); }
  }

  static async autoSuspendStatus(req, res) {
    try {
      return res.json(createResponse(req.t('routers.autosuspend.loaded'), await AutoSuspend.status()));
    } catch (error) { return handleError(req, res, error, 'routers.loadFailed'); }
  }

  static async autoSuspendSave(req, res) {
    try {
      const config = await AutoSuspend.saveConfig(req.body);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.ROUTER_AUTOSUSPEND_CHANGED,
        subjectType: 'router_autosuspend',
        detail: { enabled: config.enabled, daysOverdue: config.daysOverdue, maxPerRun: config.maxPerRun, maxSharePercent: config.maxSharePercent, autoReactivate: config.autoReactivate, exemptCount: config.exemptLogins.length }
      });
      return res.json(createResponse(req.t('routers.autosuspend.configSaved'), { config }));
    } catch (error) { return handleError(req, res, error, 'routers.saveFailed'); }
  }

  static async autoSuspendPreview(req, res) {
    try {
      return res.json(createResponse(req.t('routers.autosuspend.previewDone'), await AutoSuspend.preview()));
    } catch (error) { return handleError(req, res, error, 'routers.actionFailed'); }
  }

  static async autoSuspendRun(req, res) {
    try {
      const result = await AutoSuspend.run({ manual: true });
      return res.json(createResponse(req.t('routers.autosuspend.runDone', { suspended: result.suspended, reactivated: result.reactivated }), result));
    } catch (error) { return handleError(req, res, error, 'routers.actionFailed'); }
  }

  static async autoSuspendRelease(req, res) {
    try {
      const routerId = req.body?.routerId;
      const login = req.body?.login;
      if (!Number.isInteger(routerId) || typeof login !== 'string' || !login.trim()) {
        throw new RouterError('routers.invalidInput', null, { status: 400, code: 'router_invalid_input' });
      }
      const { router, entry } = await AutoSuspend.release(routerId, login);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.ROUTER_AUTO_RELEASED,
        subjectType: 'router',
        subjectId: routerId,
        detail: { routerId, login: entry.login, contract: entry.contract ?? null, daysOverdue: entry.daysOverdue ?? null, router: router?.name ?? null }
      });
      return res.json(createResponse(req.t('routers.autosuspend.released', { name: entry.login }), {}));
    } catch (error) { return handleError(req, res, error, 'routers.actionFailed'); }
  }

  static async setDisabled(req, res) {
    try {
      const disabled = req.body?.disabled === true;
      if (typeof req.body?.disabled !== 'boolean') {
        throw new RouterError('routers.invalidInput', null, { status: 400, code: 'router_invalid_input' });
      }
      const result = await RouterService.setDisabled(req.params.id, req.params.secretId, disabled, { kick: req.body?.kick !== false });
      await audit(req, disabled ? AuditLog.ACTIONS.ROUTER_CLIENT_DISABLED : AuditLog.ACTIONS.ROUTER_CLIENT_ENABLED, result.router,
        { client: result.name, kicked: result.kicked, reason: reasonOf(req) });
      return res.json(createResponse(req.t(disabled ? 'routers.clientDisabled' : 'routers.clientEnabled', { name: result.name }), { kicked: result.kicked }));
    } catch (error) { return handleError(req, res, error, 'routers.actionFailed'); }
  }

  static async kick(req, res) {
    try {
      const result = await RouterService.kick(req.params.id, req.params.secretId);
      await audit(req, AuditLog.ACTIONS.ROUTER_CLIENT_KICKED, result.router, { client: result.name, kicked: result.kicked });
      return res.json(createResponse(req.t('routers.clientKicked', { name: result.name }), { kicked: result.kicked }));
    } catch (error) { return handleError(req, res, error, 'routers.actionFailed'); }
  }

  static async setProfile(req, res) {
    try {
      const result = await RouterService.setProfile(req.params.id, req.params.secretId, String(req.body?.profile ?? ''));
      await audit(req, AuditLog.ACTIONS.ROUTER_CLIENT_PROFILE_CHANGED, result.router, { client: result.name, profile: result.profile });
      return res.json(createResponse(req.t('routers.profileChanged', { name: result.name, profile: result.profile })));
    } catch (error) { return handleError(req, res, error, 'routers.actionFailed'); }
  }

  static async setComment(req, res) {
    try {
      const result = await RouterService.setComment(req.params.id, req.params.secretId, req.body?.comment);
      await audit(req, AuditLog.ACTIONS.ROUTER_CLIENT_COMMENT_CHANGED, result.router, { client: result.name });
      return res.json(createResponse(req.t('routers.commentChanged', { name: result.name })));
    } catch (error) { return handleError(req, res, error, 'routers.actionFailed'); }
  }

  static async bulk(req, res) {
    try {
      const { router, action, results } = await RouterService.bulk(req.params.id, req.body?.ids, String(req.body?.action ?? ''));
      const names = results.filter((item) => item.ok).map((item) => item.name);
      const auditAction = action === 'enable' ? AuditLog.ACTIONS.ROUTER_CLIENT_ENABLED
        : action === 'disable' ? AuditLog.ACTIONS.ROUTER_CLIENT_DISABLED : AuditLog.ACTIONS.ROUTER_CLIENT_KICKED;
      await audit(req, auditAction, router, { clients: names, failed: results.length - names.length, reason: reasonOf(req) });
      return res.json(createResponse(req.t('routers.bulkDone', { ok: names.length, total: results.length }), { results }));
    } catch (error) { return handleError(req, res, error, 'routers.actionFailed'); }
  }

  static async createClient(req, res) {
    try {
      const result = await RouterService.createClient(req.params.id, req.body);
      await audit(req, AuditLog.ACTIONS.ROUTER_CLIENT_CREATED, result.router, { client: result.name, profile: result.profile });
      return res.status(201).json(createResponse(req.t('routers.clientCreated', { name: result.name }), { id: result.secretId }));
    } catch (error) { return handleError(req, res, error, 'routers.actionFailed'); }
  }

  static async removeClient(req, res) {
    try {
      const result = await RouterService.removeClient(req.params.id, req.params.secretId);
      await audit(req, AuditLog.ACTIONS.ROUTER_CLIENT_REMOVED, result.router, { client: result.name });
      return res.json(createResponse(req.t('routers.clientRemoved', { name: result.name })));
    } catch (error) { return handleError(req, res, error, 'routers.actionFailed'); }
  }
}

export default RouterController;
