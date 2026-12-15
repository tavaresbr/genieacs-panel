import PortalBrandService, { PortalBrandError } from '../services/portalBrandService.js';
import AuditLog from '../models/AuditLog.js';
import { createResponse, createErrorResponse } from '../utils/helpers.js';

function fail(res, error) {
  if (error instanceof PortalBrandError) {
    return res.status(error.status).json({ ...createErrorResponse(error.message), code: error.code });
  }
  console.error('Portal brand error:', error.message);
  return res.status(500).json(createErrorResponse('Portal brand failed'));
}

class PortalBrandController {
  // Do painel (`settings.read` / `settings.write`).
  static async get(req, res) {
    try {
      return res.json(createResponse('ok', await PortalBrandService.read()));
    } catch (error) {
      return fail(res, error);
    }
  }

  static async save(req, res) {
    try {
      const { name, color } = req.body ?? {};
      const result = await PortalBrandService.save({ name, color });
      // O nome e a logo aparecem na tela de login dos assinantes: trocar é auditável.
      await AuditLog.fromRequest(req, { action: AuditLog.ACTIONS.PORTAL_BRAND_UPDATED, subjectType: 'portal_brand', subjectId: 'brand', detail: { what: 'name_color' } });
      return res.json(createResponse('ok', result));
    } catch (error) {
      return fail(res, error);
    }
  }

  static async saveLogo(req, res) {
    try {
      const result = await PortalBrandService.saveLogo(req.body);
      await AuditLog.fromRequest(req, { action: AuditLog.ACTIONS.PORTAL_BRAND_UPDATED, subjectType: 'portal_brand', subjectId: 'brand', detail: { what: 'logo_saved' } });
      return res.json(createResponse('ok', result));
    } catch (error) {
      return fail(res, error);
    }
  }

  static async removeLogo(req, res) {
    try {
      const result = await PortalBrandService.removeLogo();
      await AuditLog.fromRequest(req, { action: AuditLog.ACTIONS.PORTAL_BRAND_UPDATED, subjectType: 'portal_brand', subjectId: 'brand', detail: { what: 'logo_removed' } });
      return res.json(createResponse('ok', result));
    } catch (error) {
      return fail(res, error);
    }
  }

  // Do portal, antes de haver sessão: a tela de login mostra a marca do provedor do host.
  static async publicView(req, res) {
    try {
      return res.json(createResponse('ok', await PortalBrandService.publicView()));
    } catch (error) {
      return fail(res, error);
    }
  }

  static async publicLogo(req, res) {
    try {
      const logo = await PortalBrandService.logo();
      if (!logo) return res.status(404).json(createErrorResponse(req.t('common.notFound')));
      res.set({
        'Content-Type': logo.mime,
        'X-Content-Type-Options': 'nosniff',
        // A URL leva `?v=updatedAt`, então o navegador pode guardar.
        'Cache-Control': 'public, max-age=86400'
      });
      return res.send(logo.buffer);
    } catch (error) {
      return fail(res, error);
    }
  }
}

export default PortalBrandController;
