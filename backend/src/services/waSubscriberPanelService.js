import MessengerLinkTokenService from './messengerLinkTokenService.js';
import { TenantCache } from '../config/tenantCache.js';
import SgpService, { SgpError, deriveContractState } from './sgpService.js';
import TeiahService from './teiahService.js';
import DeviceService from './deviceService.js';
import WaConversationService from './waConversationService.js';
import WaTemplateService from './waTemplateService.js';
import WaBillingService from './waBillingService.js';
import WaDunningService from './waDunningService.js';
import BillingStatusService from './billingStatusService.js';
import { WaError } from './whatsappConfigService.js';
import SgpLink from '../models/SgpLink.js';
import SgpContact from '../models/SgpContact.js';
import SgpClient from '../models/SgpClient.js';
import WaConversation from '../models/WaConversation.js';
import WaSendService from './waSendService.js';
import AuditLog from '../models/AuditLog.js';
import { DEFAULT_LOCALE, translate } from '../i18n/index.js';
import {
  comoDataBr,
  comoReal,
  diasEntre,
  maisAntigaEmAberto,
  modeloEhLembrete,
  renderCobranca,
  variaveisDeCobranca
} from '../utils/wa/waCobranca.js';

/**
 * The "SGP module" beside a WhatsApp thread: who is writing, which contracts
 * they hold, what their router is doing and what they owe.
 *
 * It is the side panel an attendant used to keep open in the chat tool, and it
 * carries over the rules the compra-venda port brought with it:
 *
 * - Refuse rather than guess (`renderCobranca`). An action whose data is not
 *   all there is not offered: no unlock without an exact contract, and no
 *   contract the server did not itself find for this conversation.
 * - A phone match is a convenience, never an authentication
 *   (`waConversationService`). Everything here is for the operator's eyes; the
 *   panel never sends any of it to the subscriber on its own.
 * - A person's choice is exact (`exactContract`); only the automatic choice is
 *   a guess (`pickContract`).
 * - The invoice that matters is the oldest overdue one, else the next one due
 *   (`maisAntigaEmAberto`).
 * - The ERP being down degrades the panel instead of blanking it: each part
 *   answers on its own, and the stored link stands in for the lookup.
 *
 * The router half comes from GenieACS, not SGP: the ERP has no idea what
 * address the CPE holds, and the ONT does.
 */

/**
 * As idas ao SGP do painel ficam guardadas por 60 s por provedor: abrir de novo a
 * conversa, ou voltar a ela depois de olhar outra, não repete três consultas ao
 * ERP. As ações que mudam o contrato (liberar, 2ª via, fatura, chamado, vincular)
 * esquecem tudo na hora (`forget`). Só sucesso é guardado: um erro do SGP tenta
 * de novo na próxima abertura.
 */
const LOOKUP_TTL_MS = 60_000;
const lookupCache = new TenantCache(LOOKUP_TTL_MS);

async function cachedLookup(kind, filters, fn) {
  let entries = lookupCache.get();
  if (!entries) entries = lookupCache.set(new Map());
  const key = `${kind}:${JSON.stringify(filters)}`;
  const hit = entries.get(key);
  if (hit) return hit;
  const promise = fn();
  entries.set(key, promise);
  // Falhou: sai do cache para a próxima abertura tentar de novo.
  promise.catch(() => { if (entries.get(key) === promise) entries.delete(key); });
  return promise;
}

/** Quanto tempo uma etapa do painel demora, para dizer onde o módulo pesa. */
const SLOW_PANEL_MS = 3000;
/** Contratos do cadastro com selo de faturas no painel (teto de consultas ao SGP). */
const MAX_COUNTED_CONTRACTS = 6;
async function timed(timings, name, fn) {
  const start = Date.now();
  try {
    return await fn();
  } finally {
    if (timings) timings[name] = (timings[name] ?? 0) + (Date.now() - start);
  }
}

function errorOf(error) {
  if (error instanceof SgpError) {
    return { code: error.code, key: error.translationKey || null, message: error.message };
  }
  return { code: error?.status === 404 ? 'not_found' : 'unavailable', key: null, message: error?.message || null };
}

function cityText(value) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return text ? text.slice(0, 80) : null;
}

