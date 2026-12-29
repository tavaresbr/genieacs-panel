import Router from '../models/Router.js';
import { createSecretBox } from '../utils/secretBox.js';
import { currentTenantId } from '../config/tenantContext.js';
import { isUniqueViolation } from '../config/database.js';
import RouterOsClient, {
  RouterError, PPP_NAME, directTransport, agentTransport
} from './routerosClient.js';
import { releaseAgentIfUnused } from './genieacs/agent.js';
import {
  tunnelServer, tunnelStatus, tunnelUnavailable, generateTunnelKeys,
  allocateTunnelAddress, writeTunnelPeers, wireguardTransport
} from './routerTunnel.js';

/**
 * Os roteadores MikroTik do provedor e o que o painel faz neles: cadastrar a
 * RB, listar os clientes PPPoE, ativar/suspender e derrubar a sessão.
 *
 * A RB é a fonte da verdade dos clientes — o painel não guarda cópia deles.
 * Guarda só o cadastro da RB (endereço e a conta técnica, com a senha cifrada).
 */

/** Quantas RBs um provedor cadastra, no máximo. */
export const ROUTERS_MAX = 50;
/** Quantas RBs a lista consulta ao mesmo tempo. */
const LIST_CONCURRENCY = 4;

/** `map` com no máximo `limit` chamadas em andamento, na ordem da entrada. */
async function mapLimited(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      // eslint-disable-next-line no-await-in-loop -- cada operário faz um por vez
      out[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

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

/**
 * Como o painel alcança a RB: pelo egresso (`direct`), pelo agente do provedor
 * (`agent`) ou pelo túnel WireGuard do painel (`wireguard`, ver `routerTunnel.js`).
 */
/**
 * Comentário do secret na RB (nome do cliente, endereço…): texto livre e
 * opcional, até 120 caracteres, sem caractere de controle.
 */
function secretComment(value) {
  if (value != null && typeof value !== 'string') throw invalid();
  const comment = String(value ?? '').trim();
  if (comment.length > 120 || /[\u0000-\u001f\u007f]/.test(comment)) throw invalid();
  return comment;
}

export const ROUTER_TRANSPORTS = ['direct', 'agent', 'wireguard'];

/** Pelo túnel a RB é sempre alcançada assim: a API REST em HTTP, dentro do WireGuard. */
const TUNNEL_PORT = 80;

/** Quantas vezes a reserva do endereço é refeita quando outra criação leva o mesmo IP. */
const TUNNEL_ALLOCATION_TRIES = 5;

const isTunnel = (row) => row?.transport === 'wireguard';

/**
 * O índice único que estourou foi o do endereço do túnel (e não o do nome)?
 *
 * Cada banco diz de um jeito: o Postgres dá o nome do índice em `constraint`, o
 * MySQL em `sqlMessage` e o SQLite só a coluna. `error.message` inteiro não
 * serve — o knex põe o SQL nele, e o SQL sempre traz `tunnel_address`.
 */
function isTunnelAddressCollision(error) {
  if (!isUniqueViolation(error)) return false;
  if (error.constraint === 'routers_tunnel_address_uq') return true;
  if (String(error.sqlMessage ?? '').includes('routers_tunnel_address_uq')) return true;
  return /UNIQUE constraint failed: routers\.tunnel_address\s*$/.test(String(error.message ?? ''));
}

const nameTaken = () => new RouterError('routers.nameTaken', null, { status: 409, code: 'router_name_taken' });

/**
 * As peças do túnel de uma RB, para a tela montar o script. É o único lugar por
 * onde a chave privada da RB passa: vai nesta resposta e não é gravada.
 */
function tunnelPieces(server, address, privateKey) {
  return {
    address,
    serverAddress: server.serverAddress,
    serverPublicKey: server.publicKey,
    endpoint: server.endpoint,
    port: server.port,
    subnet: server.subnet,
    privateKey
  };
}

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
  const tunnel = transport === 'wireguard';
  const useTls = input.useTls === undefined ? true : input.useTls;
  const port = input.port === undefined || input.port === null || input.port === '' ? (useTls ? 443 : 80) : Number(input.port);
  if (!name || name.length > 128) throw invalid();
  if (!username || username.length > 128) throw invalid();
  let result;
  if (tunnel) {
    // Pelo túnel o destino não é do formulário: o endereço é o que o painel
    // reservou para a RB (o serviço preenche `host`), em HTTP na porta 80.
    // Host, porta e TLS enviados são ignorados — aceitar um host aqui seria
    // deixar o formulário escolher para onde a faixa privada é liberada.
    result = { name, host: '', port: TUNNEL_PORT, useTls: false, verifyTls: false, username, transport };
  } else {
    if (!host || host.length > 255 || !HOST.test(host)) throw invalid();
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalid();
    result = { name, host, port, useTls, verifyTls: input.verifyTls === true, username, transport };
  }
  const password = input.password === undefined ? '' : String(input.password);
  if (password) {
    if (password.length > 256) throw invalid();
    result.password = password;
  } else if (!partial) {
    throw invalid();
  }
  return result;
}

/**
 * O que a tela recebe de uma RB. `status` é o mapa de `tunnelStatus()` (chave
 * pública → último handshake); sem ele `lastHandshakeAt` sai nulo, e por isso
 * quem responde a uma leitura passa por `tunnelStatusFor` antes.
 */
export function publicRouter(row, status = null) {
  const handshake = isTunnel(row) && row.tunnel_public_key ? status?.get(row.tunnel_public_key) ?? null : null;
  return {
    id: row.id,
    name: row.name,
    host: row.host,
    port: row.port,
    useTls: Boolean(row.use_tls),
    verifyTls: Boolean(row.verify_tls),
    transport: row.transport ?? 'direct',
    // Pelo egresso, sem HTTPS ou sem conferir o certificado, a senha da RB trafega exposta.
    insecure: (row.transport ?? 'direct') === 'direct' && (!row.use_tls || !row.verify_tls),
    username: row.username,
    hasPassword: Boolean(row.password),
    version: row.version ?? null,
    lastOkAt: row.last_ok_at ?? null,
    lastError: row.last_error ?? null,
    tunnel: isTunnel(row)
      ? { address: row.tunnel_address ?? null, lastHandshakeAt: handshake instanceof Date ? handshake.toISOString() : null }
      : null
  };
}

/** O mapa de handshakes, lido só quando alguma das RBs em mãos é do túnel. */
function tunnelStatusFor(rows) {
  return rows.some(isTunnel) ? tunnelStatus() : null;
}

const shown = (row) => publicRouter(row, tunnelStatusFor([row]));

/**
 * O transporte da RB: o agente do provedor em escopo, o túnel do painel (preso
 * ao endereço reservado para ESTA RB) ou o egresso do painel.
 *
 * `tunnelAddress` vem sempre da linha gravada, nunca do formulário: é ele que
 * diz para qual endereço privado o túnel libera o pedido.
 */
export function transportFor(transport, tunnelAddress = null) {
  if (transport === 'agent') return agentTransport(currentTenantId());
  if (transport === 'wireguard') return wireguardTransport(tunnelAddress);
  return directTransport;
}

export function clientFor(row) {
  return new RouterOsClient({
    transport: transportFor(row.transport, row.tunnel_address ?? null),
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
    // Pelo túnel só se testa uma RB já gravada: o endereço é o reservado para
    // ela (`tunnelAddress`, posto pelo serviço), e um cadastro ainda sem
    // endereço não tem para onde o teste ir.
    if (input.transport === 'wireguard' && !input.tunnelAddress) throw invalid();
    const target = input.transport === 'wireguard'
      ? { host: input.tunnelAddress, port: TUNNEL_PORT, useTls: false, verifyTls: false }
      : {};
    const client = new RouterOsClient({
      ...input, ...target, password: input.password,
      transport: transportFor(input.transport, input.tunnelAddress ?? null)
    });
    return client.identity();
  }

  static async testStored(id, body) {
    const row = await loadRouter(id);
    // Com um formulário em mãos (edição ainda não salva), testa o que está nele,
    // com a senha guardada se a pessoa não digitou outra.
    if (body && typeof body === 'object' && (body.host || body.transport === 'wireguard')) {
      const input = parseRouterInput(body, {
        partial: true,
        defaults: { port: row.port, useTls: Boolean(row.use_tls), verifyTls: Boolean(row.verify_tls), transport: row.transport ?? 'direct' }
      });
      // Formulário pelo túnel: vale o endereço desta RB, se ela já é do túnel.
      const tunnelAddress = input.transport === 'wireguard' && isTunnel(row) ? row.tunnel_address : null;
      // A senha guardada só vai ao destino guardado (a mesma regra de `update`):
      // sem isto, quem edita apontaria o teste para um servidor seu e leria o
      // cabeçalho de autenticação sem nunca ter visto a senha.
      const destinationChanged = input.transport !== (row.transport ?? 'direct') || input.username !== row.username
        || (input.transport !== 'wireguard' && (input.host !== row.host || input.port !== row.port || input.useTls !== Boolean(row.use_tls)));
      if (destinationChanged && !input.password) throw invalid();
      return RouterService.probe({ ...input, tunnelAddress, password: input.password ?? decryptPassword(row.password) });
    }
    const info = await clientFor(row).identity();
    await recordHealth(row.id, { version: info.version, last_ok_at: new Date(), last_error: null });
    return info;
  }

  static async list() {
    const rows = await Router.list();
    const summaries = await mapLimited(rows, LIST_CONCURRENCY, async (row) => {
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
    });
    const status = tunnelStatusFor(rows);
    return rows.map((row, index) => ({ ...publicRouter(row, status), summary: summaries[index] }));
  }

  static async get(id) {
    return shown(await loadRouter(id));
  }

  /** O túnel do painel está instalado neste servidor? E para onde a RB disca. */
  static tunnelInfo() {
    const server = tunnelServer();
    return { available: Boolean(server), endpoint: server?.endpoint ?? null, port: server?.port ?? null };
  }

  /**
   * Cadastra a RB. Devolve `{ router, tunnel }`: `tunnel` são as peças do túnel
   * (com a chave privada da RB) quando ele foi criado nesta chamada, senão `null`.
   */
  static async create(body) {
    const input = parseRouterInput(body);
    if ((await Router.list()).length >= ROUTERS_MAX) {
      throw new RouterError('routers.tooMany', { max: ROUTERS_MAX }, { status: 409, code: 'router_limit' });
    }
    if (input.transport === 'wireguard') return RouterService.createTunnelled(input);
    const info = await probeBeforeSave(input);
    try {
      const row = await Router.create({
        name: input.name, host: input.host, port: input.port,
        use_tls: input.useTls, verify_tls: input.verifyTls, transport: input.transport,
        username: input.username, password: encryptPassword(input.password),
        version: info?.version ?? null, last_ok_at: info ? new Date() : null
      });
      return { router: publicRouter(row), tunnel: null };
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken();
      throw error;
    }
  }

  /**
   * RB pelo túnel: reserva o endereço, gera o par de chaves dela e grava SEM
   * testar — o túnel só sobe depois que o operador cola o script na RB. O teste
   * de conexão da RB salva é o que confirma depois.
   */
  static async createTunnelled(input) {
    const server = tunnelServer();
    if (!server) throw tunnelUnavailable();
    const keys = generateTunnelKeys();
    const row = await RouterService.withTunnelAddress(server, (address) => Router.create({
      name: input.name, host: address, port: TUNNEL_PORT,
      use_tls: false, verify_tls: false, transport: 'wireguard',
      username: input.username, password: encryptPassword(input.password),
      version: null, last_ok_at: null,
      tunnel_address: address, tunnel_public_key: keys.publicKey
    }));
    await writeTunnelPeers();
    return { router: shown(row), tunnel: tunnelPieces(server, row.tunnel_address, keys.privateKey) };
  }

  /**
   * Reserva um endereço do túnel e grava com ele. Duas gravações simultâneas
   * escolhem o mesmo "menor livre"; o índice único deixa passar uma, e a outra
   * volta aqui e reserva de novo.
   */
  static async withTunnelAddress(server, write) {
    let collision;
    for (let attempt = 0; attempt < TUNNEL_ALLOCATION_TRIES; attempt += 1) {
      const address = await allocateTunnelAddress(server);
      try {
        return await write(address);
      } catch (error) {
        if (isTunnelAddressCollision(error)) { collision = error; continue; }
        if (isUniqueViolation(error)) throw nameTaken();
        throw error;
      }
    }
    throw collision;
  }

  /**
   * Edita a RB. Devolve `{ router, tunnel }`, com `tunnel` preenchido só quando
   * a RB passou a ser do túnel nesta chamada (endereço e chaves novos).
   */
  static async update(id, body) {
    const row = await loadRouter(id);
    const input = parseRouterInput(body, {
      partial: true,
      defaults: { port: row.port, useTls: Boolean(row.use_tls), verifyTls: Boolean(row.verify_tls), transport: row.transport ?? 'direct' }
    });
    const toTunnel = input.transport === 'wireguard';
    // Túnel → túnel: o endereço e a chave da RB ficam (o script já está nela).
    const keepsTunnel = toTunnel && isTunnel(row) && Boolean(row.tunnel_address) && Boolean(row.tunnel_public_key);
    const entersTunnel = toTunnel && !keepsTunnel;
    if (keepsTunnel) input.host = row.tunnel_address;
    // A senha guardada só vai a um destino novo se a pessoa a digitar de novo:
    // sem isso, quem edita apontaria o endereço para um servidor seu e leria
    // o cabeçalho de autenticação, sem nunca ter visto a senha.
    const destinationChanged = entersTunnel || input.host !== row.host || input.port !== row.port
      || input.useTls !== Boolean(row.use_tls) || input.username !== row.username
      || input.transport !== (row.transport ?? 'direct');
    if (destinationChanged && !input.password) throw invalid();
    const server = entersTunnel ? tunnelServer() : null;
    if (entersTunnel && !server) throw tunnelUnavailable();
    const patch = {
      name: input.name, host: input.host, port: input.port,
      use_tls: input.useTls, verify_tls: input.verifyTls, username: input.username, transport: input.transport
    };
    if (input.password) patch.password = encryptPassword(input.password);
    if (!toTunnel) {
      patch.tunnel_address = null;
      patch.tunnel_public_key = null;
    }
    const merged = { ...input, password: input.password ?? decryptPassword(row.password) };
    let info = null;
    if (entersTunnel) {
      // Endereço novo no túnel: ainda não há o que testar (o script não foi colado).
      patch.version = null;
      patch.last_ok_at = null;
    } else if (keepsTunnel) {
      // Como o agente offline em `probeBeforeSave`: o túnel desta RB pode não
      // ter subido ainda, e isso não impede corrigir o cadastro.
      try {
        info = await RouterService.probe({ ...merged, tunnelAddress: row.tunnel_address });
      } catch (error) {
        if (error?.code !== 'router_unreachable') throw error;
      }
    } else {
      // Endereço ou credencial novos só valem se a RB responde com eles.
      info = await probeBeforeSave(merged);
    }
    if (info) {
      patch.version = info.version;
      patch.last_ok_at = new Date();
    }
    patch.last_error = null;
    let keys = null;
    let updated;
    if (entersTunnel) {
      keys = generateTunnelKeys();
      updated = await RouterService.withTunnelAddress(server, (address) => Router.update(row.id, {
        ...patch, host: address, tunnel_address: address, tunnel_public_key: keys.publicKey
      }));
    } else {
      try {
        updated = await Router.update(row.id, patch);
      } catch (error) {
        if (isUniqueViolation(error)) throw nameTaken();
        throw error;
      }
    }
    summaryCache.delete(cacheKey(row.id));
    if ((row.transport ?? 'direct') === 'agent' && input.transport !== 'agent') await releaseAgentIfUnused();
    if (entersTunnel || isTunnel(row) !== toTunnel || Boolean(row.tunnel_address) !== Boolean(updated.tunnel_address)) {
      await writeTunnelPeers();
    }
    return {
      router: shown(updated),
      tunnel: keys ? tunnelPieces(server, updated.tunnel_address, keys.privateKey) : null
    };
  }

  /**
   * Troca o par de chaves da RB no túnel (o endereço fica). A chave antiga para
   * de valer quando o instalador reaplica os peers; a nova só passa a valer na
   * RB depois que o operador cola o script de novo.
   */
  static async rekeyTunnel(id) {
    const row = await loadRouter(id);
    if (!isTunnel(row) || !row.tunnel_address) throw invalid();
    const server = tunnelServer();
    if (!server) throw tunnelUnavailable();
    const keys = generateTunnelKeys();
    const updated = await Router.update(row.id, { tunnel_public_key: keys.publicKey });
    summaryCache.delete(cacheKey(row.id));
    await writeTunnelPeers();
    return { router: shown(updated), tunnel: tunnelPieces(server, updated.tunnel_address, keys.privateKey) };
  }

  static async remove(id) {
    const row = await loadRouter(id);
    await Router.remove(row.id);
    summaryCache.delete(cacheKey(row.id));
    if (row.transport === 'agent') await releaseAgentIfUnused();
    if (isTunnel(row)) await writeTunnelPeers();
    return publicRouter(row);
  }

  static async clients(id) {
    const row = await loadRouter(id);
    const client = clientFor(row);
    const [clients, profiles] = await Promise.all([client.listClients(), client.listProfiles()]);
    summaryCache.set(cacheKey(row.id), { at: Date.now(), value: { status: 'online', ...summarise(clients) } });
    return { router: shown(row), clients, profiles };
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

  static async setComment(id, secretId, value) {
    const row = await loadRouter(id);
    const comment = secretComment(value);
    const client = clientFor(row);
    const secret = (await client.listSecrets()).find((item) => item['.id'] === secretId);
    if (!secret) throw new RouterError('routers.clientNotFound', null, { status: 404, code: 'router_client_not_found' });
    await client.setSecretComment(secretId, comment);
    summaryCache.delete(cacheKey(row.id));
    return { router: row, name: secret.name, comment };
  }

  static async createClient(id, body) {
    const row = await loadRouter(id);
    const name = String(body?.name ?? '').trim();
    const password = String(body?.password ?? '');
    const profile = String(body?.profile ?? '').trim();
    if (!PPP_NAME.test(name) || !password || password.length > 128 || /["\\\n\r]/.test(password)) throw invalid();
    if (profile && !PPP_NAME.test(profile)) throw invalid();
    const comment = secretComment(body?.comment);
    const client = clientFor(row);
    if ((await client.listSecrets()).some((item) => item.name === name)) {
      throw new RouterError('routers.clientExists', null, { status: 409, code: 'router_client_exists' });
    }
    const secretId = await client.createSecret({ name, password, profile, comment });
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
