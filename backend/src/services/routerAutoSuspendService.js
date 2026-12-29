import AppState from '../models/AppState.js';
import AuditLog from '../models/AuditLog.js';
import Router from '../models/Router.js';
import SgpService from './sgpService.js';
import WaBillingService from './waBillingService.js';
import RouterService, { clientFor } from './routerService.js';
import { RouterError, PPP_NAME } from './routerosClient.js';
import AsaasProviderService from './asaasProviderService.js';
import AsaasInvoiceService from './asaasInvoiceService.js';
import { getCharge } from './billing/asaasClient.js';
import { OPEN_STATUSES } from '../models/AsaasCharge.js';
import { currentTenantId } from '../config/tenantContext.js';
import { maisAntigaEmAberto, situacaoPorVencimento } from '../utils/wa/waCobranca.js';

/**
 * A suspensão automática por inadimplência dos clientes PPPoE.
 *
 * Quando o cliente passa N dias em atraso no SGP, o painel desativa o secret
 * dele na RB (e derruba a sessão); quando ele paga, religa sozinho. Tudo OPT-IN
 * e com travas que não dependem de disciplina de ninguém:
 *
 * 1. **Nasce desligada.** Ligar é salvar a config, e isso vai para a trilha.
 * 2. **Sem dado, sem ação.** Se o SGP recusa o contrato (`pacedInvoices` devolve
 *    null) ou não está pronto, nada é suspenso nem religado para ele.
 * 3. **Só suspende o que existe e está habilitado** em uma RB cadastrada. Nunca
 *    cria nada na RB.
 * 4. **Só religa o que ELE suspendeu.** O registro das suspensões automáticas
 *    mora em `app_state`; um secret que o operador já tinha desativado não entra
 *    nele, e um registrado que o operador religou à mão é só esquecido.
 * 5. Teto por passada (`maxPerRun`), uma passada por vez por provedor e lista de
 *    logins isentos.
 * 6. **Na dúvida, não corta.** Login que aponta para mais de um contrato, para
 *    mais de um secret (em qualquer RB, sem diferenciar caixa) ou que não pode
 *    ser conferido porque uma RB está fora do ar é AMBÍGUO: vai para a lista
 *    `ambiguous` e nunca é suspenso sozinho. Contrato cancelado não conta.
 * 7. Antes de suspender, a fatura vencida é relida na hora (no SGP e, se for do
 *    Asaas, no próprio gateway). Sem confirmação positiva, nada acontece.
 * 8. Disjuntor: se os candidatos de uma passada passam de uma fatia da base
 *    casada, ninguém é suspenso.
 *
 * Desligar a função interrompe as suspensões na hora, mas quem ELA suspendeu e
 * pagou continua sendo religado (se "religar sozinho" estiver marcado).
 *
 * Sem tabela nova de propósito: config, registro e última passada são chaves do
 * `app_state` do provedor.
 */

const CONFIG_KEY = 'router_autosuspend_config';
const STATE_KEY = 'router_autosuspend_state';
/**
 * Quem o operador religou à mão ganha carência: sem ela, um cliente ainda em
 * atraso (promessa de pagamento, por exemplo) voltaria a ser suspenso na
 * rodada seguinte, em até 3 horas, e religar à mão não serviria de nada.
 */
const PARDON_KEY = 'router_autosuspend_pardons';
export const PARDON_DAYS = 3;
const LAST_RUN_KEY = 'router_autosuspend_last_run';
const MANUAL_RUN_KEY = 'router_autosuspend_manual_run';

/** Intervalo mínimo entre duas passadas pedidas à mão. */
export const MANUAL_RUN_INTERVAL_MS = 10 * 60_000;

/** De quanto em quanto tempo o agendador roda a passada. */
export const RUN_INTERVAL_MS = 3 * 3600_000;
/** Quantos itens o registro de suspensões automáticas comporta. */
export const STATE_MAX = 2000;
/** Quantos contratos a prévia consulta no SGP, no máximo. */
export const PREVIEW_CONTRACTS = 1000;
const EXEMPT_MAX = 500;