/**
 * `fallback`: o cadastro sincronizado (`sgp_contacts.address_parts`) do contrato,
 * para quando o SGP mandou o endereco so como uma linha de texto e a cidade nao
 * veio em partes. Cidade e UF vao ao painel para identificar o cliente de relance.
 */
function publicContract(contract, fallback = null) {
  if (!contract) return null;
  const { loginPassword, ...rest } = contract;
  const parts = contract.addressParts ?? null;
  return {
    ...rest,
    state: deriveContractState(contract),
    city: cityText(parts?.city) ?? cityText(fallback?.city),
    uf: cityText(parts?.state) ?? cityText(fallback?.state)
  };
}

/** `address_parts` do cadastro: JSON em texto ou ja objeto. */
function storedParts(contact) {
  const raw = contact?.address_parts;
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch { return null; }
}

/** The shape of a looked-up contract, rebuilt from a stored link when SGP is unreachable. */
function contractFromLink(link) {
  if (!link?.contract) return null;
  return {
    contract: link.contract,
    status: link.status ?? null,
    statusLabel: link.status_label ?? null,
    plan: link.plan ?? null,
    name: link.client_name ?? null,
    document: link.document ?? null,
    address: null,
    login: link.login ?? null,
    phone: link.phone_e164 ?? null,
    blocked: link.state === 'blocked' ? true : null,
    addressParts: null
  };
}

function onlyDigits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

/** The address of a connected WAN first, then any address the ONT reported. */
export function primaryAddress(connections) {
  const usable = connections.filter((c) => c.ipAddress && c.ipAddress !== '0.0.0.0');
  const connected = usable.filter((c) => /connected|up/i.test(String(c.status ?? '')));
  return (connected[0] || usable[0] || null)?.ipAddress ?? null;
}

class WaSubscriberPanelService {
  /**
   * The stored link that says who this conversation is, most specific first:
   * the ONT the thread was bound to, then any ONT of its contract, then
   * whatever the phone resolves to.
   */
  static async storedLink(conversation) {
    const byPhone = await WaConversationService.resolveSubscriber(conversation.wa_phone_e164);
    // How the number was recognised, when it still says the same thing as the
    // thread; `conversation` when an operator bound the thread by hand.
    const matchedOn = (link) => (byPhone.link && link && byPhone.link.contract === link.contract
      ? byPhone.matchedOn
      : 'conversation');
    if (conversation.device_id) {
      const byDevice = await SgpLink.getByDeviceId(conversation.device_id);
      if (byDevice) return { link: byDevice, matchedOn: matchedOn(byDevice) };
    }
    if (conversation.contract) {
      const [byContract] = await SgpLink.getByContract(conversation.contract);
      if (byContract) return { link: byContract, matchedOn: matchedOn(byContract) };
    }
    return { link: byPhone.link, matchedOn: byPhone.matchedOn };
  }

