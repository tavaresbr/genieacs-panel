import PortalBrandController from '../controllers/portalBrandController.js';
import express from 'express';
import CustomerPortalController from '../controllers/customerPortalController.js';
import { authenticatePortalCustomer, authenticatePortalCustomerOrReseller } from '../middleware/portalAuth.js';
import {
  portalAccountLimiter,
  portalBillingLimiter,
  portalMutationLimiter,
  portalRemindLimiter,
  portalOtpLimiter,
  portalRevealLimiter,
  portalUnlockLimiter,
  referralCepLimiter,
  referralSubmitLimiter
} from '../middleware/rateLimit.js';
import ReferralController from '../controllers/referralController.js';

const router = express.Router();

// Every authenticated limiter runs after authentication so that it can be keyed
// by customer account instead of by source address, which is shared by the
// whole customer base behind a reverse proxy or Cloudflare Tunnel.
router.post('/login', CustomerPortalController.login);
router.post('/login/identity', CustomerPortalController.loginByIdentity);
router.post('/login/choose', CustomerPortalController.loginChoose);
router.post('/reseller/login', CustomerPortalController.resellerLogin);
// A marca do provedor do host, para a tela de login mostrar antes de haver sessão.
router.get('/brand', PortalBrandController.publicView);
router.get('/brand/logo', PortalBrandController.publicLogo);
// A página de indicação: sem sessão, porque quem a abre é um amigo do cliente.
// O token vai na query (leitura) e no corpo (cadastro) e não no caminho, que o
// log do servidor grava inteiro; é ele que nomeia o provedor e o contrato.
router.get('/referral', ReferralController.publicInfo);
router.post('/referral', referralSubmitLimiter, ReferralController.publicSubmit);
// Os anexos do cadastro completo sobem um a um, ANTES do envio (o corpo cru é lido
// em `app.js`, com o limite de 8 MB e o limitador de envios, ainda antes do JSON).
router.post('/referral/attachments', ReferralController.publicAttachment);
// CEP → endereço, para o formulário vir preenchido.
router.get('/referral/cep/:cep', referralCepLimiter, ReferralController.publicCep);
router.get(
  '/session',
  authenticatePortalCustomerOrReseller,
  portalAccountLimiter,
  CustomerPortalController.session
);
router.get(
  '/provider',
  authenticatePortalCustomer,
  portalAccountLimiter,
  CustomerPortalController.provider
);
router.get(
  '/overview',
  authenticatePortalCustomer,
  portalAccountLimiter,
  CustomerPortalController.overview
);
router.post(
  '/messenger-link',
  authenticatePortalCustomer,
  portalAccountLimiter,
  portalMutationLimiter,
  CustomerPortalController.messengerLink
);
router.post(
  '/wifi/:index/password',
  authenticatePortalCustomer,
  portalAccountLimiter,
  portalRevealLimiter,
  CustomerPortalController.revealWifiPassword
);
router.put(
  '/wifi',
  authenticatePortalCustomer,
  portalAccountLimiter,
  portalMutationLimiter,
  CustomerPortalController.updateWifi
);
router.get(
  '/billing',
  authenticatePortalCustomer,
  portalAccountLimiter,
  portalBillingLimiter,
  CustomerPortalController.billing
);
// O histórico do que já foi pago, para o comprovante (só os campos do comprovante).
router.get(
  '/billing/paid',
  authenticatePortalCustomer,
  portalAccountLimiter,
  portalBillingLimiter,
  CustomerPortalController.billingPaid
);
// O link de indicação do assinante e quem ele indicou. Só a sessão de assinante:
// a revenda sem ONT não tem contrato de cliente aqui.
router.get(
  '/referral/mine',
  authenticatePortalCustomer,
  portalAccountLimiter,
  CustomerPortalController.myReferrals
);
// A queda em massa que atinge a ONT da sessão (só a área, o começo e a previsão).
router.get(
  '/outage',
  authenticatePortalCustomer,
  portalAccountLimiter,
  CustomerPortalController.outage
);
// Os chamados do assinante: a lista e a abertura. O contrato vem da ONT da sessão.
router.get(
  '/tickets',
  authenticatePortalCustomer,
  portalAccountLimiter,
  CustomerPortalController.tickets
);
router.post(
  '/tickets',
  authenticatePortalCustomer,
  portalAccountLimiter,
  portalMutationLimiter,
  CustomerPortalController.createTicket
);
router.get(
  '/reseller',
  authenticatePortalCustomerOrReseller,
  portalAccountLimiter,
  portalBillingLimiter,
  CustomerPortalController.reseller
);
router.post(
  '/reseller/remind',
  authenticatePortalCustomerOrReseller,
  portalAccountLimiter,
  portalRemindLimiter,
  CustomerPortalController.remindReseller
);
router.post(
  '/reseller/password',
  authenticatePortalCustomerOrReseller,
  portalAccountLimiter,
  portalMutationLimiter,
  CustomerPortalController.changeResellerPassword
);
router.post(
  '/billing/trust-unlock',
  authenticatePortalCustomer,
  portalAccountLimiter,
  portalUnlockLimiter,
  CustomerPortalController.trustUnlock
);
router.post(
  '/2fa/send',
  authenticatePortalCustomer,
  portalAccountLimiter,
  portalOtpLimiter,
  CustomerPortalController.sendTwoFactor
);
router.post(
  '/password',
  authenticatePortalCustomer,
  portalAccountLimiter,
  portalMutationLimiter,
  CustomerPortalController.changePassword
);
router.post(
  '/logout',
  authenticatePortalCustomerOrReseller,
  portalAccountLimiter,
  CustomerPortalController.logout
);

export default router;
