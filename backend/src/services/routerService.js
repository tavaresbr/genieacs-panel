import Router from '../models/Router.js';
import { createSecretBox } from '../utils/secretBox.js';
import { currentTenantId } from '../config/tenantContext.js';
import { isUniqueViolation } from '../config/database.js';
import RouterOsClient, {
  RouterError, PPP_NAME, directTransport, agentTransport
} from './routerosClient.js';
import { releaseAgentIfUnused } from './genieacs/agent.js';

/**
 * Os roteadores MikroTik do provedor e o que o painel faz neles: cadastrar a
 * RB, listar os clientes PPPoE, ativar/suspender e derrubar a sessão.
 *
 * A RB é a fonte da verdade dos clientes — o painel não guarda cópia deles.
 * Guarda só o cadastro da RB (endereço e a conta técnica, com a senha cifrada).
 */

/** O maior lote de uma ação em massa. */
export const BULK_MAX = 200;

const passwordBox = createSecretBox('skygenpanel-router-password-v1');

const encryptPassword = (password) => JSON.stringify({ v: 1, ...passwordBox.encrypt(password) });

function decryptPassword(stored) {
  if (!stored) return '';
  try {
    return passwordBox.decrypt(JSON.parse(stored)) ?? '';
  } catch {
    return '';
  }
}

/** Nome de máquina ou IP, sem esquema, caminho, porta nem espaço. */
const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|\[?[0-9A-Fa-f:]{2,45}\]?)$/;

function invalid() {
  return new RouterError('routers.invalidInput', null, { status: 400, code: 'router_invalid_input' });
}

/** Como o painel alcança a RB: pelo egresso (`direct`) ou pelo agente do provedor (`agent`). */
export const ROUTER_TRANSPORTS = ['direct', 'agent'];

/** Valida o cadastro. `partial` deixa a senha de fora (edição sem trocar a senha). */
export function parseRouterInput(body, { partial = false, defaults = null } = {}) {
  const input = { ...(defaults ?? {}), ...Object.fromEntries(Object.entries(body ?? {}).filter(([, value]) => value !== undefined)) };
  const name = String(input.name ?? '').trim();
  const host = String(input.host ?? '').trim().replace(/^\[|\]$/g, '');
  const username = String(input.username ?? '').trim();
  if (input.useTls !== undefined && typeof input.useTls !== 'boolean') throw invalid();
  if (input.verifyTls !== undefined && typeof input.verifyTls !== 'boolean') throw invalid();
  if (input.transport !== undefined && (typeof input.transport !== 'string' || !ROUTER_TRANSPORTS.includes(input.transport))) {
    throw invalid();
  }
  const transport = input.transport === undefined ? 'direct' : input.transport;
  const useTls = input.useTls === undefined ? true : input.useTls;
  const port = input.port === undefined || input.port === null || input.port === '' ? (useTls ? 443 : 80) : Number(input.port);
  if (!name || name.length > 128) throw invalid();
  if (!host || host.length > 255 || !HOST.test(host)) throw invalid();
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalid();
  if (!username || username.length > 128) throw invalid();
  const result = { name, host, port, useTls, verifyTls: input.verifyTls === true, username, transport };
  const password = input.password === undefined ? '' : String(input.password);
  if (password) {
    if (password.length > 256) throw invalid();
    result.password = password;
  } else if (!partial) {
    throw invalid();
  }
  return result;
}

export function publicRouter(row) {
  return {
    id: row.id,
    name: row.name,
    host: row.host,
    port: row.port,
    useTls: Boolean(row.use_tls),
    verifyTls: Boolean(row.verify_tls),
    transport: row.transport ?? 'direct',
    username: row.username,
    hasPassword: Boolean(row.password),
    version: row.version ?? null,
    lastOkAt: row.last_ok_at ?? null,
    lastError: row.last_error ?? null
  };
}