  /**
   * Every contract this conversation can act on, as the server found them.
   *
   * `document` is the operator's manual search, for a number the panel does
   * not know. Otherwise the stored document wins, then the bound contract.
   */
  static async findContracts(conversation, { document = null, timings = null } = {}) {
    const { link, matchedOn } = await this.storedLink(conversation);
    // A thread bound to an SGP client with no contract and no ONT: its
    // document is the only handle the SGP lookup accepts.
    // Sem ONT, o cadastro sincronizado (`sgp_contacts`) é quem guarda o CPF/CNPJ:
    // sem ele a busca ia só pelo contrato e achava um contrato só, mesmo para o
    // cliente que tem vários.
    const contact = link
      ? null
      : (conversation.contract
        ? await SgpContact.getByContract(conversation.contract)
        : (conversation.sgp_contact_id ? await SgpContact.getById(conversation.sgp_contact_id) : null));
    // O que o atendente digitou: CPF tem 11 dígitos e CNPJ 14; um número curto é
    // o número do contrato, para quem sabe o contrato e não o documento em que
    // ele está (o contrato pode estar no CPF de outra pessoa, ou no da empresa).
    const typed = onlyDigits(document);
    const typedContract = typed && typed.length <= 9 ? typed : null;
    const searchDocument = typedContract
      ? ''
      : (typed || onlyDigits(link?.document) || onlyDigits(contact?.document));
    const searchContract = typedContract || conversation.contract || link?.contract || null;

    // The SGP registrations with no contract (a client signed up but not yet
    // contracted) — the contract lookup cannot see them. Best effort.
    // Corre junto da consulta de contratos: uma não espera a outra. O `catch`
    // vazio só evita rejeição sem dono se a consulta abaixo falhar antes; quem
    // lê o resultado (`await registrationsPromise`) ainda recebe o erro.
    const registrationsPromise = timed(timings, 'registrations', () => this.registrationsFor(conversation, contact, searchDocument));
    registrationsPromise.catch(() => {});

    if (!searchDocument && !searchContract) {
      const registrations = await registrationsPromise;
      return { link, matchedOn, contracts: [], registrations, error: null, stale: false, searched: false };
    }

    try {
      const firstFilter = searchDocument ? { document: searchDocument } : { contract: searchContract };
      let { contracts } = await timed(timings, 'lookup', () => cachedLookup('customer', firstFilter, () => SgpService.lookupCustomer(firstFilter)));
      // Um contrato de outro documento não é do cliente que se procurou.
      if (searchDocument) {
        contracts = contracts.filter((c) => {
          const doc = onlyDigits(c.document);
          return !doc || doc === searchDocument;
        });
      }
      // Achou pelo contrato e o cadastro daquele contrato diz de quem é: os
      // outros contratos do mesmo cliente vêm pelo documento. Se esta segunda
      // consulta falhar, fica o que a primeira trouxe.
      if (!searchDocument) {
        const documento = onlyDigits(SgpService.exactContract(contracts, searchContract)?.document);
        if (documento) {
          try {
            const byDocument = { document: documento };
            const todos = (await timed(timings, 'lookupByDocument', () => cachedLookup('customer', byDocument, () => SgpService.lookupCustomer(byDocument)))).contracts;
            if (todos.some((c) => String(c.contract) === String(searchContract))) contracts = todos;
          } catch {
            // a lista curta, de um contrato só, continua valendo
          }
        }
      }
      const registrations = await registrationsPromise;
      return { link, matchedOn, contracts, registrations, error: null, stale: false, searched: true };
    } catch (error) {
      if (error instanceof SgpError && error.code === 'not_configured') throw error;
      // The stored link stands in for the lookup: a stale contract the
      // operator can see beats a blank panel while the ERP is down.
      const fallback = document ? null : contractFromLink(link);
      return {
        link,
        matchedOn,
        contracts: fallback ? [fallback] : [],
        registrations: await registrationsPromise,
        error: errorOf(error),
        cause: error,
        stale: Boolean(fallback),
        searched: true
      };
    }
  }

  /**
   * The SGP clients of this search that have no contract, filed in the contacts
   * list (so they can be bound by their `c:<id>` key), plus the registration
   * this conversation is already bound to.
   */
  static async registrationsFor(conversation, contact, searchDocument) {
    const found = new Map();
    // A página do cliente no SGP, para conferir lá o contrato que o painel não vê.
    const config = await SgpService.getConfig().catch(() => null);
    const add = (row, name, document, clientId) => {
      if (!row) return;
      const key = `c:${row.id}`;
      if (!found.has(key)) {
        found.set(key, {
          key,
          name: name ?? null,
          document: document ?? null,
          clientId: clientId ?? null,
          sgpUrl: config?.enabled ? SgpService.clientPageUrl(config, clientId) : null
        });
      }
    };
    if (conversation.sgp_contact_id) {
      const bound = contact?.id === conversation.sgp_contact_id ? contact : await SgpContact.getById(conversation.sgp_contact_id);
      if (bound && !bound.contract) add(bound, bound.client_name, bound.document, bound.client_ref || bound.sgp_client_id);
    }
    if (searchDocument) {
      try {
        const byDocument = { document: searchDocument };
        const clients = await cachedLookup('clients', byDocument, () => SgpService.lookupClients(byDocument));
        for (const client of clients) {
          if (client.contract) continue;
          const stored = await SgpContact.upsertFromSgp(SgpService.contractToContactRow(client));
          add(stored, client.name, client.document || searchDocument, client.clientId);
        }
      } catch (error) {
        console.warn(`SGP client listing lookup failed: ${error.code || error.message}`);
      }
    }
    return [...found.values()];
  }

