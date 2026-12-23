import AppState from '../models/AppState.js';
import AuditLog from '../models/AuditLog.js';
import Router from '../models/Router.js';
import SgpService from './sgpService.js';
import WaBillingService from './waBillingService.js';
import RouterService, { clientFor } from './routerService.js';
import { RouterError, PPP_NAME } from './routerosClient.js';
import { currentTenantId } from '../config/tenantContext.js';
import { diasEntre, maisAntigaEmAberto } from '../utils/wa/waCobranca.js';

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
 *
 * Sem tabela nova de propósito: config, registro e última passada são três
 * chaves do `app_state` do provedor.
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

const invalid = () => new RouterError('routers.invalidInput', null, { status: 400, code: 'router_invalid_input' });
const refusal = (key, code, status = 409) => new RouterError(key, null, { status, code });

const loginKey = (login) => String(login ?? '').trim().toLowerCase();
const isDisabled = (secret) => ['true', 'yes'].includes(String(secret.disabled));

export function defaultConfig() {
  return { enabled: false, daysOverdue: 10, maxPerRun: 20, autoReactivate: true, exemptLogins: [] };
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
  return { enabled, daysOverdue, maxPerRun, autoReactivate, exemptLogins };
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
    if (!config.enabled) return false;
    if (this.running.has(currentTenantId())) return false;
    if (!(await this.sgpReady())) return false;
    if (!lastAt) return true;
    const last = Date.parse(lastAt);
    return !Number.isFinite(last) || now.getTime() - last >= RUN_INTERVAL_MS;
  }

  /** O que a RB tem hoje: `login em minúsculas` → [{router, client, secret}]. RB fora do ar entra em `unreachable`. */
  static async loadSecrets() {
    const rows = await Router.list();
    const byLogin = new Map();
    const reachable = new Set();
    let unreachable = 0;
    for (const row of rows) {
      const client = clientFor(row);
      let secrets;
      try {
        // eslint-disable-next-line no-await-in-loop -- uma RB por vez, sem martelar a rede do provedor
        secrets = await client.listSecrets();
      } catch {
        unreachable += 1;
        continue;
      }
      reachable.add(Number(row.id));
      for (const secret of secrets) {
        const key = loginKey(secret.name);
        if (!key) continue;
        const list = byLogin.get(key) ?? [];
        list.push({ router: row, secret: { id: secret['.id'], name: secret.name, disabled: isDisabled(secret) } });
        byLogin.set(key, list);
      }
    }
    return { byLogin, reachable, unreachable };
  }

  /**
   * Lê o SGP, contrato por contrato, e diz quais logins estão em atraso.
   * Só consulta quem importa: login que está numa RB ou no registro.
   */
  static async readVerdicts({ config, byLogin, registry, now, limit = null }) {
    const skipped = { noLogin: 0, notOnRouter: 0, alreadySuspended: 0, exempt: 0, sgpRefused: 0 };
    const registered = new Set(registry.map((item) => loginKey(item.login)));
    let subscribers = await WaBillingService.subscribers();
    const verdicts = new Map();
    let truncated = false;
    let checked = 0;
    const relevant = [];
    for (const subscriber of subscribers) {
      const key = loginKey(subscriber.login);
      if (!key) { skipped.noLogin += 1; continue; }
      if (!byLogin.has(key) && !registered.has(key)) { skipped.notOnRouter += 1; continue; }
      relevant.push({ subscriber, key });
    }
    subscribers = relevant;
    const refused = new Set();
    for (const { subscriber, key } of subscribers) {
      if (limit !== null && checked >= limit) { truncated = true; break; }
      // eslint-disable-next-line no-await-in-loop -- uma ida ao SGP por contrato, no ritmo de WaBillingService
      let invoices = await WaBillingService.pacedInvoices(subscriber.contract, checked > 0).catch(() => null);
      checked += 1;
      if (!Array.isArray(invoices)) {
        // Sem dado, sem ação: este login não entra em veredito nenhum.
        refused.add(key);
        skipped.sgpRefused += 1;
        invoices = null;
      }
      if (invoices === null) continue;
      const { fatura } = maisAntigaEmAberto(invoices, now, false);
      const days = fatura ? diasEntre(fatura.dueDate, now) : null;
      const overdue = days !== null && days >= config.daysOverdue;
      const current = verdicts.get(key);
      // Dois contratos com o mesmo login: basta um em atraso para valer o atraso (nunca liga e desliga em loop).
      if (!current || (overdue && (!current.overdue || days > current.daysOverdue))) {
        verdicts.set(key, {
          overdue,
          daysOverdue: overdue ? days : (current?.daysOverdue ?? null),
          contract: subscriber.contract,
          clientName: subscriber.clientName ?? null,
          amount: overdue ? (fatura.amount ?? null) : (current?.amount ?? null)
        });
      }
    }
    // Se QUALQUER contrato do login foi recusado, não há veredito confiável: sem dado, sem ação.
    for (const key of refused) verdicts.delete(key);
    return { verdicts, skipped, checked, truncated };
  }

  /**
   * A prévia: o que uma passada suspenderia agora. Não toca na RB nem no
   * estado, nem na trilha.
   */
  static async preview({ now = new Date() } = {}) {
    await this.requireSgp();
    const config = await this.getConfig();
    const registry = await readRegistry();
    const { byLogin } = await this.loadSecrets();
    const { verdicts, skipped, checked, truncated: readTruncated } = await this.readVerdicts({
      config, byLogin, registry, now, limit: PREVIEW_CONTRACTS
    });
    const exempt = new Set(config.exemptLogins.map(loginKey));
    const pardons = await readPardons(now);
    skipped.pardoned = 0;
    const candidates = [];
    let truncated = readTruncated;
    for (const [key, verdict] of verdicts) {
      if (!verdict.overdue) continue;
      for (const { router, secret } of byLogin.get(key) ?? []) {
        if (exempt.has(key)) { skipped.exempt += 1; continue; }
        if (pardons[key] && !secret.disabled) { skipped.pardoned += 1; continue; }
        if (secret.disabled) {
          if (!registry.some((item) => sameEntry(item, router.id, secret.name))) skipped.alreadySuspended += 1;
          continue;
        }
        if (candidates.length >= config.maxPerRun) { truncated = true; continue; }
        candidates.push({
          routerId: router.id,
          routerName: router.name,
          login: secret.name,
          contract: verdict.contract,
          clientName: verdict.clientName,
          daysOverdue: verdict.daysOverdue,
          amount: verdict.amount
        });
      }
    }
    return { candidates, checked, truncated, skipped };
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
      if (!config.enabled) throw refusal('routers.autosuspend.notEnabled', 'not_enabled');
      await this.requireSgp();
      const result = await this.pass({ config, now });
      await writeJson(LAST_RUN_KEY, { at: now.toISOString(), ...result, manual: Boolean(manual) });
      return result;
    } finally {
      this.running.delete(tenantId);
    }
  }

  static async pass({ config, now }) {
    const result = { suspended: 0, reactivated: 0, checked: 0, failed: 0, truncated: false };
    let registry = await readRegistry();
    const persist = async () => writeJson(STATE_KEY, registry);

    // 1. O que a RB diz hoje. Registro cujo secret o operador religou à mão (ou apagou) é fechado sem tocar na RB.
    const first = await this.loadSecrets();
    result.failed += first.unreachable;
    const before = registry.length;
    const religados = [];
    registry = registry.filter((entry) => {
      if (!first.reachable.has(Number(entry.routerId))) return true; // RB fora do ar: não sabemos, mantém
      const found = (first.byLogin.get(loginKey(entry.login)) ?? []).find((item) => Number(item.router.id) === Number(entry.routerId));
      if (found && !found.secret.disabled) religados.push(entry.login); // religado à mão: carência
      return Boolean(found?.secret.disabled); // enabled → 'manual'; sumiu → fechado
    });
    if (registry.length !== before) await persist();
    for (const login of religados) {
      // eslint-disable-next-line no-await-in-loop -- poucos
      await addPardon(login, now);
    }
    const pardons = await readPardons(now);

    // 2. O SGP, ao vivo, ritmado. Sem dado, sem veredito.
    const read = await this.readVerdicts({ config, byLogin: first.byLogin, registry, now });
    result.checked = read.checked;

    // 3. As ações, com a RB relida para decidir sobre o que ela tem AGORA.
    const second = await this.loadSecrets();
    result.failed += Math.max(0, second.unreachable - first.unreachable);
    const exempt = new Set(config.exemptLogins.map(loginKey));

    for (const [key, verdict] of read.verdicts) {
      for (const { router, secret } of second.byLogin.get(key) ?? []) {
        const entryIndex = registry.findIndex((entry) => sameEntry(entry, router.id, secret.name));
        const entry = entryIndex >= 0 ? registry[entryIndex] : null;

        if (verdict.overdue) {
          if (exempt.has(key) || secret.disabled || pardons[key]) continue;
          if (result.suspended >= config.maxPerRun || registry.length >= STATE_MAX) { result.truncated = true; continue; }
          // Registra ANTES de mexer na RB: uma queda no meio nunca deixa suspenso sem dono.
          const record = {
            routerId: router.id, login: secret.name, contract: verdict.contract,
            clientName: verdict.clientName, daysOverdue: verdict.daysOverdue, since: new Date().toISOString()
          };
          registry.push(record);
          // eslint-disable-next-line no-await-in-loop -- o registro tem de estar gravado antes da RB mudar
          await persist();
          try {
            // eslint-disable-next-line no-await-in-loop -- uma ação por vez; a falha de um não derruba os outros
            await RouterService.setDisabled(router.id, secret.id, true);
            result.suspended += 1;
            secret.disabled = true;
            // eslint-disable-next-line no-await-in-loop -- a trilha acompanha a ação
            await auditSystem(AuditLog.ACTIONS.ROUTER_AUTO_SUSPENDED, router, record);
          } catch {
            result.failed += 1;
            // Falhou: só some do registro se a RB confirma que o secret segue habilitado.
            // eslint-disable-next-line no-await-in-loop -- idem
            const stillEnabled = await this.isEnabled(router, secret.name).catch(() => false);
            if (stillEnabled) registry = registry.filter((item) => item !== record);
            // eslint-disable-next-line no-await-in-loop -- idem
            await persist();
          }
        } else if (entry && config.autoReactivate && secret.disabled) {
          try {
            // eslint-disable-next-line no-await-in-loop -- idem
            await RouterService.setDisabled(router.id, secret.id, false);
            registry = registry.filter((item) => item !== entry);
            secret.disabled = false;
            result.reactivated += 1;
            // eslint-disable-next-line no-await-in-loop -- idem
            await persist();
            // eslint-disable-next-line no-await-in-loop -- idem
            await auditSystem(AuditLog.ACTIONS.ROUTER_AUTO_REACTIVATED, router, { ...entry, daysOverdue: entry.daysOverdue ?? null });
          } catch {
            result.failed += 1;
          }
        }
      }
    }
    return result;
  }

  static async isEnabled(router, name) {
    const secrets = await clientFor(router).listSecrets();
    const found = secrets.find((item) => loginKey(item.name) === loginKey(name));
    return Boolean(found) && !isDisabled(found);
  }

  /** O operador devolve o acesso à mão: religa na RB e tira do registro. */
  static async release(routerId, login) {
    const tenantId = currentTenantId();
    if (this.running.has(tenantId)) throw refusal('routers.autosuspend.alreadyRunning', 'already_running');
    const registry = await readRegistry();
    const entry = registry.find((item) => sameEntry(item, routerId, login));
    if (!entry) throw new RouterError('routers.clientNotFound', null, { status: 404, code: 'router_client_not_found' });
    const router = await Router.find(Number(routerId));
    if (router) {
      const secrets = await clientFor(router).listSecrets();
      const secret = secrets.find((item) => loginKey(item.name) === loginKey(entry.login));
      if (secret && isDisabled(secret)) await RouterService.setDisabled(router.id, secret['.id'], false);
    }
    await writeJson(STATE_KEY, registry.filter((item) => item !== entry));
    await addPardon(entry.login);
    return { router, entry };
  }
}

export default RouterAutoSuspendService;