/** O transporte da RB: o agente do provedor em escopo, ou o egresso do painel. */
export function transportFor(transport) {
  return transport === 'agent' ? agentTransport(currentTenantId()) : directTransport;
}

export function clientFor(row) {
  return new RouterOsClient({
    transport: transportFor(row.transport),
    host: row.host,
    port: row.port,
    useTls: Boolean(row.use_tls),
    verifyTls: Boolean(row.verify_tls),
    username: row.username,
    password: decryptPassword(row.password)
  });
}

export async function loadRouter(id) {
  const numeric = Number(id);
  const row = Number.isInteger(numeric) && numeric > 0 ? await Router.find(numeric) : null;
  if (!row) throw new RouterError('routers.notFound', null, { status: 404, code: 'router_not_found' });
  return row;
}

/** Resumo por RB guardado poucos segundos: a lista não bate em todas as RBs a cada abertura. */
const SUMMARY_TTL_MS = 20_000;
const summaryCache = new Map();
const cacheKey = (id) => `${currentTenantId()}:${id}`;
export function clearRouterCaches() { summaryCache.clear(); }

function summarise(clients) {
  return {
    total: clients.length,
    online: clients.filter((c) => c.online).length,
    suspended: clients.filter((c) => c.disabled).length
  };
}

async function recordHealth(id, patch) {
  try { await Router.update(id, patch); } catch { /* o resumo não pode falhar por causa disso */ }
}

/**
 * Testa o cadastro antes de gravar. Exceção deliberada: RB pelo agente com o
 * agente ainda OFFLINE grava sem testar (devolve `null`). O agente só entra
 * (`agentHub.autenticar`) quando o provedor já tem uma RB pelo agente; exigir o
 * teste para criar a primeira RB deixaria o agente sem como conectar. O teste
 * de conexão da RB salva é o que confirma depois que ela responde.
 */
async function probeBeforeSave(input) {
  try {
    return await RouterService.probe(input);
  } catch (error) {
    if (input.transport === 'agent' && error?.code === 'router_agent_offline') return null;
    throw error;
  }
}

class RouterService {
  /** A RB responde com estas credenciais? Devolve a versão. Não grava nada. */
  static async probe(input) {
    const client = new RouterOsClient({ ...input, password: input.password, transport: transportFor(input.transport) });
    return client.identity();
  }

  static async testStored(id, body) {
    const row = await loadRouter(id);
    // Com um formulário em mãos (edição ainda não salva), testa o que está nele,
    // com a senha guardada se a pessoa não digitou outra.
    if (body && typeof body === 'object' && body.host) {
      const input = parseRouterInput(body, { partial: true });
      return RouterService.probe({ ...input, password: input.password ?? decryptPassword(row.password) });
    }
    const info = await clientFor(row).identity();
    await recordHealth(row.id, { version: info.version, last_ok_at: new Date(), last_error: null });
    return info;
  }

  static async list() {
    const rows = await Router.list();
    const summaries = await Promise.all(rows.map(async (row) => {
      const key = cacheKey(row.id);
      const cached = summaryCache.get(key);
      if (cached && Date.now() - cached.at < SUMMARY_TTL_MS) return cached.value;
      let value;
      try {
        const clients = await clientFor(row).listClients();
        value = { status: 'online', ...summarise(clients) };
        await recordHealth(row.id, { last_ok_at: new Date(), last_error: null });
      } catch (error) {
        value = { status: 'offline', total: null, online: null, suspended: null, error: error.translationKey ? error.translationKey : 'routers.unreachable' };
        await recordHealth(row.id, { last_error: String(error.translationVars?.reason ?? error.code ?? 'error').slice(0, 255) });
      }
      summaryCache.set(key, { at: Date.now(), value });
      return value;
    }));
    return rows.map((row, index) => ({ ...publicRouter(row), summary: summaries[index] }));
  }

  static async get(id) {
    return publicRouter(await loadRouter(id));
  }