  static async router(contract, conversation) {
    const links = contract ? await SgpLink.getByContract(contract) : [];
    const deviceIds = links.map((l) => l.device_id).filter(Boolean);
    // The ONT the thread was bound to, when it belongs to this contract.
    const deviceId = deviceIds.includes(conversation.device_id) ? conversation.device_id : deviceIds[0] ?? null;
    if (!deviceId) return { available: false, reason: 'unlinked', deviceId: null, deviceIds: [] };

    const [overview, wan] = await Promise.allSettled([
      DeviceService.getPanelOverview(deviceId),
      DeviceService.getWanAddresses(deviceId)
    ]);
    if (overview.status === 'rejected' && wan.status === 'rejected') {
      return { available: false, reason: 'unreachable', deviceId, deviceIds, error: errorOf(overview.reason) };
    }
    const info = overview.status === 'fulfilled' ? overview.value : null;
    const connections = wan.status === 'fulfilled' ? wan.value : [];
    return {
      available: true,
      deviceId,
      deviceIds,
      status: info?.status ?? null,
      lastInform: info?.lastInform ?? null,
      ont: info?.ont ?? null,
      rxPower: info?.optical?.rxPower ?? null,
      connectedDevices: info?.connectedDevices ?? null,
      ipAddress: primaryAddress(connections),
      connections
    };
  }

  static async invoices(contract) {
    if (!contract) return { items: [], highlight: null, error: null };
    try {
      const filters = { contract, onlyOpen: true };
      const { invoices } = await cachedLookup('invoices', filters, () => SgpService.listInvoices(filters));
      await BillingStatusService.record(contract, invoices);
      // `true`: here a not-yet-due invoice is still the one to point at, the
      // way a reminder would — the operator is answering, not dunning.
      const { fatura } = maisAntigaEmAberto(invoices, new Date(), true);
      return { items: invoices, highlight: fatura?.id ?? null, error: null };
    } catch (error) {
      return { items: [], highlight: null, error: errorOf(error) };
    }
  }

  /**
   * Quantas faturas abertas e quantas vencidas cada contrato do cadastro tem,
   * para o selo de cada contrato na lista. Usa a mesma consulta (e o mesmo
   * cache de 60 s) da lista de faturas; uma falha só tira o selo daquele contrato.
   * Teto de contratos: o painel não pode virar uma fila de consultas ao SGP.
   */
  static async invoiceCounts(contracts, { selected = null, selectedInvoices = null } = {}) {
    const hoje = new Date();
    const counts = new Map();
    await Promise.all(contracts.slice(0, MAX_COUNTED_CONTRACTS).map(async (item) => {
      const id = String(item.contract);
      try {
        let invoices = selectedInvoices;
        if (!(invoices && selected && id === String(selected))) {
          const filters = { contract: id, onlyOpen: true };
          ({ invoices } = await cachedLookup('invoices', filters, () => SgpService.listInvoices(filters)));
        }
        const open = (invoices ?? []).filter((invoice) => invoice && invoice.paid !== true);
        const overdue = open.filter((invoice) => invoice.dueDate && diasEntre(invoice.dueDate, hoje) > 0).length;
        counts.set(id, { openCount: open.length, overdueCount: overdue });
      } catch {
        // sem selo para este contrato
      }
    }));
    return counts;
  }

  /**
   * The whole panel for one conversation.
   *
   * `contract` is the operator's pick from "contracts found", and is exact: a
   * number that is not in the list selects nothing rather than falling back to
   * a guess. `document` is the manual search for an unknown number.
   */
  /**
   * The TeiaH risk the panel holds for this CPF/CNPJ (its last consultation),
   * for the badge at the top of the thread. Nothing here consults the TeiaH.
   * Admins only: the controller decides who gets it.
   *
   * @returns {Promise<{ risk: string, score: number|null, consultedAt: string|null } | null>}
   */
  static async teiahBadge(document) {
    const digits = String(document ?? '').replace(/\D/g, '');
    if (digits.length !== 11 && digits.length !== 14) return null;
    const client = await SgpClient.getByDocument(digits);
    const score = client?.teiah?.score;
    const risk = typeof score?.risk === 'string' ? score.risk.trim().slice(0, 40) : '';
    if (!risk) return null;
    return {
      risk,
      score: Number.isFinite(score.score) ? score.score : null,
      consultedAt: client.teiah.consultedAt ?? null
    };
  }