export const DAYS_MIN = 1;
export const DAYS_MAX = 90;
export const PER_RUN_MIN = 1;
export const PER_RUN_MAX = 200;
export const SHARE_MIN = 1;
export const SHARE_MAX = 100;
/** Piso do disjuntor: abaixo disto a fatia não se aplica (base pequena). */
export const BREAKER_FLOOR = 10;
/** Quantos ambíguos a prévia e o resumo da passada listam. */
const AMBIGUOUS_MAX = 200;
/** Quantas faturas vencidas se tenta confirmar antes de desistir. */
const CONFIRM_TRIES = 5;

const invalid = () => new RouterError('routers.invalidInput', null, { status: 400, code: 'router_invalid_input' });
const refusal = (key, code, status = 409) => new RouterError(key, null, { status, code });

const loginKey = (login) => String(login ?? '').trim().toLowerCase();
const isDisabled = (secret) => ['true', 'yes'].includes(String(secret.disabled));

export function defaultConfig() {
  return { enabled: false, daysOverdue: 10, maxPerRun: 20, maxSharePercent: 20, autoReactivate: true, exemptLogins: [] };
}

/** Valida a config do corpo (tipos estritos). Falta de chave vale o padrão; tipo errado é 400. */
export function parseConfig(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  const base = defaultConfig();
  const pick = (key) => (body[key] === undefined ? base[key] : body[key]);
  const enabled = pick('enabled');
  const autoReactivate = pick('autoReactivate');
  const daysOverdue = pick('daysOverdue');
  const maxPerRun = pick('maxPerRun');
  const exempt = pick('exemptLogins');
  const maxSharePercent = pick('maxSharePercent');
  if (!Number.isInteger(maxSharePercent) || maxSharePercent < SHARE_MIN || maxSharePercent > SHARE_MAX) throw invalid();
  if (typeof enabled !== 'boolean' || typeof autoReactivate !== 'boolean') throw invalid();
  if (!Number.isInteger(daysOverdue) || daysOverdue < DAYS_MIN || daysOverdue > DAYS_MAX) throw invalid();
  if (!Number.isInteger(maxPerRun) || maxPerRun < PER_RUN_MIN || maxPerRun > PER_RUN_MAX) throw invalid();
  if (!Array.isArray(exempt) || exempt.length > EXEMPT_MAX) throw invalid();
  const seen = new Set();
  const exemptLogins = [];
  for (const item of exempt) {
    if (typeof item !== 'string') throw invalid();
    const login = item.trim();
    if (!PPP_NAME.test(login)) throw invalid();
    if (seen.has(login.toLowerCase())) continue;
    seen.add(login.toLowerCase());
    exemptLogins.push(login);
  }
  return { enabled, daysOverdue, maxPerRun, maxSharePercent, autoReactivate, exemptLogins };
}