  static async create(body) {
    const input = parseRouterInput(body);
    const info = await probeBeforeSave(input);
    try {
      const row = await Router.create({
        name: input.name, host: input.host, port: input.port,
        use_tls: input.useTls, verify_tls: input.verifyTls, transport: input.transport,
        username: input.username, password: encryptPassword(input.password),
        version: info?.version ?? null, last_ok_at: info ? new Date() : null
      });
      return publicRouter(row);
    } catch (error) {
      if (isUniqueViolation(error)) throw new RouterError('routers.nameTaken', null, { status: 409, code: 'router_name_taken' });
      throw error;
    }
  }

  static async update(id, body) {
    const row = await loadRouter(id);
    const input = parseRouterInput(body, {
      partial: true,
      defaults: { port: row.port, useTls: Boolean(row.use_tls), verifyTls: Boolean(row.verify_tls), transport: row.transport ?? 'direct' }
    });
    // A senha guardada só vai a um destino novo se a pessoa a digitar de novo:
    // sem isso, quem edita apontaria o endereço para um servidor seu e leria
    // o cabeçalho de autenticação, sem nunca ter visto a senha.
    const destinationChanged = input.host !== row.host || input.port !== row.port
      || input.useTls !== Boolean(row.use_tls) || input.username !== row.username
      || input.transport !== (row.transport ?? 'direct');
    if (destinationChanged && !input.password) throw invalid();
    const patch = {
      name: input.name, host: input.host, port: input.port,
      use_tls: input.useTls, verify_tls: input.verifyTls, username: input.username, transport: input.transport
    };
    if (input.password) patch.password = encryptPassword(input.password);
    // Endereço ou credencial novos só valem se a RB responde com eles.
    const merged = { ...input, password: input.password ?? decryptPassword(row.password) };
    const info = await probeBeforeSave(merged);
    if (info) {
      patch.version = info.version;
      patch.last_ok_at = new Date();
    }
    patch.last_error = null;
    try {
      const updated = await Router.update(row.id, patch);
      summaryCache.delete(cacheKey(row.id));
      if ((row.transport ?? 'direct') === 'agent' && input.transport !== 'agent') await releaseAgentIfUnused();
      return publicRouter(updated);
    } catch (error) {
      if (isUniqueViolation(error)) throw new RouterError('routers.nameTaken', null, { status: 409, code: 'router_name_taken' });
      throw error;
    }
  }

  static async remove(id) {
    const row = await loadRouter(id);
    await Router.remove(row.id);
    summaryCache.delete(cacheKey(row.id));
    if (row.transport === 'agent') await releaseAgentIfUnused();
    return publicRouter(row);
  }

  static async clients(id) {
    const row = await loadRouter(id);
    const client = clientFor(row);
    const [clients, profiles] = await Promise.all([client.listClients(), client.listProfiles()]);
    summaryCache.set(cacheKey(row.id), { at: Date.now(), value: { status: 'online', ...summarise(clients) } });
    return { router: publicRouter(row), clients, profiles };
  }

  /**
   * Ativa ou suspende. Suspender derruba também a sessão em curso: o secret
   * desativado só impede a PRÓXIMA conexão, e sem derrubar o cliente continuaria
   * navegando até a RB ou o roteador dele reiniciar a sessão.
   */
  static async setDisabled(id, secretId, disabled, { kick = true } = {}) {
    const row = await loadRouter(id);
    const client = clientFor(row);
    const secret = (await client.listSecrets()).find((item) => item['.id'] === secretId);
    if (!secret) throw new RouterError('routers.clientNotFound', null, { status: 404, code: 'router_client_not_found' });
    await client.setSecretDisabled(secretId, disabled);
    let kicked = 0;
    if (disabled && kick) kicked = await client.kickActive(secret.name);
    summaryCache.delete(cacheKey(row.id));
    return { router: row, name: secret.name, disabled, kicked };
  }