  static async build(conversationId, { contract: wanted = null, document = null } = {}) {
    const timings = {};
    const startedAt = Date.now();
    let conversation = await WaConversationService.get(conversationId);
    // Aberta a conversa antiga de um cliente que trocou de número: ela sai do
    // contrato aqui, e o módulo passa a tratá-la como número não vinculado.
    await timed(timings, 'bind', async () => {
      if (conversation.contract
        && (await WaConversationService.retireStaleBindings(conversation.contract)).includes(conversation.id)) {
        conversation = await WaConversationService.get(conversationId);
      }
      conversation = await WaConversationService.bindSubscriber(conversation);
    });

    const config = await SgpService.getConfig();
    const attendance = {
      conversationId: conversation.id,
      phone: conversation.wa_phone_e164 || null,
      pushName: conversation.push_name || null,
      contract: conversation.contract || null,
      deviceId: conversation.device_id || null,
      // The client with no contract this thread is bound to, by its `c:<id>` key.
      registration: !conversation.contract && conversation.sgp_contact_id ? `c:${conversation.sgp_contact_id}` : null,
      // `document`: ligada só pelo CPF que o cliente digitou, sem conferência.
      boundVia: conversation.bound_via || null
    };

    // Whether the TeiaH address check can be offered for a lead in this thread.
    const teiahReady = TeiahService.isReady(await TeiahService.getConfig().catch(() => null));

    if (!SgpService.isReady(config)) {
      return { ready: false, attendance, ticketEnabled: false, teiahReady };
    }

    // Conversa já ligada a um contrato e nenhuma escolha do atendente: o roteador
    // e as faturas daquele contrato começam já, sem esperar a lista de contratos
    // (que quase sempre confirma o mesmo). Se a escolha final for outra, descarta.
    const early = !wanted && !document && conversation.contract
      ? {
        contract: String(conversation.contract),
        router: timed(timings, 'router', () => this.router(conversation.contract, conversation)).catch(() => null),
        invoices: timed(timings, 'invoices', () => this.invoices(conversation.contract))
      }
      : null;
    const found = await this.findContracts(conversation, { document, timings });
    const contracts = found.contracts;
    const bound = found.registrations.find((entry) => entry.key === attendance.registration) ?? null;
    const selected = wanted
      ? SgpService.exactContract(contracts, wanted)
      : SgpService.pickContract(contracts, conversation.contract || found.link?.contract || null);

    const reuse = early && selected && String(selected.contract) === early.contract;
    const [router, invoices, contact, dunningPause] = await Promise.all([
      (reuse ? early.router : null) ?? timed(timings, 'router', () => this.router(selected?.contract ?? null, conversation)),
      reuse ? early.invoices : timed(timings, 'invoices', () => this.invoices(selected?.contract ?? null)),
      // O cadastro sincronizado: o id do cliente no SGP e, se o SGP nao mandou a cidade em partes, a cidade.
      selected && (!selected.clientId || !selected.addressParts?.city) ? SgpContact.getByContract(selected.contract) : null,
      selected ? WaDunningService.pauseFor(selected.contract) : null
    ]);
    const sgpUrl = SgpService.clientPageUrl(config, selected?.clientId || contact?.sgp_client_id);
    const counts = contracts.length > 1
      ? await timed(timings, 'counts', () => this.invoiceCounts(contracts, {
        selected: selected?.contract ?? null,
        selectedInvoices: invoices?.error ? null : invoices?.items ?? null
      }))
      : new Map();

    // Onde o tempo foi (só milissegundos por etapa, nada de dado do cliente). Uma
    // abertura lenta deixa uma linha no log; a resposta leva os números para o
    // operador ver qual etapa pesa no provedor dele.
    timings.total = Date.now() - startedAt;
    if (timings.total >= SLOW_PANEL_MS) {
      console.warn(`[sgp-panel] abertura lenta: ${JSON.stringify(timings)}`);
    }

    return {
      ready: true,
      timings,
      attendance: {
        ...attendance,
        clientName: selected?.name || found.link?.client_name || bound?.name || null,
        document: selected?.document || found.link?.document || bound?.document || null,
        matchedOn: found.matchedOn || null
      },
      contracts: {
        items: contracts.map((item) => ({ ...publicContract(item), ...(counts.get(String(item.contract)) ?? {}) })),
        selected: selected?.contract ?? null,
        // Cadastros no SGP que não têm contrato, para vincular pelo cadastro.
        registrations: found.registrations,
        // "you asked for one that is not here" is its own answer, not a guess.
        missing: Boolean(wanted && !selected),
        searched: found.searched,
        stale: found.stale,
        error: found.error
      },
      contract: publicContract(selected, storedParts(contact)),
      sgpUrl,
      router,
      invoices,
      // A régua parada para este contrato (comprovante recebido): a faixa
      // com "Retomar" no topo das faturas.
      dunningPause,
      ticketEnabled: config.ticketEnabled === true,
      ticketTypes: config.ticketTypes ?? [],
      ticketDefaultType: config.ticketOccurrenceType,
      teiahReady
    };
  }

