import AuditLog from '../models/AuditLog.js';
import AsaasProviderCustomerService from '../services/asaasProviderCustomerService.js';
import { AsaasProviderError } from '../services/asaasProviderService.js';
import ContactProfileService, { ContactProfileError } from '../services/contactProfileService.js';
import ContactSheetService, { IMPORT_MAX_BYTES } from '../services/contactSheetService.js';
import ContactNoticeService from '../services/contactNoticeService.js';
import PaymentProofService from '../services/paymentProofService.js';
import ContactSyncService from '../services/contactSyncService.js';
import { capCityFilter } from '../services/reports/customerBaseReport.js';
import ContactServiceStatusService from '../services/contactServiceStatusService.js';
import { roleHas } from '../config/permissions.js';
import ContactGoogleImportService from '../services/contactGoogleImportService.js';
import ContactWhatsappImportService from '../services/contactWhatsappImportService.js';
import ContactFocusChatImportService from '../services/contactFocusChatImportService.js';
import { FocusChatError } from '../services/focusChatService.js';
import ContactInvoiceService from '../services/contactInvoiceService.js';
import ContactOnboardingService from '../services/contactOnboardingService.js';
import { getServiceCities } from '../services/serviceCitiesService.js';
import ContactTeiahService from '../services/contactTeiahService.js';
import TeiahService, { TeiahError } from '../services/teiahService.js';
import { WaError } from '../services/whatsappConfigService.js';
import SgpService, { SgpError } from '../services/sgpService.js';
import { translateError } from '../i18n/index.js';
import { createResponse, createErrorResponse } from '../utils/helpers.js';
import { ownPasswordMatches } from '../middleware/confirmPassword.js';

function handleError(req, res, error, fallbackKey) {
  if (error instanceof ContactProfileError || error instanceof SgpError || error instanceof WaError || error instanceof FocusChatError || error instanceof TeiahError || error instanceof AsaasProviderError) {
    return res.status(error.status).json({
      ...createErrorResponse(translateError(req.t, error), error.code),
      code: error.code,
      ...(error.extra && typeof error.extra === 'object' ? error.extra : {})
    });
  }
  console.error(`${fallbackKey}:`, error);
  return res.status(500).json(createErrorResponse(req.t(fallbackKey), error.message));
}

/** Who edited, as the record keeps it: the operator's name, never a token. */
function actorOf(req) {
  return req.user?.username ?? (req.user?.userId ? `#${req.user.userId}` : null);
}

/**
 * A paid consultation past the monthly limit: only an admin, and only with
 * their own password (`limitPassword`), lets it through. `false` when the
 * request did not ask to pass the limit.
 */
async function limitOverride(req) {
  const password = req.body?.limitPassword;
  if (password === undefined || password === null || password === '') return false;
  if (!roleHas(req.user?.role, 'teiah.config')) {
    throw new TeiahError('teiah.error.limitAdminOnly', { code: 'forbidden', status: 403 });
  }
  if (!(await ownPasswordMatches(req, password))) {
    throw new TeiahError('auth.confirmPasswordIncorrect', { code: 'password_incorrect', status: 403 });
  }
  return true;
}

async function auditOverride(req, origin) {
  await AuditLog.fromRequest(req, {
    action: AuditLog.ACTIONS.TEIAH_LIMIT_OVERRIDDEN,
    subjectType: 'teiah',
    detail: { origin }
  });
}

class ContactController {
  static async get(req, res) {
    try {
      const profile = await ContactProfileService.get(req.params.key);
      if (!profile) {
        return res.status(404).json({ ...createErrorResponse(req.t('contacts.error.notFound'), 'not_found'), code: 'not_found' });
      }
      // O aviso fixo do cliente (só se ele pediu para aparecer na ficha).
      const notice = await ContactNoticeService.forProfileKey(req.params.key);
      return res.json(createResponse(req.t('contacts.loaded'), { ...profile, notice }));
    } catch (error) {
      return handleError(req, res, error, 'contacts.loadFailed');
    }
  }

  /** `GET /api/contacts/:key/notice` — o aviso ativo do cliente, em qualquer destino (para a edição). */
  static async getNotice(req, res) {
    try {
      const notice = await ContactNoticeService.forKey(req.params.key);
      return res.json(createResponse(req.t('contactNotice.loaded'), { notice }));
    } catch (error) {
      return handleError(req, res, error, 'contacts.loadFailed');
    }
  }

