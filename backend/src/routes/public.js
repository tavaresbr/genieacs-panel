import express from 'express';
import PublicController from '../controllers/publicController.js';
import {
  publicCnpjLimiter, publicLeadLimiter, publicNpsLimiter, publicReadLimiter, publicReceiptLimiter
} from '../middleware/rateLimit.js';
import PublicReceiptController from '../controllers/publicReceiptController.js';
import NpsController from '../controllers/npsController.js';
import StatusController from '../controllers/statusController.js';

/**
 * A página pública do ápice: sem sessão, só leitura de catálogo e o pedido de
 * demonstração. Montado atrás de `platformHostOnly` — no host de um provedor
 * estas rotas não existem.
 */
const router = express.Router();

router.get('/info', publicReadLimiter, PublicController.info);
router.get('/plans', publicReadLimiter, PublicController.plans);
router.get('/slug-available', publicReadLimiter, PublicController.slugAvailable);
router.get('/portal-address', publicReadLimiter, PublicController.portalAddress);
router.get('/cnpj', publicCnpjLimiter, PublicController.cnpj);
router.post('/leads', publicLeadLimiter, PublicController.createLead);
// O recibo pelo link assinado que o bot do WhatsApp da plataforma manda ao
// dono do provedor: o token é a credencial (ver `receiptLinkToken.js`).
// O token no CORPO (`/receipt#<token>` → POST); o GET com ele no caminho é o
// link antigo, que ainda abre — e que o log de acesso mascara.
router.post('/receipt', publicReceiptLimiter, PublicReceiptController.receiptByBody);
router.get('/receipt/:token', publicReceiptLimiter, PublicReceiptController.receipt);
// A pesquisa de satisfação dos provedores (0123). O token do link vai no
// CORPO, nunca no caminho: o log de acesso grava o caminho inteiro.
router.post('/nps/lookup', publicNpsLimiter, NpsController.lookup);
router.post('/nps/answer', publicNpsLimiter, NpsController.answer);
// A página de status (0128): só leitura, guardada por 30 s, sem nada de dentro
// (nem erro, nem versão, nem provedor).
router.get('/status', publicReadLimiter, StatusController.publicStatus);

export default router;