  /**
   * The contract an action may touch, or a refusal.
   *
   * The browser names the contract, but the server decides whether it may: it
   * has to be the one this conversation is bound to, or one the lookup for
   * this conversation returned. Anything else is someone else's contract.
   */
  static async actionContract(conversationId, wanted, { document = null } = {}) {
    const conversation = await WaConversationService.get(conversationId);
    SgpService.requireReady(await SgpService.getConfig());
    const clean = String(wanted ?? '').trim() || conversation.contract || null;
    if (!clean) {
      throw new SgpError('sgp.error.contractRequired', { code: 'missing_contract', status: 400 });
    }
    if (clean === String(conversation.contract ?? '') && !document) {
      return { conversation, contract: clean };
    }
    const { contracts, error, cause, stale } = await this.findContracts(conversation, { document });
    // Nothing the server could check against — or only the stored link standing
    // in for a lookup that failed — is not a list to authorise from.
    if (error && (contracts.length === 0 || stale)) throw cause;
    if (!SgpService.exactContract(contracts, clean)) {
      throw new SgpError('sgp.error.contractNotInConversation', {
        code: 'contract_not_in_conversation',
        status: 409
      });
    }
    return { conversation, contract: clean };
  }

  /** Esquece as consultas guardadas deste provedor: algo no contrato acabou de mudar. */
  static forgetLookups() {
    lookupCache.invalidate();
  }

  /** The operator's correction: this thread belongs to that contract. */
  static async bind(conversationId, { contract, document = null }) {
    // A client with no contract: bound by its registration, `c:<id>`, which has
    // to be one this conversation's own lookup returned.
    const registration = String(contract ?? '').trim();
    if (/^c:\d+$/.test(registration)) {
      const conversation = await WaConversationService.get(conversationId);
      SgpService.requireReady(await SgpService.getConfig());
      const { registrations } = await this.findContracts(conversation, { document });
      if (!registrations.some((entry) => entry.key === registration)) {
        throw new SgpError('sgp.error.contractNotInConversation', { code: 'contract_not_in_conversation', status: 409 });
      }
      await WaConversationService.linkSubscriber(conversation.id, { contract: registration });
      this.forgetLookups();
      return this.build(conversation.id);
    }
    const { conversation, contract: clean } = await this.actionContract(conversationId, contract, { document });
    const [first] = await SgpLink.getByContract(clean);
    await WaConversation.update(conversation.id, {
      contract: clean,
      device_id: first?.device_id ?? null,
      // O atendente vinculou e confirmou: deixa de ser só por CPF, e a regra do
      // "cliente trocou de número" (`retireStaleBindings`) não o desfaz.
      bound_via: 'operator',
      unlinked_at: null
    });
    this.forgetLookups();
    return this.build(conversation.id, { contract: clean });
  }

  /** O atendente desvincula a conversa: ela passa a "não vinculada" e fica assim. */
  static async unbind(conversationId) {
    const conversation = await WaConversationService.unlinkSubscriber(conversationId);
    this.forgetLookups();
    return this.build(conversation.id);
  }

