import * as dbManagement from '../services/dbManagementService.js';
import { translateError } from '../i18n/index.js';
import TenantUser from '../models/TenantUser.js';
import { normalizeRole } from '../config/permissions.js';
import { createErrorResponse } from '../utils/helpers.js';

const DbManagementController = {
  /**
   * Só o `owner` troca o banco — e o `admin` onde a provedor não tem nenhum
   * `owner` (o `/setup` da edição self-hosted cria o primeiro operador como
   * `admin`; sem esta metade ninguém conseguiria trocar). A mesma regra de quem
   * liga a exigência do 2FA em `tenantController`.
   */
  async requireOwner(req, res, next) {
    try {
      const papel = normalizeRole(req.user?.role);
      const governa = papel === 'owner'
        || (papel === 'admin' && (await TenantUser.countByRole(req.tenantId, 'owner')) === 0);
      if (!governa) return res.status(403).json(createErrorResponse(req.t('users.ownerOnly')));
      return next();
    } catch (error) {
      return next(error);
    }
  },

  async getConfig(req, res) {
    try {
      const config = dbManagement.getActiveConfig();
      res.json({ success: true, message: req.t('database.activeConfig'), data: config });
    } catch (error) {
      res.status(500).json({ success: false, message: translateError(req.t, error) });
    }
  },

  async testConnection(req, res) {
    try {
      await dbManagement.testConfig(req.body || {});
      res.json({ success: true, message: req.t('database.connectionSuccess') });
    } catch (error) {
      res.status(400).json({
        success: false,
        message: req.t('database.connectionFailed', { error: translateError(req.t, error) })
      });
    }
  },

  async switchDatabase(req, res) {
    try {
      const { migrateData, ...config } = req.body || {};
      const active = await dbManagement.switchDatabase(config, { migrateData: Boolean(migrateData) });
      res.json({
        success: true,
        message: req.t('database.switched'),
        data: active
      });
    } catch (error) {
      res.status(400).json({
        success: false,
        message: req.t('database.switchFailed', { error: translateError(req.t, error) })
      });
    }
  }
};

export default DbManagementController;
