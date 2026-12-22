import { logSafe } from '../utils/logger.js';
import DeviceService from './deviceService.js';
import OutageIncidentService from './outageIncidentService.js';
import SgpService from './sgpService.js';
import WaSendService from './waSendService.js';
import { WaError } from './whatsappConfigService.js';
import { whatsappPhoneOf } from './contactProfileService.js';
import SgpContact from '../models/SgpContact.js';
import SgpLink from '../models/SgpLink.js';
import Setting from '../models/Setting.js';
import WaConversation from '../models/WaConversation.js';
import WaOptOut from '../models/WaOptOut.js';
import WhatsAppAccount from '../models/WhatsAppAccount.js';
import { tdb, tinsertReturningId } from '../config/database.js';
import { DEFAULT_LOCALE, translatorFor } from '../i18n/index.js';
import { normalizarTelefoneBr } from '../utils/wa/waDestino.js';

/** Assuntos que o assinante escolhe no assistente; o valor do corpo só é aceito se for chave daqui. */
const SUBJECTS = Object.freeze({
  no_internet: true, slow: true, wifi: true, billing: true, other: true
});
/** Melhor horário para o retorno. */
const PREFERRED_TIMES = Object.freeze({ morning: true, afternoon: true, evening: true });

const MAX_DESCRIPTION = 1000;
/** Quantos chamados abertos um contrato pode ter ao mesmo tempo. */
export const MAX_OPEN_PER_CONTRACT = 3;
/** Quantos a lista do assinante mostra. */
const PORTAL_LIST_LIMIT = 20;
/** Teto da lista do painel. */
const PANEL_LIST_LIMIT = 200;

const invalid = (key, code, status = 400) => new WaError(key, { code, status });
const has = (table, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key);

/**
 * Texto de uma pessoa, limpo: NFC, sem controles nem marcas de direção (só a
 * quebra de linha fica), no máximo uma linha em branco seguida e sem espaço nas pontas.
 */