  static async unlock(conversationId, { contract }) {
    const { contract: clean } = await this.actionContract(conversationId, contract);
    const result = await SgpService.requestTrustUnlock({ contract: clean });
    // O contrato muda de situação no SGP: a próxima abertura lê de novo.
    this.forgetLookups();
    return { contract: clean, message: result.message };
  }

  /** Tira a pausa da régua de um contrato desta conversa. */
  static async resumeDunning(conversationId, { contract }) {
    const { contract: clean } = await this.actionContract(conversationId, contract);
    await WaDunningService.resume(clean);
    return { contract: clean, dunningPause: null };
  }

  /**
   * The billing text for this subscriber's invoice, for the operator to read
   * before sending — never sent from here.
   *
   * The same three rules as a dunning campaign, because it is the same text:
   * the template declares whether it is a reminder (`modeloEhLembrete`), the
   * invoice is `maisAntigaEmAberto`'s, and a variable with no value refuses
   * the whole text (`renderCobranca`) instead of handing the operator a
   * "PIX: " with nothing after it.
   */
  static async secondCopy(conversationId, { contract, template }) {
    const { contract: clean } = await this.actionContract(conversationId, contract);
    const { body } = await WaTemplateService.resolveBody(template);

    const [link] = await SgpLink.getByContract(clean);
    let name = link?.client_name || null;
    if (!name) {
      const { contracts } = await SgpService.lookupCustomer({ contract: clean });
      name = SgpService.exactContract(contracts, clean)?.name || null;
    }

    const hoje = new Date();
    const { invoices } = await SgpService.listInvoices({ contract: clean, onlyOpen: true });
    const { fatura, soFuturas } = maisAntigaEmAberto(invoices, hoje, modeloEhLembrete(body));
    if (!fatura) {
      throw new WaError(
        soFuturas ? 'whatsapp.error.secondCopyFutureOnly' : 'whatsapp.error.secondCopyNoInvoice',
        { code: soFuturas ? 'future_only' : 'no_invoice', status: 409 }
      );
    }
    // O link do Messenger é de uso único e vai no texto que o operador vai enviar.
    const vars = { ...variaveisDeCobranca(fatura, name, hoje), ...(await MessengerLinkTokenService.varsForTemplate(body, clean)) };
    const text = renderCobranca(body, vars);
    if (text === null) {
      throw new WaError('whatsapp.error.secondCopyIncomplete', { code: 'template_incomplete', status: 409 });
    }
    return { contract: clean, invoiceId: fatura.id ?? null, text };
  }

  /**
   * "Enviar na conversa": uma fatura em aberto vai ao cliente em mensagens
   * separadas — o resumo com o link do boleto, depois o PIX sozinho e a linha
   * digitável sozinha, para o cliente copiar só o código no celular.
   *
   * Nada do que vai na mensagem vem do navegador: o contrato passa pela mesma
   * conferência das outras ações (`actionContract`) e a fatura é relida do
   * SGP pelo id, entre as em aberto daquele contrato. Um operador não manda a
   * fatura de outro assinante, nem um código que ele mesmo digitou.
   */
  static async sendInvoice(conversationId, { contract, invoiceId }, { userId = null, req = null } = {}) {
    const { contract: clean } = await this.actionContract(conversationId, contract);
    const wanted = String(invoiceId ?? '').trim();
    const { invoices } = await SgpService.listInvoices({ contract: clean, onlyOpen: true });
    const fatura = wanted
      ? invoices.find((entry) => entry.id !== null && entry.id !== undefined && String(entry.id) === wanted)
      : null;
    if (!fatura) throw new WaError('whatsapp.error.invoiceNotFound', { code: 'invoice_not_found', status: 404 });

    const t = (chave, vars) => translate(DEFAULT_LOCALE, chave, vars);
    const pix = String(fatura.pix ?? '').trim();
    const linha = String(fatura.digitableLine ?? '').trim();
    const link = String(fatura.link ?? '').trim();
    if (!pix && !linha && !link) {
      throw new WaError('whatsapp.error.invoiceNoCodes', { code: 'invoice_no_codes', status: 409 });
    }

    const resumo = [t('whatsapp.invoiceSend.summary', { amount: comoReal(fatura.amount), dueDate: comoDataBr(fatura.dueDate) })];
    if (link) resumo.push('', t('whatsapp.bot.invoiceLink', { value: link }));
    if (pix || linha) resumo.push('', t('whatsapp.invoiceSend.codesFollow'));
    const corpos = [resumo.join('\n'), pix, linha].filter(Boolean);

    // Na ordem, uma de cada vez: o cliente tem de ler o resumo antes dos códigos.
    const messages = [];
    for (const body of corpos) {
      // eslint-disable-next-line no-await-in-loop -- a ordem das mensagens importa
      const message = await WaSendService.enqueue({ conversationId, body, userId, source: 'operator' });
      messages.push(WaSendService.publicMessage(message, await WaSendService.namesFor([message])));
    }

    const auditoria = {
      action: AuditLog.ACTIONS.WHATSAPP_INVOICE_SENT,
      subjectType: 'wa_conversation',
      subjectId: conversationId,
      // Os códigos ficam fora da trilha: são o que paga a conta, não o que se audita.
      detail: { contract: clean, invoiceId: String(fatura.id), messages: messages.length }
    };
    if (req) await AuditLog.fromRequest(req, auditoria);
    else await AuditLog.record({ ...auditoria, actorUserId: userId, actorUsername: null });
    return { contract: clean, invoiceId: String(fatura.id), messages };
  }