  /** `PUT /api/contacts/:key/notice` — grava o aviso fixo do cliente. */
  static async saveNotice(req, res) {
    try {
      const { notice, audit } = await ContactNoticeService.save(req.params.key, req.body, actorOf(req));
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_NOTICE_SAVED,
        subjectType: 'contact_notice',
        subjectId: String(audit.noticeId),
        detail: {
          created: audit.created,
          messageChanged: audit.messageChanged,
          readsCleared: audit.clearedReads,
          length: audit.length,
          showOnContact: notice.showOnContact,
          showOnChat: notice.showOnChat,
          expires: notice.expiresAt !== null
        }
      });
      return res.json(createResponse(req.t('contactNotice.saved'), { notice }));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  /** `DELETE /api/contacts/:key/notice` — tira o aviso (`resolved`: o assunto foi resolvido). */
  static async deleteNotice(req, res) {
    try {
      const removed = await ContactNoticeService.remove(req.params.key);
      if (!removed) {
        return res.status(404).json({ ...createErrorResponse(req.t('contactNotice.notFound'), 'not_found'), code: 'not_found' });
      }
      const resolved = req.body?.resolved === true;
      await AuditLog.fromRequest(req, {
        action: resolved ? AuditLog.ACTIONS.CONTACT_NOTICE_RESOLVED : AuditLog.ACTIONS.CONTACT_NOTICE_DELETED,
        subjectType: 'contact_notice',
        subjectId: String(removed.noticeId),
        detail: { readsCleared: removed.reads }
      });
      return res.json(createResponse(req.t('contactNotice.deleted'), { notice: null }));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  /** `GET /api/contacts/:key/payment-proofs` — os comprovantes do cliente, do mais novo ao mais antigo. */
  static async listProofs(req, res) {
    try {
      const proofs = await PaymentProofService.list(req.params.key, { invoiceId: req.query.invoiceId, contract: req.query.contract });
      return res.json(createResponse(req.t('paymentProof.loaded'), { proofs }));
    } catch (error) {
      return handleError(req, res, error, 'contacts.loadFailed');
    }
  }

  /** `POST /api/contacts/:key/payment-proofs` — o corpo cru é o arquivo; metadados na query. */
  static async attachProof(req, res) {
    try {
      const proof = await PaymentProofService.attach(req.params.key, req.body, req.query, actorOf(req));
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_PROOF_ATTACHED,
        subjectType: 'contact_proof',
        subjectId: String(proof.id),
        // Só ids e contagens: nunca o nome do arquivo nem o conteúdo.
        detail: { proofId: proof.id, contract: proof.contract, invoiceId: proof.invoiceId, size: proof.size, mime: proof.mime }
      });
      return res.status(201).json(createResponse(req.t('paymentProof.attached'), { proof }));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  /** `GET /api/contacts/:key/payment-proofs/:id/file` — os bytes, sem deixar o navegador interpretá-los. */
  static async proofFile(req, res) {
    try {
      const { id, contract, buffer, mime, fileName } = await PaymentProofService.file(req.params.key, req.params.id);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_PROOF_VIEWED,
        subjectType: 'contact_proof',
        subjectId: String(id),
        // Só ids e tipo: nunca o nome do arquivo nem o conteúdo.
        detail: { proofId: id, contract, mime }
      });
      const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
      res.set({
        'Content-Type': mime,
        'Content-Length': String(buffer.length),
        'Content-Disposition': `inline; filename*=UTF-8''${encoded}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Cache-Control': 'private, no-store'
      });
      return res.status(200).end(buffer);
    } catch (error) {
      return handleError(req, res, error, 'contacts.loadFailed');
    }
  }

  /** `DELETE /api/contacts/:key/payment-proofs/:id` — apaga a linha e o arquivo. */
  static async deleteProof(req, res) {
    try {
      const removed = await PaymentProofService.remove(req.params.key, req.params.id);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_PROOF_DELETED,
        subjectType: 'contact_proof',
        subjectId: String(removed.id),
        detail: { proofId: removed.id, contract: removed.contract, invoiceId: removed.invoiceId, size: removed.size, mime: removed.mime }
      });
      return res.json(createResponse(req.t('paymentProof.deleted'), { id: removed.id }));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  /** `POST /api/contacts/:key/notice/read` — o usuário logado leu o aviso. */
  static async readNotice(req, res) {
    try {
      const notice = await ContactNoticeService.markRead(req.params.key, actorOf(req));
      if (!notice) {
        return res.status(404).json({ ...createErrorResponse(req.t('contactNotice.notFound'), 'not_found'), code: 'not_found' });
      }
      return res.json(createResponse(req.t('contactNotice.read'), { notice }));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  static async invoices(req, res) {
    try {
      return res.json(createResponse(req.t('contacts.loaded'), await ContactProfileService.invoices(req.params.key)));
    } catch (error) {
      return handleError(req, res, error, 'contacts.loadFailed');
    }
  }

  /** As faturas em aberto do cliente na conta Asaas do provedor, como a última importação as deixou. */
  static async asaasInvoices(req, res) {
    try {
      return res.json(createResponse(req.t('contacts.loaded'), await ContactProfileService.asaasInvoices(req.params.key)));
    } catch (error) {
      return handleError(req, res, error, 'contacts.loadFailed');
    }
  }

  /** `POST /api/contacts/:key/asaas/refresh` — relê no Asaas o cadastro e as cobranças deste cliente. */
  static async refreshAsaas(req, res) {
    try {
      return res.json(createResponse(req.t('contacts.asaasRefreshed'), await AsaasProviderCustomerService.refresh(req.params.key)));
    } catch (error) {
      return handleError(req, res, error, 'contacts.loadFailed');
    }
  }

  /** `GET /api/contacts/:key/asaas/charges/:chargeId/codes` — Pix e linha digitável, lidos do Asaas na hora. */
  static async asaasChargeCodes(req, res) {
    try {
      return res.json(createResponse(req.t('contacts.loaded'), await AsaasProviderCustomerService.codes(req.params.key, req.params.chargeId)));
    } catch (error) {
      return handleError(req, res, error, 'contacts.loadFailed');
    }
  }

  /** `POST /api/contacts/:key/asaas/charges` — uma cobrança nova no Asaas para este cliente. */
  static async createAsaasCharge(req, res) {
    try {
      const result = await AsaasProviderCustomerService.createCharge(req.params.key, req.body ?? {});
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_UPDATED,
        subjectType: 'contact',
        subjectId: req.params.key,
        // Qual cobrança e como — nunca o que foi digitado.
        detail: { asaas: true, asaasChargeId: result.charge.id, billingType: result.charge.billingType }
      });
      return res.status(201).json(createResponse(req.t('contacts.chargeCreatedInAsaas'), result));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  /** `POST /api/contacts/:key/asaas/charges/:chargeId/settle` — baixa manual (dinheiro em mãos ou Pix fora do Asaas). */
  static async settleAsaasCharge(req, res) {
    try {
      const result = await AsaasProviderCustomerService.settleCharge(req.params.key, req.params.chargeId, req.body ?? {});
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_UPDATED,
        subjectType: 'contact',
        subjectId: req.params.key,
        detail: { asaas: true, asaasChargeId: result.charge.id, settled: true }
      });
      return res.json(createResponse(req.t('contacts.chargeSettledInAsaas'), result));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  /** `POST /api/contacts/:key/asaas` — o cliente do contato criado (ou ligado) na conta Asaas do provedor. */
  static async createInAsaas(req, res) {
    try {
      const result = await AsaasProviderCustomerService.createFromContact(req.params.key);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_UPDATED,
        subjectType: 'contact',
        subjectId: req.params.key,
        // Onde foi feito e o id do Asaas — nunca os valores digitados.
        detail: { asaas: true, asaasCustomerId: result.customer.asaasId, created: result.created }
      });
      return res.status(result.created ? 201 : 200).json(createResponse(
        req.t(result.created ? 'contacts.createdInAsaas' : 'contacts.linkedToAsaas'),
        result
      ));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  /** What each contract's ONT says about the line now: asked of the ACS, stored nowhere. */
  static async serviceStatus(req, res) {
    try {
      return res.json(createResponse(req.t('contacts.loaded'), await ContactServiceStatusService.forClient(req.params.key)));
    } catch (error) {
      return handleError(req, res, error, 'contacts.loadFailed');
    }
  }

  /** The suggested WhatsApp text for one open invoice; nothing is sent. */
  static async invoiceMessage(req, res) {
    try {
      const data = await ContactInvoiceService.preview(req.params.key, req.params.invoiceId, req.t);
      return res.json(createResponse(req.t('contacts.loaded'), data));
    } catch (error) {
      return handleError(req, res, error, 'contacts.invoiceSendFailed');
    }
  }

  /** "Receber": the invoice settled on the SGP and, when asked, a receipt over WhatsApp. */
  static async settleInvoice(req, res) {
    try {
      const body = req.body ?? {};
      const result = await ContactInvoiceService.settle(
        req.params.key,
        req.params.invoiceId,
        { amount: body.amount, paidAt: body.paidAt, method: body.method, receipt: body.receipt === true },
        { userId: req.user?.userId ?? null, t: req.t, canSendReceipt: roleHas(req.user?.role, 'whatsapp.send') }
      );
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_INVOICE_SETTLED,
        subjectType: 'contact',
        subjectId: String(req.params.key).slice(0, 64),
        detail: {
          contract: result.contract,
          invoiceId: result.invoiceId,
          sgpId: result.sgpId,
          amount: result.amount,
          paidAt: result.paidAt,
          method: result.method,
          receipt: result.receipt ? result.receipt.sent : null
        }
      });
      return res.json(createResponse(req.t('contacts.invoiceSettled'), result));
    } catch (error) {
      return handleError(req, res, error, 'contacts.invoiceSettleFailed');
    }
  }

  static async sendInvoice(req, res) {
    try {
      const result = await ContactInvoiceService.send(
        req.params.key,
        req.params.invoiceId,
        { text: req.body?.text },
        req.user?.userId ?? null
      );
      // Which invoice went to whom, never the text: it carries the PIX code.
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_INVOICE_SENT,
        subjectType: 'contact',
        subjectId: String(req.params.key).slice(0, 64),
        detail: { contract: result.contract, invoiceId: result.invoiceId, conversationId: result.conversationId }
      });
      return res.status(201).json(createResponse(req.t('contacts.invoiceSent'), result));
    } catch (error) {
      return handleError(req, res, error, 'contacts.invoiceSendFailed');
    }
  }

  /** "Sincronizar": this client asked of the SGP again, and its ONTs summoned. */
  static async sync(req, res) {
    try {
      // The ONT half needs the device page's capability; without it the
      // record still refreshes from the SGP and the answer says the ONTs were
      // left alone.
      const canSummon = roleHas(req.user?.role, 'devices.write');
      const result = await ContactSyncService.syncOne(req.params.key, { t: req.t, canSummon });
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_SYNCED,
        subjectType: 'contact',
        subjectId: String(req.params.key).slice(0, 64),
        detail: {
          contracts: result.profile.contracts.map((entry) => entry.contract),
          sgp: result.sgp.error ? 'error' : (result.sgp.skipped ? 'skipped' : 'ok'),
          devices: result.devices ? result.devices.length : null
        }
      });
      return res.json(createResponse(req.t('contacts.synced'), result));
    } catch (error) {
      return handleError(req, res, error, 'contacts.syncFailed');
    }
  }

  static async update(req, res) {
    try {
      const { profile, changed } = await ContactProfileService.update(req.params.key, req.body, actorOf(req));
      if (changed.length > 0) {
        await AuditLog.fromRequest(req, {
          action: AuditLog.ACTIONS.CONTACT_UPDATED,
          subjectType: 'contact',
          subjectId: String(req.params.key).slice(0, 64),
          detail: { fields: changed }
        });
      }
      return res.json(createResponse(req.t('contacts.updated'), profile));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  static async create(req, res) {
    try {
      const profile = await ContactProfileService.create(req.body, actorOf(req));
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_CREATED,
        subjectType: 'contact',
        subjectId: profile.key,
        detail: { fields: Object.keys(profile.fields).filter((field) => profile.fields[field].edited) }
      });
      return res.status(201).json(createResponse(req.t('contacts.created'), profile));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  /** `POST /api/contacts/:key/teiah` — asks the TeiaH about this client and files the answer on the record. */
  static async teiahConsult(req, res) {
    try {
      const override = await limitOverride(req);
      const result = await ContactTeiahService.consult(req.params.key, { fresh: req.body?.fresh === true, override });
      if (override && !result.cached) await auditOverride(req, 'profile');
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_TEIAH_LOOKUP,
        subjectType: 'contact',
        subjectId: req.params.key,
        detail: { found: result.teiah.found, origin: 'profile', cached: result.cached }
      });
      return res.json(createResponse(req.t('contacts.lookupDone'), result));
    } catch (error) {
      return handleError(req, res, error, 'contacts.lookupFailed');
    }
  }

  /**
   * `POST /api/contacts/:key/teiah/stored` — files on the record the consultation
   * the panel already paid for, of any age. Never reaches the TeiaH, costs nothing.
   */
  static async teiahStored(req, res) {
    try {
      const result = await ContactTeiahService.useStored(req.params.key);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_TEIAH_LOOKUP,
        subjectType: 'contact',
        subjectId: req.params.key,
        detail: { found: result.teiah.found, origin: 'profile', cached: true, stored: true }
      });
      return res.json(createResponse(req.t('contacts.teiahStoredDone'), result));
    } catch (error) {
      return handleError(req, res, error, 'contacts.lookupFailed');
    }
  }

  /**
   * `GET /api/contacts/:key/teiah/report?mode=completo|resumo` — the TeiaH's
   * report PDF of this client, passed through: shown inline, never cached.
   */
  static async teiahReport(req, res) {
    try {
      const mode = req.query.mode === 'resumo' ? 'resumo' : 'completo';
      const { pdf, consultationId, document } = await ContactTeiahService.report(req.params.key, mode);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_TEIAH_REPORT,
        subjectType: 'contact',
        subjectId: req.params.key,
        detail: { mode, consultationId }
      });
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="teiah-${document}-${mode}.pdf"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      return res.send(pdf);
    } catch (error) {
      return handleError(req, res, error, 'contacts.lookupFailed');
    }
  }

  /** `POST /api/contacts/:key/teiah/apply` — merges what the TeiaH found into the record. */
  static async teiahApply(req, res) {
    try {
      const result = await ContactTeiahService.apply(req.params.key, actorOf(req));
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_TEIAH_APPLIED,
        subjectType: 'contact',
        subjectId: req.params.key,
        detail: { clients: 1, phones: result.phonesAdded, emails: result.emailsAdded, whatsapp: result.whatsappSet }
      });
      return res.json(createResponse(req.t('contacts.updated'), { ...result, profile: await ContactProfileService.get(req.params.key) }));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  /** `POST /api/contacts/teiah/phones/scan` — the next clients with no phone, asked of the TeiaH. */
  static async teiahScan(req, res) {
    try {
      const result = await ContactTeiahService.scan();
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_TEIAH_LOOKUP,
        subjectType: 'contact',
        subjectId: null,
        detail: { origin: 'bulk', processed: result.processed, failed: result.failed, fromCache: result.fromCache }
      });
      return res.json(createResponse(req.t('contacts.lookupDone'), result));
    } catch (error) {
      return handleError(req, res, error, 'contacts.lookupFailed');
    }
  }

  /** `GET /api/contacts/teiah/phones` — the clients with no phone that the TeiaH has a phone for. */
  static async teiahPending(req, res) {
    try {
      const mode = (await TeiahService.getGuards()).phoneScan;
      return res.json(createResponse(req.t('contacts.loaded'), { mode, rows: await ContactTeiahService.pending({ mode }) }));
    } catch (error) {
      return handleError(req, res, error, 'contacts.loadFailed');
    }
  }

  /** `POST /api/contacts/teiah/phones/apply` — `{ keys }`: merges the ticked clients. */
  static async teiahApplyMany(req, res) {
    try {
      const result = await ContactTeiahService.applyMany(req.body?.keys, actorOf(req));
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_TEIAH_APPLIED,
        subjectType: 'contact',
        subjectId: null,
        detail: { clients: result.clients, phones: result.phonesAdded, emails: result.emailsAdded, whatsapp: result.whatsappSet, skipped: result.skipped }
      });
      return res.json(createResponse(req.t('contacts.updated'), result));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  /**
   * `GET /api/contacts/lookup/document?document=` — before the form: is this
   * CPF/CNPJ already a client (in the SGP or typed here), and, for a company
   * nobody has, what the Receita says. Writes only what the SGP lookup files.
   */
  static async lookupDocument(req, res) {
    try {
      const result = await ContactOnboardingService.lookupDocument(req.query?.document, { fresh: req.query?.fresh === '1' });
      if (result.teiahConsulted) {
        await AuditLog.fromRequest(req, {
          action: AuditLog.ACTIONS.CONTACT_TEIAH_LOOKUP,
          subjectType: 'contact',
          subjectId: null,
          detail: { found: Boolean(result.prefill?.source === 'teiah'), error: result.prefillError, cached: result.teiahCached }
        });
      }
      return res.json(createResponse(req.t('contacts.lookupDone'), result));
    } catch (error) {
      return handleError(req, res, error, 'contacts.lookupFailed');
    }
  }

  /** `GET /api/contacts/lookup/cep?cep=` — the address of a CEP, to fill the form. */
  /** `POST /api/contacts/lookup/address` — the TeiaH check of the installation address. */
  static async lookupAddressTeiah(req, res) {
    try {
      const override = await limitOverride(req);
      const result = await ContactOnboardingService.lookupAddressTeiah(req.body, { override });
      if (override && !result.cached) await auditOverride(req, 'address');
      // Neither the address nor the CEP: whether something was found, and if it was paid.
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_TEIAH_ADDRESS,
        subjectType: 'contact',
        subjectId: null,
        detail: { found: result.result.found === true, cached: result.cached }
      });
      return res.json(createResponse(req.t('contacts.lookupDone'), result));
    } catch (error) {
      return handleError(req, res, error, 'contacts.lookupFailed');
    }
  }

  /** `GET /api/contacts/lookup/address/report?cep=&number=&mode=` — that check's report PDF. */
  static async addressTeiahReport(req, res) {
    try {
      const mode = req.query.mode === 'resumo' ? 'resumo' : 'completo';
      const { pdf, consultationId, cep } = await ContactOnboardingService.addressTeiahReport(req.query, mode);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_TEIAH_REPORT,
        subjectType: 'contact',
        subjectId: null,
        detail: { mode, consultationId, origin: 'address' }
      });
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="teiah-endereco-${cep}-${mode}.pdf"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      return res.send(pdf);
    } catch (error) {
      return handleError(req, res, error, 'contacts.lookupFailed');
    }
  }

  /** `GET /api/contacts/service-cities` — the cities the provider serves, for the address picker. */
  static async getServiceCities(req, res) {
    try {
      return res.json(createResponse(req.t('serviceCities.retrieved'), { cities: await getServiceCities() }));
    } catch (error) {
      return handleError(req, res, error, 'serviceCities.failed');
    }
  }

  static async lookupCep(req, res) {
    try {
      const result = await ContactOnboardingService.lookupCep(req.query?.cep);
      if (!result.found) {
        return res.status(404).json({ ...createErrorResponse(req.t('contacts.cepNotFound')), code: 'cep_not_found' });
      }
      return res.json(createResponse(req.t('contacts.lookupDone'), result.data));
    } catch (error) {
      if (error instanceof ContactProfileError) return handleError(req, res, error, 'contacts.lookupFailed');
      return res.status(502).json({ ...createErrorResponse(req.t('contacts.lookupFailed')), code: 'cep_lookup_failed' });
    }
  }

  /** `POST /api/contacts/sgp` — the client created in the SGP, then filed here. */
  static async createInSgp(req, res) {
    try {
      const { profile, clientId } = await ContactOnboardingService.createInSgp(req.body);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_CREATED,
        subjectType: 'contact',
        subjectId: profile.key,
        // Where it was created and the SGP's id — never the values typed. And
        // whether the operator saw the TeiaH risk warning and went on.
        detail: { sgp: true, sgpClientId: clientId, ...(req.body?.riskAcknowledged === true ? { riskAcknowledged: true } : {}) }
      });
      return res.status(201).json(createResponse(req.t('contacts.createdInSgp'), profile));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }
  /** `GET /api/contacts/sgp/precadastro/options` — the lists the form offers. */
  static async preRegistrationOptions(req, res) {
    try {
      return res.json(createResponse(null, await ContactOnboardingService.preRegistrationOptions()));
    } catch (error) {
      return handleError(req, res, error, 'contacts.lookupFailed');
    }
  }

  /** `GET /api/contacts/sgp/precadastro/login?login=` — whether a PPPoE login is free, and a free variation. */
  static async checkPreRegistrationLogin(req, res) {
    try {
      return res.json(createResponse(null, await ContactOnboardingService.checkLogin(req.query.login)));
    } catch (error) {
      return handleError(req, res, error, 'contacts.lookupFailed');
    }
  }

  /** `POST /api/contacts/sgp/precadastro` — the client with a contract, through the SGP's pre-registration. */
  static async createPreRegistration(req, res) {
    try {
      const { profile, sent, filed, newContract = false } = await ContactOnboardingService.createPreRegistration(req.body);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_CREATED,
        subjectType: 'contact',
        subjectId: profile.key,
        detail: {
          sgp: true,
          preRegistration: true,
          ...(newContract ? { newContract: true } : {}),
          ...(req.body?.riskAcknowledged === true ? { riskAcknowledged: true } : {}),
          filed,
          sgpClientId: sent.clientId,
          preRegistrationId: sent.preRegistrationId
        }
      });
      return res.status(201).json(createResponse(
        req.t(newContract ? 'contacts.newContractSent' : 'contacts.preRegistered'),
        { ...profile, filed, newContract }
      ));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }

  /** `POST /api/contacts/:key/sgp` — a client typed only in the panel, registered in the SGP with a contract. */
  static async promoteToSgp(req, res) {
    try {
      const { profile, sent, filed } = await ContactOnboardingService.promotePanelClient(req.params.key, req.body);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.CONTACT_SGP_CREATED,
        subjectType: 'contact',
        subjectId: profile.key,
        // Where it ended up and the SGP's ids — never the data sent.
        detail: {
          filed,
          sgpClientId: sent.clientId,
          preRegistrationId: sent.preRegistrationId,
          ...(req.body?.riskAcknowledged === true ? { riskAcknowledged: true } : {})
        }
      });
      return res.status(201).json(createResponse(req.t(filed === 'sgp' ? 'contacts.promotedToSgp' : 'contacts.promotedPending'), { ...profile, filed }));
    } catch (error) {
      return handleError(req, res, error, 'contacts.saveFailed');
    }
  }
}

/** The day in the file name, so two exports of the same day sort together. */
function today() {
  return new Date().toISOString().slice(0, 10);
}

ContactController.exportSheet = async function exportSheet(req, res) {
  try {
    const filters = {
      search: String(req.query.search ?? ''),
      state: String(req.query.state ?? ''),
      noPhone: req.query.noPhone === 'true',
      imported: req.query.imported === 'true',
      device: String(req.query.device ?? ''),
      asaas: req.query.asaas === 'true',
      teiahHigh: req.query.teiahHigh === 'true',
      city: capCityFilter(req.query.city)
    };
    const { csv, count } = await ContactSheetService.exportCsv(filters);
    await AuditLog.fromRequest(req, {
      action: AuditLog.ACTIONS.CONTACTS_EXPORTED,
      subjectType: 'contacts',
      subjectId: null,
      detail: { count, search: filters.search ? true : false, state: filters.state || null }
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="contatos-${today()}.csv"`);
    return res.send(csv);
  } catch (error) {
    return handleError(req, res, error, 'contacts.exportFailed');
  }
};

/**
 * `?mode=preview` reads the sheet and says what it would do; `?mode=apply`
 * does it. The body is the CSV itself, as `text/csv`: a 5 MB sheet does not
 * fit the JSON parser's limit, and does not need to.
 */
async function importGoogle(req, res, text, format) {
  if (Buffer.byteLength(text, 'utf8') > IMPORT_MAX_BYTES) {
    return res.status(413).json({
      ...createErrorResponse(req.t('contacts.import.tooLarge', { megabytes: IMPORT_MAX_BYTES / 1024 / 1024 }), 'too_large'),
      code: 'too_large'
    });
  }
  if (req.query.mode !== 'apply') {
    const plan = await ContactGoogleImportService.plan(text, format);
    return res.json(createResponse(req.t('contacts.import.googlePreviewed'), ContactGoogleImportService.summary(plan)));
  }
  const result = await ContactGoogleImportService.apply(text, format, actorOf(req));
  await AuditLog.fromRequest(req, {
    action: AuditLog.ACTIONS.CONTACTS_IMPORTED,
    subjectType: 'contacts',
    subjectId: null,
    detail: { source: 'google', format, total: result.total, created: result.created, existing: result.existing, invalid: result.invalid }
  });
  return res.json(createResponse(req.t('contacts.import.googleApplied', { created: result.created }), result));
}

ContactController.importSheet = async function importSheet(req, res) {
  try {
    const text = typeof req.body === 'string' ? req.body : '';
    // A file exported from Google Contacts (CSV, Outlook CSV or vCard) only
    // brings new people in; the panel's own sheet edits and creates.
    const googleFormat = ContactGoogleImportService.detect(text);
    if (googleFormat) return importGoogle(req, res, text, googleFormat);
    const translate = (plan) => ({
      ...plan,
      errors: plan.errors.map((error) => ({ line: error.line, message: req.t(error.key, error.vars ?? undefined) }))
    });
    if (req.query.mode !== 'apply') {
      const plan = await ContactSheetService.plan(text);
      return res.json(createResponse(req.t('contacts.import.previewed'), translate(ContactSheetService.summary(plan))));
    }
    const result = await ContactSheetService.apply(text, actorOf(req));
    await AuditLog.fromRequest(req, {
      action: AuditLog.ACTIONS.CONTACTS_IMPORTED,
      subjectType: 'contacts',
      subjectId: null,
      detail: { total: result.total, updated: result.updated, created: result.created, errors: result.errors.length }
    });
    return res.json(createResponse(
      req.t('contacts.import.applied', { updated: result.updated, created: result.created }),
      translate(result)
    ));
  } catch (error) {
    return handleError(req, res, error, 'contacts.importFailed');
  }
};

/**
 * The phone book of the connected WhatsApp number. `preview` lists who would
 * become a client; `apply` creates them. Existing contacts are never touched.
 */
ContactController.importWhatsapp = async function importWhatsapp(req, res) {
  try {
    if (req.query.mode !== 'apply') {
      const plan = await ContactWhatsappImportService.plan();
      return res.json(createResponse(req.t('contacts.import.whatsappPreviewed'), ContactWhatsappImportService.summary(plan)));
    }
    const result = await ContactWhatsappImportService.apply(actorOf(req));
    await AuditLog.fromRequest(req, {
      action: AuditLog.ACTIONS.CONTACTS_IMPORTED,
      subjectType: 'contacts',
      subjectId: null,
      detail: { source: 'whatsapp', total: result.total, created: result.created, existing: result.existing }
    });
    return res.json(createResponse(req.t('contacts.import.whatsappApplied', { created: result.created }), result));
  } catch (error) {
    return handleError(req, res, error, 'contacts.importFailed');
  }
};

/**
 * The Focus Chat contact book, same rule as the WhatsApp one: `preview` lists
 * who would become a client; `apply` creates them. Existing contacts are
 * never touched.
 */
ContactController.importFocusChat = async function importFocusChat(req, res) {
  try {
    if (req.query.mode !== 'apply') {
      const plan = await ContactFocusChatImportService.plan();
      return res.json(createResponse(req.t('contacts.import.focusChatPreviewed'), ContactFocusChatImportService.summary(plan)));
    }
    const result = await ContactFocusChatImportService.apply(actorOf(req));
    await AuditLog.fromRequest(req, {
      action: AuditLog.ACTIONS.CONTACTS_IMPORTED,
      subjectType: 'contacts',
      subjectId: null,
      detail: { source: 'focuschat', total: result.total, created: result.created, existing: result.existing }
    });
    return res.json(createResponse(req.t('contacts.import.focusChatApplied', { created: result.created }), result));
  } catch (error) {
    return handleError(req, res, error, 'contacts.importFailed');
  }
};

export default ContactController;