  static async kick(id, secretId) {
    const row = await loadRouter(id);
    const client = clientFor(row);
    const secret = (await client.listSecrets()).find((item) => item['.id'] === secretId);
    if (!secret) throw new RouterError('routers.clientNotFound', null, { status: 404, code: 'router_client_not_found' });
    const kicked = await client.kickActive(secret.name);
    summaryCache.delete(cacheKey(row.id));
    return { router: row, name: secret.name, kicked };
  }

  static async setProfile(id, secretId, profile) {
    const row = await loadRouter(id);
    const client = clientFor(row);
    const secret = (await client.listSecrets()).find((item) => item['.id'] === secretId);
    if (!secret) throw new RouterError('routers.clientNotFound', null, { status: 404, code: 'router_client_not_found' });
    await client.setSecretProfile(secretId, profile);
    return { router: row, name: secret.name, profile };
  }

  static async createClient(id, body) {
    const row = await loadRouter(id);
    const name = String(body?.name ?? '').trim();
    const password = String(body?.password ?? '');
    const profile = String(body?.profile ?? '').trim();
    if (!PPP_NAME.test(name) || !password || password.length > 128 || /["\\\n\r]/.test(password)) throw invalid();
    if (profile && !PPP_NAME.test(profile)) throw invalid();
    const client = clientFor(row);
    if ((await client.listSecrets()).some((item) => item.name === name)) {
      throw new RouterError('routers.clientExists', null, { status: 409, code: 'router_client_exists' });
    }
    const secretId = await client.createSecret({ name, password, profile });
    summaryCache.delete(cacheKey(row.id));
    return { router: row, name, profile: profile || null, secretId };
  }

  /**
   * Ativar, suspender ou derrubar vários clientes de uma vez. Uma leitura dos
   * secrets serve o lote inteiro, e a falha de um cliente não derruba os outros:
   * cada um volta com o próprio resultado.
   */
  static async bulk(id, secretIds, action) {
    const row = await loadRouter(id);
    if (!['enable', 'disable', 'kick'].includes(action)) throw invalid();
    const ids = [...new Set((Array.isArray(secretIds) ? secretIds : []).map(String))];
    if (ids.length === 0 || ids.length > BULK_MAX) throw invalid();
    const client = clientFor(row);
    const byId = new Map((await client.listSecrets()).map((item) => [item['.id'], item]));
    // Uma leitura das sessões serve o lote todo (derrubar não relê a RB a cada cliente).
    const activeRows = action === 'enable' ? [] : await client.listActive();
    const results = [];
    for (const secretId of ids) {
      const secret = byId.get(secretId);
      if (!secret) { results.push({ id: secretId, ok: false, code: 'router_client_not_found' }); continue; }
      try {
        if (action === 'enable') await client.setSecretDisabled(secretId, false);
        if (action === 'disable') {
          await client.setSecretDisabled(secretId, true);
          // Já desativado: se só a sessão não caiu, o resultado diz isso em vez de "falhou".
          try { await client.kickActive(secret.name, activeRows); } catch (error) {
            results.push({ id: secretId, name: secret.name, ok: true, disabled: true, kicked: false, code: error.code ?? 'router_error' });
            continue;
          }
        }
        if (action === 'kick') await client.kickActive(secret.name, activeRows);
        results.push({ id: secretId, name: secret.name, ok: true });
      } catch (error) {
        results.push({ id: secretId, name: secret.name, ok: false, code: error.code ?? 'router_error' });
      }
    }
    summaryCache.delete(cacheKey(row.id));
    return { router: row, action, results };
  }

  static async removeClient(id, secretId) {
    const row = await loadRouter(id);
    const client = clientFor(row);
    const secret = (await client.listSecrets()).find((item) => item['.id'] === secretId);
    if (!secret) throw new RouterError('routers.clientNotFound', null, { status: 404, code: 'router_client_not_found' });
    await client.kickActive(secret.name);
    await client.removeSecret(secretId);
    summaryCache.delete(cacheKey(row.id));
    return { router: row, name: secret.name };
  }
}

export default RouterService;
