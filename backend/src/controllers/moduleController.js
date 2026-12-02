import ModuleService from '../services/moduleService.js';
import AuditLog from '../models/AuditLog.js';
import { translateError } from '../i18n/index.js';
import { roleHas } from '../config/permissions.js';
import { createResponse, createErrorResponse } from '../utils/helpers.js';

/**
 * A lista que cada pessoa recebe. Todos os logados leem (o menu precisa saber o
 * que mostrar), mas o que é de cobrança — o plano, o add-on e o preço — só vai
 * a quem lê as configurações.
 */
async function overviewFor(req, { includeAccess = null } = {}) {
  const role = req.user?.role;
  const completo = Boolean(req.user?.platform) || roleHas(role, 'settings.read');
  const visao = await ModuleService.overview({
    user: req.user,
    includeAccess: includeAccess ?? roleHas(role, 'operators.manage')
  });
  if (completo) return visao;
  return {
    ...visao,
    plan: null,
    addonsCents: 0,
    modules: visao.modules.map((m) => ({ ...m, addon: null }))
  };
}

/** Configurações > Módulos: a lista e o liga/desliga. A regra é de `ModuleService`. */
class ModuleController {
  static async list(req, res) {
    try {
      return res.json(createResponse(req.t('modules.retrieved'), await overviewFor(req)));
    } catch (error) {
      console.error('List modules error:', error);
      return res.status(500).json(createErrorResponse(req.t('modules.retrieveFailed'), error.message));
    }
  }

  static async setEnabled(req, res) {
    try {
      const { code, enabled, force } = req.body ?? {};
      if (typeof enabled !== 'boolean') {
        return res.status(400).json(createErrorResponse(req.t('modules.enabledRequired')));
      }
      const resultado = await ModuleService.setEnabled(code, enabled, { force: force === true });
      if (resultado.changed) {
        await AuditLog.fromRequest(req, {
          action: enabled ? AuditLog.ACTIONS.MODULE_ENABLED : AuditLog.ACTIONS.MODULE_DISABLED,
          subjectType: 'module',
          subjectId: resultado.module.code,
          detail: { module: resultado.module.code, stopped: resultado.stopped }
        });
      }
      return res.json(createResponse(
        req.t(enabled ? 'modules.enabled' : 'modules.disabledOk'),
        { ...(await overviewFor(req)), stopped: resultado.stopped }
      ));
    } catch (error) {
      if (error.status) {
        return res.status(error.status).json(
          createErrorResponse(translateError(req.t, error), error.detail ?? null, error.code)
        );
      }
      console.error('Set module error:', error);
      return res.status(500).json(createErrorResponse(req.t('modules.changeFailed'), error.message));
    }
  }

  /** "Quem pode usar" de um módulo: perfis e exceções por pessoa (`operators.manage`). */
  static async setAccess(req, res) {
    try {
      const { code, roles, allow, deny } = req.body ?? {};
      if (!code || !Array.isArray(roles)) {
        return res.status(400).json(createErrorResponse(req.t('modules.accessInvalid')));
      }
      const resultado = await ModuleService.setAccess(code, { roles, allow, deny });
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.MODULE_ACCESS_CHANGED,
        subjectType: 'module',
        subjectId: resultado.module.code,
        detail: { module: resultado.module.code, before: resultado.before, after: resultado.rule }
      });
      return res.json(createResponse(
        req.t('modules.accessSaved'),
        await overviewFor(req, { includeAccess: true })
      ));
    } catch (error) {
      if (error.status) {
        return res.status(error.status).json(
          createErrorResponse(translateError(req.t, error), error.detail ?? null, error.code)
        );
      }
      console.error('Set module access error:', error);
      return res.status(500).json(createErrorResponse(req.t('modules.changeFailed'), error.message));
    }
  }

  /** "Meu menu": o que a pessoa esconde do próprio menu. É preferência, não bloqueio. */
  static async setHidden(req, res) {
    try {
      if (req.user?.platform) {
        return res.status(403).json(createErrorResponse(req.t('modules.notForConsole')));
      }
      if (!Array.isArray(req.body?.hidden)) {
        return res.status(400).json(createErrorResponse(req.t('modules.accessInvalid')));
      }
      await ModuleService.setHidden(req.user.userId, req.body.hidden);
      return res.json(createResponse(
        req.t('modules.hiddenSaved'),
        await overviewFor(req)
      ));
    } catch (error) {
      console.error('Set hidden modules error:', error);
      return res.status(500).json(createErrorResponse(req.t('modules.changeFailed'), error.message));
    }
  }
}

export default ModuleController;