  /**
   * "This number is theirs": the conversation's phone becomes the manual phone
   * of a contract the server found for it. The write, its normalisation and
   * its refusals are the billing screen's own (`setSubscriberPhone`).
   */
  static async savePhone(conversationId, { contract }) {
    const { conversation, contract: clean } = await this.actionContract(conversationId, contract);
    // Gravar este número no cadastro de um contrato que só o CPF digitado ligou
    // deixaria quem sabe o CPF de outra pessoa receber as cobranças dela.
    if (conversation.bound_via === 'document') {
      throw new WaError('whatsapp.error.bindingUnverified', { code: 'binding_unverified', status: 409 });
    }
    if (!conversation.wa_phone_e164) {
      throw new WaError('whatsapp.error.invalidPhone', { code: 'invalid_phone', status: 400 });
    }
    await WaBillingService.setSubscriberPhone(clean, conversation.wa_phone_e164);
    this.forgetLookups();
    return this.build(conversation.id, { contract: clean });
  }

  static async ticket(
    conversationId,
    { contract, content, note, occurrenceType = null },
    { userId = null } = {}
  ) {
    const { conversation, contract: clean } = await this.actionContract(conversationId, contract);
    const result = await SgpService.openTicket({
      contract: clean, content, note, occurrenceType
    });
    // Chamado aberto: o que o SGP devolve do contrato pode ter mudado.
    this.forgetLookups();

    // O chamado já está aberto no SGP: avisar o cliente é um extra, e uma
    // falha aqui não pode virar "falha ao abrir o chamado".
    let notified = false;
    try {
      const config = await SgpService.getConfig();
      if (config.ticketNotifyCustomer !== false && conversation.wa_phone_e164) {
        const [link] = await SgpLink.getByContract(clean);
        const name = link?.client_name || conversation.push_name || '';
        const body = renderTicketOpenedMessage(config.ticketOpenedMessage, {
          nome: name,
          primeiro_nome: String(name).trim().split(/\s+/)[0] || '',
          contrato: clean,
          protocolo: result.ticket ? `#${result.ticket}` : '',
          tipo: result.typeLabel || ''
        });
        if (body) {
          await WaSendService.enqueue({ conversationId, body, userId, source: 'operator' });
          notified = true;
        }
      }
    } catch (error) {
      console.error('Aviso de chamado aberto não enviado:', error?.message || error);
    }
    return { ...result, notified };
  }
}

/**
 * O texto do aviso de chamado aberto, com `{variavel}` trocada pelo valor.
 * Variável vazia some junto com os parênteses/espaços que a cercavam, para
 * não sobrar "chamado  ()" quando o SGP não devolveu protocolo ou o tipo.
 */
export function renderTicketOpenedMessage(template, vars) {
  return String(template ?? '')
    .replace(/\{(\w+)\}/g, (_, key) => String(vars[key] ?? ''))
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]+([,.!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export default WaSubscriberPanelService;