const CONTROLES = /[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;
export function cleanText(value) {
  return String(value).normalize('NFC').replace(CONTROLES, '').replace(/\n{3,}/g, '\n\n').trim();
}

/** Teto de cada etapa lenta depois do chamado gravado. */
const STAGE_TIMEOUT_MS = 4000;

const toIso = (value) => (value ? new Date(value).toISOString() : null);

/** `2026-00412`: o ano da abertura e o id com cinco dígitos. Montado aqui, não guardado. */
export function protocolOf(row) {
  const year = new Date(row.created_at).getFullYear();
  return `${year}-${String(row.id).padStart(5, '0')}`;
}

/**
 * Os chamados que o assinante abre no portal. O contrato vem SEMPRE da ONT da
 * sessão e o estado da ONT é medido aqui: o navegador só diz o assunto, o texto,
 * o telefone de retorno e o melhor horário. O chamado local nasce primeiro; o
 * SGP, a nota interna e a ligação à queda em massa são extras que nunca o
 * impedem.
 */
class PortalTicketService {
  /** Teto de cada etapa lenta (ajustável nos testes). */
  static stageTimeoutMs = STAGE_TIMEOUT_MS;

  /** Ligado por padrão: só `'false'` desliga. */
  static async enabled() {
    return String(await Setting.getByKey('portalTickets') ?? 'true') !== 'false';
  }

  /** Os 20 mais novos do contrato, na forma que o portal mostra. */
  static async listForContract(contract) {
    if (!contract) return [];
    const rows = await tdb('portal_tickets').where({ contract: String(contract) })
      .orderBy('id', 'desc').limit(PORTAL_LIST_LIMIT);
    return rows.map((row) => ({
      id: row.id,
      protocol: protocolOf(row),
      subject: row.subject,
      status: row.status === 'resolved' ? 'resolved' : 'open',
      createdAt: toIso(row.created_at),
      resolvedAt: toIso(row.resolved_at)
    }));
  }

  /** online | offline | unknown, lido do aparelho agora. Falha de leitura é `unknown`. */
  static async measureOnt(deviceId) {
    try {
      const overview = await DeviceService.getPanelOverview(deviceId);
      return overview?.status === 'online' ? 'online' : overview?.status === 'offline' ? 'offline' : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /** Confere o corpo do pedido. Devolve os campos limpos ou lança o 400 certo. */
  static validate(body) {
    const input = body && typeof body === 'object' ? body : {};
    if (!has(SUBJECTS, input.subject)) throw invalid('portal.tickets.invalidSubject', 'invalid_subject');
    const subject = input.subject;

    let description = null;
    if (input.description !== undefined && input.description !== null) {
      if (typeof input.description !== 'string') throw invalid('portal.tickets.descriptionTooLong', 'description_too_long');
      const text = cleanText(input.description);
      if (text.length > MAX_DESCRIPTION) throw invalid('portal.tickets.descriptionTooLong', 'description_too_long');
      description = text || null;
    }

    let phone = null;
    if (input.phone !== undefined && input.phone !== null && String(input.phone).trim() !== '') {
      phone = typeof input.phone === 'string' ? normalizarTelefoneBr(cleanText(input.phone)) : '';
      if (!phone) throw invalid('portal.tickets.invalidPhone', 'invalid_phone');
    }

    let preferredTime = null;
    if (input.preferredTime !== undefined && input.preferredTime !== null && input.preferredTime !== '') {
      // Fora da lista, o horário é só ignorado: é um enfeite do retorno, não motivo para recusar o chamado.
      preferredTime = has(PREFERRED_TIMES, input.preferredTime) ? input.preferredTime : null;
    }
    return { subject, description, phone, preferredTime };
  }

  /**
   * O vínculo guardado do aparelho, só se ainda é do titular da sessão: um
   * vínculo de OUTRA conta é do dono anterior da ONT e não vale (mesma regra do
   * resolvedor do SGP). Sem consulta ao SGP.
   */
  static async cachedLink(deviceId, accountId) {
    const stored = await SgpLink.getByDeviceId(deviceId);
    if (!stored?.contract) return null;
    if (stored.account_id !== null && stored.account_id !== undefined && Number(stored.account_id) !== Number(accountId)) return null;
    return stored;
  }

  /** O vínculo para abrir o chamado: o do SGP e, com ele fora do ar, o guardado. */
  static async linkFor(deviceId, accountId) {
    try {
      const { link } = await SgpService.resolveDeviceContract(deviceId);
      if (link?.contract) return link;
    } catch {
      // SGP fora ou sem configuração: cai no vínculo guardado.
    }
    return this.cachedLink(deviceId, accountId);
  }

  /** Espera `promise` até o teto; passado dele, segue sem ela (que termina sozinha, sem lançar). */
  static async #bounded(promise) {
    const guarded = Promise.resolve(promise).catch((error) => {
      console.warn(`[chamados] etapa falhou: ${JSON.stringify(logSafe(error?.code || error?.message, 120))}`);
    });
    let timer;
    const limite = new Promise((resolve) => { timer = setTimeout(resolve, this.stageTimeoutMs); timer.unref?.(); });
    try {
      await Promise.race([guarded, limite]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Fila por contrato: um pedido de cada vez conferindo o limite (um só processo). */
  static #queues = new Map();

  static async #serialized(key, work) {
    const anterior = this.#queues.get(key) ?? Promise.resolve();
    const minha = anterior.catch(() => {}).then(work);
    const marca = minha.catch(() => {});
    this.#queues.set(key, marca);
    try {
      return await minha;
    } finally {
      if (this.#queues.get(key) === marca) this.#queues.delete(key);
    }
  }

  /**
   * Abre o chamado para a ONT da sessão (`accountId` é a conta da sessão). O
   * chamado local é gravado primeiro; medir a ONT, o SGP e a nota são etapas
   * com teto de tempo e nunca o impedem.
   */
  static async create({ deviceId, accountId, body }) {
    if (!(await this.enabled())) throw invalid('portal.tickets.disabled', 'tickets_disabled', 409);
    const { subject, description, phone, preferredTime } = this.validate(body);
    const link = await this.linkFor(deviceId, accountId);
    const contract = String(link?.contract ?? '');
    if (!contract) throw invalid('portal.tickets.noContract', 'no_contract', 404);

    // Conferir, gravar e reconferir andam em fila por contrato: no MySQL
    // (REPEATABLE READ) a releitura não enxerga o chamado de um pedido
    // concorrente, então só o banco não basta para fechar a corrida.
    const { id, now, incident } = await this.#serialized(contract, async () => {
      const abertos = async () => Number((await tdb('portal_tickets').where({ contract, status: 'open' }).count({ total: '*' }).first())?.total ?? 0);
      if (await abertos() >= MAX_OPEN_PER_CONTRACT) throw invalid('portal.tickets.limit', 'tickets_limit', 429);

      const incident = await OutageIncidentService.openForDevice(deviceId).catch(() => null);
      const now = new Date();
      const id = await tinsertReturningId('portal_tickets', {
        contract,
        client_name: link?.client_name ? String(link.client_name).slice(0, 255) : null,
        subject,
        description,
        phone,
        preferred_time: preferredTime,
        ont_status: 'unknown',
        status: 'open',
        incident_id: incident?.id ?? null,
        created_at: now
      });
      // Corrida: dois pedidos juntos passam da conferência de cima. Fica quem
      // chegou antes (id menor); o excedente se apaga e recebe o 429.
      const antesDeMim = Number((await tdb('portal_tickets').where({ contract, status: 'open' }).where('id', '<=', id).count({ total: '*' }).first())?.total ?? 0);
      if (antesDeMim > MAX_OPEN_PER_CONTRACT) {
        await tdb('portal_tickets').where({ id }).del();
        throw invalid('portal.tickets.limit', 'tickets_limit', 429);
      }
      return { id, now, incident };
    });
    const row = { id, created_at: now, contract, subject, description, phone, preferred_time: preferredTime, ont_status: 'unknown' };
    const protocol = protocolOf(row);

    await this.#bounded((async () => {
      row.ont_status = await this.measureOnt(deviceId);
      await tdb('portal_tickets').where({ id }).update({ ont_status: row.ont_status });
    })());
    await Promise.all([
      this.#bounded(this.#openInSgp(row, protocol)),
      this.#bounded(this.#leaveNote(row, protocol, link, incident))
    ]);
    return { id, protocol };
  }

  /** O texto do chamado no ERP e na nota: em português, o idioma do atendimento. */
  static #summary(row, protocol) {
    const t = translatorFor(DEFAULT_LOCALE);
    const linhas = [
      t('whatsapp.portalTicket.sgpHeader', { protocolo: protocol, assunto: t(`whatsapp.portalTicket.subject.${row.subject}`) }),
      t('whatsapp.portalTicket.ont', { estado: t(`whatsapp.portalTicket.ontStatus.${row.ont_status}`) })
    ];
    if (row.preferred_time) {
      linhas.push(t('whatsapp.portalTicket.time', { horario: t(`whatsapp.portalTicket.preferred.${row.preferred_time}`) }));
    }
    if (row.description) linhas.push(t('whatsapp.portalTicket.text', { texto: row.description }));
    return linhas.join('\n');
  }

  /** Abre o chamado também no SGP, se o provedor ligou isso. Falha ali não desfaz o local. */
  static async #openInSgp(row, protocol) {
    try {
      const config = await SgpService.getConfig();
      if (config.ticketEnabled !== true) return;
      const result = await SgpService.openTicket({
        contract: row.contract,
        content: this.#summary(row, protocol)
      });
      const sgpTicket = result?.ticket ? String(result.ticket).slice(0, 64) : null;
      if (sgpTicket) await tdb('portal_tickets').where({ id: row.id }).update({ sgp_ticket: sgpTicket });
    } catch (error) {
      console.warn(`[chamados] SGP não abriu o chamado ${protocol}: ${JSON.stringify(logSafe(error?.code || error?.message, 120))}`);
    }
  }

  /**
   * O telefone para falar com o assinante: SÓ o do cadastro (SGP) do contrato.
   * O que o cliente digitou no chamado é para o atendente ler, nunca destino.
   */
  static async #phoneFor(row, link) {
    const contact = await SgpContact.getByContract(row.contract).catch(() => null);
    return whatsappPhoneOf(link ?? null, contact).phone || null;
  }

  /**
   * Nota interna na conversa do assinante (conta de suporte): fica no histórico
   * para quem atender, e NADA sai para o cliente. Nunca lança.
   */
  static async #leaveNote(row, protocol, link, incident) {
    try {
      const phone = await this.#phoneFor(row, link);
      if (!phone) return;
      const account = await WhatsAppAccount.getForPurpose('support');
      if (!account) return;
      const t = translatorFor(DEFAULT_LOCALE);
      const conversation = await WaConversation.ensure({
        accountId: account.id,
        externalThreadId: `${phone}@s.whatsapp.net`,
        waPhone: phone,
        waLid: null,
        pushName: link?.client_name || null
      });
      const linhas = [t('whatsapp.portalTicket.noteHeader'), this.#summary(row, protocol)];
      if (incident) linhas.push(t('whatsapp.portalTicket.noteIncident', { no: incident.node_name || incident.node_id }));
      await WaSendService.enqueue({
        conversationId: conversation.id,
        body: linhas.join('\n'),
        isNote: true,
        userId: null,
        source: 'alert'
      });
    } catch (error) {
      console.warn(`[chamados] nota interna ${protocol}: ${JSON.stringify(logSafe(error?.code || error?.message, 120))}`);
    }
  }

  // ---------------------------------------------------------------- painel

  /** A linha como o painel mostra. `incidents` é o mapa id → nome do nó, lido em lote. */
  static #panelRow(row, incidents) {
    const incident = row.incident_id ? incidents.get(Number(row.incident_id)) : null;
    return {
      id: row.id,
      protocol: protocolOf(row),
      subject: row.subject,
      description: row.description ?? '',
      status: row.status === 'resolved' ? 'resolved' : 'open',
      contract: row.contract,
      clientName: row.client_name ?? null,
      phone: row.phone ?? null,
      preferredTime: row.preferred_time ?? null,
      ontStatus: ['online', 'offline'].includes(row.ont_status) ? row.ont_status : 'unknown',
      sgpTicket: row.sgp_ticket ?? null,
      incident: incident ? { id: Number(row.incident_id), nodeName: incident } : null,
      createdAt: toIso(row.created_at),
      resolvedAt: toIso(row.resolved_at),
      resolvedBy: row.resolved_by ?? null
    };
  }

  static async #incidentNames(rows) {
    const ids = [...new Set(rows.map((row) => Number(row.incident_id)).filter((id) => id > 0))];
    if (ids.length === 0) return new Map();
    const found = await tdb('outage_incidents').whereIn('id', ids).select('id', 'node_name', 'node_id');
    return new Map(found.map((item) => [Number(item.id), item.node_name || item.node_id]));
  }

  /** `status`: open (padrão), resolved ou all. `openCount` conta os abertos seja qual for o filtro. */
  static async list({ status } = {}) {
    const filtro = status === 'resolved' || status === 'all' ? status : 'open';
    const query = tdb('portal_tickets');
    if (filtro !== 'all') query.where({ status: filtro });
    const rows = await query.orderBy('id', 'desc').limit(PANEL_LIST_LIMIT);
    const incidents = await this.#incidentNames(rows);
    const aberto = await tdb('portal_tickets').where({ status: 'open' }).count({ total: '*' }).first();
    return {
      tickets: rows.map((row) => this.#panelRow(row, incidents)),
      openCount: Number(aberto?.total ?? 0)
    };
  }

  static async get(id) {
    const row = Number.isInteger(id) && id > 0 ? await tdb('portal_tickets').where({ id }).first() : null;
    if (!row) throw new WaError('whatsapp.error.portalTicketNotFound', { code: 'not_found', status: 404 });
    return row;
  }

  /**
   * Marca como resolvido e avisa o assinante. Só quem muda o status de `open`
   * avisa: dois cliques não mandam duas mensagens. O aviso nunca faz falhar o
   * resolver. Devolve `{ ticket, changed }`.
   */
  static async resolve(id, { username = null } = {}) {
    const row = await this.get(id);
    if (row.status === 'resolved') {
      return { ticket: await this.present(row), changed: false };
    }
    const mudou = await tdb('portal_tickets').where({ id: row.id, status: 'open' })
      .update({ status: 'resolved', resolved_at: new Date(), resolved_by: username ? String(username).slice(0, 255) : null });
    const atual = await this.get(id);
    if (mudou) await this.#notifyResolved(atual);
    return { ticket: await this.present(atual), changed: Boolean(mudou) };
  }

  static async present(row) {
    return this.#panelRow(row, await this.#incidentNames([row]));
  }

  /** "Seu chamado foi resolvido": pela conta de suporte, respeitando o pedido de não receber. Nunca lança. */
  static async #notifyResolved(row) {
    try {
      const [link] = await SgpLink.getByContract(row.contract);
      const phone = await this.#phoneFor(row, link ?? null);
      if (!phone) return false;
      if (await WaOptOut.isActive({ waPhone: phone, category: 'service' })) return false;
      const account = await WhatsAppAccount.getForPurpose('support');
      if (!account) return false;
      const conversation = await WaConversation.ensure({
        accountId: account.id,
        externalThreadId: `${phone}@s.whatsapp.net`,
        waPhone: phone,
        waLid: null,
        pushName: row.client_name || null
      });
      await WaSendService.enqueue({
        conversationId: conversation.id,
        body: translatorFor(DEFAULT_LOCALE)('whatsapp.portalTicket.resolvedNotice', { protocolo: protocolOf(row) }),
        userId: null,
        source: 'alert'
      });
      return true;
    } catch (error) {
      console.warn(`[chamados] aviso de resolvido ${row.id}: ${JSON.stringify(logSafe(error?.code || error?.message, 120))}`);
      return false;
    }
  }
}

export default PortalTicketService;