async function readJson(key, fallback) {
  try {
    const parsed = JSON.parse((await AppState.get(key)) || 'null');
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

const writeJson = (key, value) => AppState.upsert(key, JSON.stringify(value));

async function readPardons(now = new Date()) {
  const raw = await readJson(PARDON_KEY, {});
  const live = {};
  for (const [key, until] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    if (new Date(until).getTime() > now.getTime()) live[key] = until;
  }
  return live;
}

async function addPardon(login, now = new Date()) {
  const pardons = await readPardons(now);
  pardons[loginKey(login)] = new Date(now.getTime() + PARDON_DAYS * 24 * 3_600_000).toISOString();
  await writeJson(PARDON_KEY, pardons);
}

async function readRegistry() {
  const list = await readJson(STATE_KEY, []);
  return Array.isArray(list) ? list.filter((item) => item && item.routerId && item.login) : [];
}

const sameEntry = (entry, routerId, login) => Number(entry.routerId) === Number(routerId) && loginKey(entry.login) === loginKey(login);
const entryKey = (entry) => JSON.stringify([Number(entry.routerId), entry.login, entry.secretId ?? null]);

/** A entrada do registro que é DESTE secret: mesma RB e o mesmo id ou o nome exato. */
const entryFor = (registry, routerId, secret) => registry.find((entry) => sameEntry(entry, routerId, secret.name)
  && (entry.secretId === secret.id || entry.login === secret.name)) ?? null;

/**
 * Toda escrita do registro é leitura, mudança só do que é dela e gravação, em
 * fila por provedor: ninguém grava por cima com uma cópia velha.
 */
const registryQueues = new Map();
function mutateRegistry(change) {
  const tenantId = currentTenantId();
  const previous = registryQueues.get(tenantId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const list = await readRegistry();
    const changed = change(list);
    if (JSON.stringify(changed) !== JSON.stringify(list)) await writeJson(STATE_KEY, changed);
    return changed;
  });
  registryQueues.set(tenantId, next);
  return next;
}

const dropEntry = (entry) => mutateRegistry((list) => list.filter((item) => entryKey(item) !== entryKey(entry)));

/** Dias de atraso pelo dia do calendário no fuso do provedor, e não em UTC. */
const overdueDays = (invoice, now) => situacaoPorVencimento(invoice?.dueDate, now).daysOverdue;

/** O que a fatura vencida mais antiga diz, confirmado agora: `null` é "sem confirmação". */
async function confirmOverdue(contract, config, now) {
  const invoices = await WaBillingService.pacedInvoices(contract, true).catch(() => null);
  if (!Array.isArray(invoices)) return null;
  const overdue = invoices
    .filter((invoice) => invoice && !invoice.paid && overdueDays(invoice, now) >= config.daysOverdue)
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  for (const invoice of overdue.slice(0, CONFIRM_TRIES)) {
    if (invoice.source !== 'asaas') return { daysOverdue: overdueDays(invoice, now) };
    // A fatura do Asaas vem de uma cópia local: só vale se o gateway confirmar agora.
    try {
      // eslint-disable-next-line no-await-in-loop -- uma por vez, até a primeira confirmada
      const asaas = await AsaasProviderService.getConfig();
      // eslint-disable-next-line no-await-in-loop -- idem
      const live = await getCharge(invoice.id, AsaasInvoiceService.credentialFor(asaas));
      const days = overdueDays({ dueDate: live.dueDate || invoice.dueDate }, now);
      if (!live.deleted && OPEN_STATUSES.includes(live.status) && days >= config.daysOverdue) return { daysOverdue: days };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Decide, sem tocar em nada, quem suspender, quem religar e quem é ambíguo, a
 * partir do que a RB (`snapshot`) e o SGP (`read`) disseram.
 */
function buildPlan({ config, read, snapshot, registry, pardons }) {
  const exempt = new Set(config.exemptLogins.map(loginKey));
  const skipped = { alreadySuspended: 0, exempt: 0, pardoned: 0 };
  const suspend = [];
  const release = [];
  const ambiguous = [];
  let matched = 0;
  // Uma RB que já respondeu (ou onde há suspensos) e agora não responde pode ter o
  // mesmo login: sem conferir, ninguém é suspenso.
  const blind = snapshot.down.some((row) => row.last_ok_at || registry.some((entry) => Number(entry.routerId) === Number(row.id)));

  for (const [key, claimants] of read.claims) {
    const secrets = snapshot.byLogin.get(key) ?? [];
    if (secrets.length === 0) continue;
    matched += secrets.length;
    let reason = null;
    if (claimants.length > 1) reason = 'multiple_contracts';
    else if (secrets.length > 1) reason = 'multiple_secrets';
    else if (claimants[0].state === 'disputed') reason = 'contract_state';
    else if (blind) reason = 'router_unreachable';
    const strict = reason !== null && reason !== 'router_unreachable';
    const overdue = claimants.map((c) => read.verdicts.get(c.contract)).find((v) => v?.overdue) ?? null;
    let report = false;

    for (const { router, secret } of secrets) {
      const entry = entryFor(registry, router.id, secret);
      if (entry && secret.disabled && config.autoReactivate) {
        // Ambíguo: só se religa o que o próprio serviço suspendeu, com o mesmo id, e com o contrato DELE em dia.
        const verdict = read.verdicts.get(strict ? entry.contract : claimants[0].contract);
        if (verdict && !verdict.overdue) {
          if (!strict || entry.secretId === secret.id) { release.push({ router, secret, entry }); continue; }
          report = true;
        }
      }
      if (!overdue) continue;
      if (exempt.has(key)) { skipped.exempt += 1; continue; }
      if (pardons[key] && !secret.disabled) { skipped.pardoned += 1; continue; }
      if (secret.disabled) {
        if (!entry) skipped.alreadySuspended += 1;
        continue;
      }
      if (reason) { report = true; continue; }
      suspend.push({ router, secret, verdict: overdue });
    }

    if (report && reason) {
      ambiguous.push({
        login: secrets[0].secret.name,
        reason,
        contracts: claimants.map((c) => c.contract),
        secrets: secrets.map(({ router, secret }) => ({ routerId: router.id, routerName: router.name, login: secret.name }))
      });
    }
  }
  const limit = Math.max(BREAKER_FLOOR, Math.floor((matched * config.maxSharePercent) / 100));
  const breaker = { tripped: suspend.length > limit, candidates: suspend.length, matched, limit };
  return { suspend, release, ambiguous: ambiguous.slice(0, AMBIGUOUS_MAX), skipped, breaker };
}

/** Autoria de sistema: o robô, sem requisição. O detalhe nunca leva senha. */
function auditSystem(action, router, detail) {
  return AuditLog.record({
    action,
    actorKind: 'system',
    subjectType: 'router',
    subjectId: router.id,
    detail: { routerId: router.id, login: detail.login, contract: detail.contract ?? null, daysOverdue: detail.daysOverdue ?? null }
  });
}

class RouterAutoSuspendService {
  static running = new Set();

  static async getConfig() {
    const saved = await readJson(CONFIG_KEY, {});
    try {
      return parseConfig({ ...defaultConfig(), ...(saved && typeof saved === 'object' ? saved : {}) });
    } catch {
      // Config ilegível volta ao padrão, que é desligado: na dúvida, não age.
      return defaultConfig();
    }
  }

  static async saveConfig(body) {
    const config = parseConfig(body);
    await writeJson(CONFIG_KEY, config);
    return config;
  }

  static async lastRun() {
    return readJson(LAST_RUN_KEY, null);
  }

  /** Os logins suspensos automaticamente nesta RB (minúsculos), para a lista de clientes. */
  static async suspendedLogins(routerId) {
    const registry = await readRegistry();
    return new Set(registry.filter((item) => Number(item.routerId) === Number(routerId)).map((item) => loginKey(item.login)));
  }

  static async sgpReady() {
    try { return SgpService.isReady(await SgpService.getConfig()); } catch { return false; }
  }

  static async status() {
    const [config, lastRun, registry, routers, sgpReady] = await Promise.all([
      this.getConfig(), this.lastRun(), readRegistry(), Router.list(), this.sgpReady()
    ]);
    const names = new Map(routers.map((row) => [Number(row.id), row.name]));
    const suspended = registry.map((item) => ({
      routerId: item.routerId,
      routerName: names.get(Number(item.routerId)) ?? null,
      login: item.login,
      contract: item.contract ?? null,
      clientName: item.clientName ?? null,
      daysOverdue: item.daysOverdue ?? null,
      since: item.since ?? null
    }));
    return { config, lastRun, suspended, sgpReady };
  }

  /** Barato, para o agendador: só responde sim com a função ligada, o SGP pronto e o intervalo vencido. */
  static async due(lastAt, now = new Date()) {
    const config = await this.getConfig();
    // Desligada, a passada ainda roda para religar quem a própria função suspendeu.
    if (!config.enabled && !(config.autoReactivate && (await readRegistry()).length > 0)) return false;
    if (this.running.has(currentTenantId())) return false;
    if (!(await this.sgpReady())) return false;
    if (!lastAt) return true;
    const last = Date.parse(lastAt);
    return !Number.isFinite(last) || now.getTime() - last >= RUN_INTERVAL_MS;
  }

  /** O que as RBs têm hoje: `login em minúsculas` → [{router, secret}]. RB fora do ar entra em `down`. */
  static async loadSecrets() {
    const rows = await Router.list();
    const byLogin = new Map();
    const byRouter = new Map();
    const down = [];
    for (const row of rows) {
      let secrets;
      try {
        // eslint-disable-next-line no-await-in-loop -- uma RB por vez, sem martelar a rede do provedor
        secrets = await clientFor(row).listSecrets();
      } catch {
        down.push(row);
        continue;
      }
      const list = secrets.map((secret) => ({ id: secret['.id'], name: secret.name, disabled: isDisabled(secret) }));
      byRouter.set(Number(row.id), list);
      for (const secret of list) {
        const key = loginKey(secret.name);
        if (!key) continue;
        if (!byLogin.has(key)) byLogin.set(key, []);
        byLogin.get(key).push({ router: row, secret });
      }
    }
    return { byLogin, byRouter, down, unreachable: down.length, routerIds: new Set(rows.map((row) => Number(row.id))) };
  }

  /**
   * Lê o SGP, contrato por contrato. Devolve quem reivindica cada login
   * (`claims`, sem os cancelados) e o veredito de cada contrato consultado.
   * Contrato recusado pelo SGP não tem veredito: sem dado, sem ação.
   * Só consulta quem importa: login que está numa RB ou no registro.
   */
  static async readVerdicts({ config, byLogin, registry, now, limit = null, onlyRegistered = false }) {
    const skipped = { noLogin: 0, notOnRouter: 0, sgpRefused: 0, cancelled: 0 };
    const registered = new Set(registry.map((item) => loginKey(item.login)));
    const claims = new Map();
    const relevant = [];
    for (const subscriber of await WaBillingService.subscribers()) {
      const key = loginKey(subscriber.login);
      if (!key) { skipped.noLogin += 1; continue; }
      if (!byLogin.has(key) && !registered.has(key)) { skipped.notOnRouter += 1; continue; }
      if (subscriber.state === 'cancelled') { skipped.cancelled += 1; continue; }
      if (!claims.has(key)) claims.set(key, []);
      claims.get(key).push({ contract: subscriber.contract, state: subscriber.state ?? null });
      if (!onlyRegistered || registered.has(key)) relevant.push(subscriber);
    }
    const verdicts = new Map();
    let truncated = false;
    let checked = 0;
    for (const subscriber of relevant) {
      if (limit !== null && checked >= limit) { truncated = true; break; }
      // eslint-disable-next-line no-await-in-loop -- uma ida ao SGP por contrato, no ritmo de WaBillingService
      const invoices = await WaBillingService.pacedInvoices(subscriber.contract, checked > 0).catch(() => null);
      checked += 1;
      if (!Array.isArray(invoices)) { skipped.sgpRefused += 1; continue; }
      const { fatura } = maisAntigaEmAberto(invoices, now, false);
      const days = fatura ? overdueDays(fatura, now) : 0;
      const overdue = days >= config.daysOverdue;
      verdicts.set(subscriber.contract, {
        contract: subscriber.contract,
        clientName: subscriber.clientName ?? null,
        overdue,
        daysOverdue: overdue ? days : null,
        amount: overdue ? (fatura.amount ?? null) : null
      });
    }
    return { claims, verdicts, skipped, checked, truncated };
  }

  /**
   * A prévia: o que uma passada suspenderia agora. Não toca na RB nem no
   * estado, nem na trilha.
   */
  static async preview({ now = new Date() } = {}) {
    await this.requireSgp();
    const config = await this.getConfig();
    const registry = await readRegistry();
    const snapshot = await this.loadSecrets();
    const read = await this.readVerdicts({ config, byLogin: snapshot.byLogin, registry, now, limit: PREVIEW_CONTRACTS });
    const plan = buildPlan({ config, read, snapshot, registry, pardons: await readPardons(now) });
    const candidates = plan.suspend.slice(0, config.maxPerRun).map(({ router, secret, verdict }) => ({
      routerId: router.id,
      routerName: router.name,
      login: secret.name,
      contract: verdict.contract,
      clientName: verdict.clientName,
      daysOverdue: verdict.daysOverdue,
      amount: verdict.amount
    }));
    return {
      candidates,
      checked: read.checked,
      truncated: read.truncated || plan.suspend.length > candidates.length,
      skipped: { ...read.skipped, ...plan.skipped },
      ambiguous: plan.ambiguous,
      breaker: plan.breaker
    };
  }

  static async requireSgp() {
    if (!(await this.sgpReady())) throw refusal('routers.autosuspend.sgpNotReady', 'sgp_not_ready');
  }

  /** Uma passada de verdade: suspende quem passou do prazo e religa quem regularizou. */
  static async run({ manual = false, now = new Date() } = {}) {
    const tenantId = currentTenantId();
    if (this.running.has(tenantId)) throw refusal('routers.autosuspend.alreadyRunning', 'already_running');
    this.running.add(tenantId);
    try {
      const config = await this.getConfig();
      if (!config.enabled && !(config.autoReactivate && (await readRegistry()).length > 0)) {
        throw refusal('routers.autosuspend.notEnabled', 'not_enabled');
      }
      await this.requireSgp();
      if (manual) {
        const last = Date.parse(await readJson(MANUAL_RUN_KEY, null));
        if (Number.isFinite(last) && now.getTime() - last < MANUAL_RUN_INTERVAL_MS) {
          throw refusal('routers.autosuspend.runTooSoon', 'run_too_soon', 429);
        }
        await writeJson(MANUAL_RUN_KEY, now.toISOString());
      }
      const result = await this.pass({ config, now });
      await writeJson(LAST_RUN_KEY, { at: now.toISOString(), ...result, manual: Boolean(manual) });
      return result;
    } finally {
      this.running.delete(tenantId);
    }
  }

  /**
   * Fecha no registro o que a RB desmente: secret religado à mão (ganha
   * carência) ou apagado. RB fora do ar ou que devolve lista vazia não prova
   * nada, e o registro dela fica como está.
   */
  static async reconcile(snapshot, now) {
    const pardoned = [];
    const confirmed = [];
    await mutateRegistry((list) => list.flatMap((entry) => {
      const routerId = Number(entry.routerId);
      if (!snapshot.routerIds.has(routerId)) return []; // a RB foi excluída
      const secrets = snapshot.byRouter.get(routerId);
      if (!secrets || secrets.length === 0) return [entry];
      const byId = secrets.find((s) => s.id === entry.secretId);
      const found = (byId && loginKey(byId.name) === loginKey(entry.login) ? byId : null)
        ?? secrets.find((s) => s.name === entry.login)
        ?? secrets.find((s) => loginKey(s.name) === loginKey(entry.login));
      if (!found) return byId ? [entry] : []; // renomeado fica; sumiu, fecha
      if (!found.disabled) {
        if (!entry.pending) pardoned.push(entry.login);
        return [];
      }
      if (!entry.pending) return [entry];
      // A suspensão de resultado desconhecido aconteceu: confirma.
      const { pending: _pending, ...done } = entry;
      confirmed.push(done);
      return [done];
    }));
    for (const login of pardoned) {
      // eslint-disable-next-line no-await-in-loop -- poucos
      await addPardon(login, now);
    }
    for (const entry of confirmed) {
      // eslint-disable-next-line no-await-in-loop -- poucos
      await auditSystem(AuditLog.ACTIONS.ROUTER_AUTO_SUSPENDED, { id: entry.routerId }, entry);
    }
  }

  static async pass({ config, now }) {
    const result = { suspended: 0, reactivated: 0, checked: 0, failed: 0, truncated: false };

    // 1. O que a RB diz hoje, e o registro conferido com ela.
    const first = await this.loadSecrets();
    result.failed += first.unreachable;
    await this.reconcile(first, now);

    // 2. O SGP, ao vivo, ritmado. Sem dado, sem veredito.
    const read = await this.readVerdicts({
      config, byLogin: first.byLogin, registry: await readRegistry(), now, onlyRegistered: !config.enabled
    });
    result.checked = read.checked;

    // 3. As ações, com a RB relida para decidir sobre o que ela tem AGORA.
    const second = await this.loadSecrets();
    result.failed += Math.max(0, second.unreachable - first.unreachable);
    const registry = await readRegistry();
    const plan = buildPlan({ config, read, snapshot: second, registry, pardons: await readPardons(now) });
    result.skipped = { ...read.skipped, ...plan.skipped, unconfirmed: 0 };
    result.ambiguous = plan.ambiguous;

    for (const item of plan.release) {
      // eslint-disable-next-line no-await-in-loop -- a config vale a cada ação
      if (!(await this.getConfig()).autoReactivate) break;
      // eslint-disable-next-line no-await-in-loop -- uma ação por vez
      await this.reactivate(item, result);
    }

    if (!config.enabled) return result;
    if (plan.breaker.tripped) {
      const { candidates, matched, limit } = plan.breaker;
      result.aborted = { reason: 'breaker', candidates, matched, limit };
      await AuditLog.record({
        action: AuditLog.ACTIONS.ROUTER_AUTOSUSPEND_ABORTED,
        actorKind: 'system',
        subjectType: 'router_autosuspend',
        detail: result.aborted
      });
      return result;
    }

    let held = registry.length;
    for (const item of plan.suspend) {
      // Desligar no meio da passada interrompe as suspensões na hora.
      // eslint-disable-next-line no-await-in-loop -- a config vale a cada ação
      const current = await this.getConfig();
      if (!current.enabled) break;
      if (current.exemptLogins.some((login) => loginKey(login) === loginKey(item.secret.name))) continue;
      if (result.suspended >= current.maxPerRun || held >= STATE_MAX) { result.truncated = true; break; }
      // eslint-disable-next-line no-await-in-loop -- relê a fatura na hora de cortar
      const confirmed = await confirmOverdue(item.verdict.contract, current, now);
      if (!confirmed) { result.skipped.unconfirmed += 1; continue; }
      // A confirmação leva uma ida ao SGP: a função pode ter sido desligada nela.
      // eslint-disable-next-line no-await-in-loop -- idem
      if (!(await this.getConfig()).enabled) break;
      // eslint-disable-next-line no-await-in-loop -- uma ação por vez
      if (await this.suspend(item, confirmed, result)) held += 1;
    }
    return result;
  }

  /** O secret, agora: `disabled`, `enabled`, `absent` ou `unknown` (a RB não provou nada). */
  static async secretState(router, secretId, name) {
    try {
      const secrets = await clientFor(router).listSecrets();
      if (secrets.length === 0) return 'unknown';
      const found = secrets.find((item) => item['.id'] === secretId && loginKey(item.name) === loginKey(name));
      if (!found) return 'absent';
      return isDisabled(found) ? 'disabled' : 'enabled';
    } catch {
      return 'unknown';
    }
  }

  /** Suspende um candidato. Devolve se ele ficou no registro. */
  static async suspend({ router, secret, verdict }, { daysOverdue }, result) {
    // Relido agora: se um operador desativou (ou o id mudou de dono) enquanto se conferia, não é nosso.
    if (await this.secretState(router, secret.id, secret.name) !== 'enabled') return false;
    // Registra ANTES de mexer na RB: uma queda no meio nunca deixa suspenso sem dono.
    const record = {
      routerId: router.id, login: secret.name, secretId: secret.id, contract: verdict.contract,
      clientName: verdict.clientName, daysOverdue, since: new Date().toISOString(), pending: true
    };
    await mutateRegistry((list) => [...list.filter((item) => entryKey(item) !== entryKey(record)), record]);
    try {
      await RouterService.setDisabled(router.id, secret.id, true);
    } catch {
      result.failed += 1;
      const state = await this.secretState(router, secret.id, secret.name);
      if (state === 'enabled' || state === 'absent') { await dropEntry(record); return false; }
      // Sem saber, o registro fica marcado; a próxima passada confere.
      if (state === 'unknown') return true;
      // Desativado, mas a sessão não caiu: a suspensão vale e fica registrada.
    }
    const { pending: _pending, ...done } = record;
    await mutateRegistry((list) => list.map((item) => (entryKey(item) === entryKey(record) ? done : item)));
    result.suspended += 1;
    await auditSystem(AuditLog.ACTIONS.ROUTER_AUTO_SUSPENDED, router, done);
    return true;
  }

  static async reactivate({ router, secret, entry }, result) {
    try {
      await RouterService.setDisabled(router.id, secret.id, false);
    } catch {
      result.failed += 1;
      return;
    }
    await dropEntry(entry);
    result.reactivated += 1;
    await auditSystem(AuditLog.ACTIONS.ROUTER_AUTO_REACTIVATED, router, entry);
  }

  /** O operador devolve o acesso à mão: religa na RB e tira do registro. */
  static async release(routerId, login) {
    const tenantId = currentTenantId();
    if (this.running.has(tenantId)) throw refusal('routers.autosuspend.alreadyRunning', 'already_running');
    this.running.add(tenantId);
    try {
      const matches = (await readRegistry()).filter((item) => sameEntry(item, routerId, login));
      const entry = matches.find((item) => item.login === login) ?? matches[0];
      const notFound = () => new RouterError('routers.clientNotFound', null, { status: 404, code: 'router_client_not_found' });
      if (!entry) throw notFound();
      const router = await Router.find(Number(routerId));
      if (router) {
        const secrets = await clientFor(router).listSecrets();
        // Lista vazia não prova que o secret sumiu: o registro fica.
        if (secrets.length === 0) throw notFound();
        const same = secrets.filter((item) => loginKey(item.name) === loginKey(entry.login));
        const secret = same.find((item) => item['.id'] === entry.secretId)
          ?? same.find((item) => item.name === entry.login)
          ?? (same.length === 1 ? same[0] : null);
        if (secret && isDisabled(secret)) await RouterService.setDisabled(router.id, secret['.id'], false);
      }
      await dropEntry(entry);
      await addPardon(entry.login);
      return { router, entry };
    } finally {
      this.running.delete(tenantId);
    }
  }

  /** A RB saiu do painel: o registro dela sai junto (na RB, os secrets ficam como estão). */
  static async forgetRouter(routerId) {
    await mutateRegistry((list) => list.filter((item) => Number(item.routerId) !== Number(routerId)));
  }

  /** Exclusão do titular (LGPD): tira a pessoa do registro, da última passada e das carências. */
  static async forgetPerson({ contracts = [], logins = [] } = {}) {
    const contractSet = new Set(contracts.map(String));
    const loginSet = new Set(logins.map(loginKey).filter(Boolean));
    await mutateRegistry((list) => list.filter((item) => !(contractSet.has(String(item.contract))
      || (!item.contract && loginSet.has(loginKey(item.login))))));
    const lastRun = await readJson(LAST_RUN_KEY, null);
    if (lastRun?.ambiguous?.length) {
      const ambiguous = lastRun.ambiguous.filter((item) => !loginSet.has(loginKey(item.login))
        && !item.contracts.some((contract) => contractSet.has(String(contract))));
      if (ambiguous.length !== lastRun.ambiguous.length) await writeJson(LAST_RUN_KEY, { ...lastRun, ambiguous });
    }
    const pardons = await readPardons();
    if (Object.keys(pardons).some((key) => loginSet.has(key))) {
      await writeJson(PARDON_KEY, Object.fromEntries(Object.entries(pardons).filter(([key]) => !loginSet.has(key))));
    }
  }
}

export default RouterAutoSuspendService;
