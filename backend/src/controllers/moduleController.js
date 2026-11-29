import ModuleService from '../services/moduleService.js';
import AuditLog from '../models/AuditLog.js';
import { translateError } from '../i18n/index.js';
import { createResponse, createErrorResponse } from '../utils/helpers.js';

/** Configurações > Módulos: a lista e o liga/desliga. A regra é de `ModuleService`. */
class ModuleController {
  static async list(req, res) {
    try {
      return res.json(createResponse(req.t('modules.retrieved'), { modules: await ModuleService.list() }));
    } catch (error) {
      console.error('List modules error:', error);
      return res.status(500).json(createErrorResponse(req.t('modules.retrieveFailed'), error.message));
    }
  }

  static async setEnabled(req, res) {
    try {
      const { enabled, force } = req.body ?? {};
      if (typeof enabled !== 'boolean') {
        return res.status(400).json(createErrorResponse(req.t('modules.enabledRequired')));
      }
      const resultado = await ModuleService.setEnabled(req.params.code, enabled, { force: force === true });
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
        { modules: await ModuleService.list(), stopped: resultado.stopped }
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
}

export default ModuleController;
