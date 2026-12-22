import AuditLog from '../models/AuditLog.js';
import PortalTicketService from '../services/portalTicketService.js';
import { createResponse } from '../utils/helpers.js';
import { handleError } from './whatsappController.js';

/**
 * Os chamados do portal, vistos pelo painel. Ler é de `whatsapp.read`, resolver
 * de `whatsapp.send` (avisa o assinante). O id da rota é conferido contra o
 * provedor em escopo pela própria consulta (`tdb`): id de outro provedor
 * responde "não encontrado". A trilha leva só id e protocolo — nunca o texto do
 * cliente nem o telefone.
 */
class PortalTicketController {
  static async list(req, res) {
    try {
      return res.json(createResponse(
        req.t('whatsapp.portalTicket.listed'),
        await PortalTicketService.list({ status: req.query?.status })
      ));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.portalTicket.failed');
    }
  }

  static async resolve(req, res) {
    try {
      const id = Number(req.params.id);
      const { ticket, changed } = await PortalTicketService.resolve(id, { username: req.user?.username ?? null });
      if (changed) {
        await AuditLog.fromRequest(req, {
          action: AuditLog.ACTIONS.WHATSAPP_PORTAL_TICKET_RESOLVED,
          subjectType: 'portal_ticket',
          subjectId: ticket.id,
          detail: { id: ticket.id, protocol: ticket.protocol }
        });
      }
      return res.json(createResponse(req.t('whatsapp.portalTicket.resolved'), { ticket }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.portalTicket.failed');
    }
  }
}

export default PortalTicketController;
