import GenieAcsEgress from './genieacsEgress.js';
import agentHub, { AgentOfflineError, AgentRequestError } from './genieacs/agentHub.js';
import { versaoAoMenos, AGENT_ROUTER_VERSION } from './genieacs/agent.js';
import { TranslatableError } from '../i18n/index.js';

/**
 * O cliente da API REST do RouterOS 7 (`/rest`), um por roteador.
 *
 * Só conversa com a RB — quem decide QUAL RB e se a pessoa pode é o serviço
 * (`routerService.js`). O que vale aqui:
 *
 * - **Sai pelo egresso do painel** (`GenieAcsEgress`): o endereço é dado do
 *   provedor, então a mesma guarda que protege a chamada ao GenieACS (faixas
 *   privadas bloqueadas no SaaS, DNS preso ao endereço conferido, resposta com
 *   teto) vale para a RB. Redirecionamento nunca é seguido.
 * - **Nunca pede a senha dos clientes.** Cada leitura de `/ppp/secret` leva
 *   `.proplist` com os campos que a tela usa; `password` não está entre eles.
 *   Uma RB que devolvesse a senha por engano não a faria chegar ao navegador.
 * - **O id da RB (`*1A`) é validado antes de entrar na URL.** Ele vem do
 *   navegador, e um id com `/` ou `?` mudaria o caminho chamado na RB.
 */

export const ROUTER_TIMEOUT_MS = 10_000;

/** Teto da resposta de uma RB: uma lista de dezenas de milhares de secrets cabe com folga. */
export const ROUTER_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

const notRouterOs = () => new RouterError('routers.notRouterOs', null, { status: 502, code: 'router_not_routeros' });

/** O id interno do RouterOS: `*` e hexadecimal. */
export const ROUTEROS_ID = /^\*[0-9A-Fa-f]{1,16}$/;

/** Login PPPoE: o que a RB aceita sem aspas nem espaço, em tamanho razoável. */
export const PPP_NAME = /^[A-Za-z0-9._@:+-]{1,64}$/;

/**
 * A RB devolve a data zero (`1970-01-01 00:00:00`; `jan/01/1970 00:00:00` em
 * versões antigas) para quem nunca conectou. Isso é "nunca", e não uma data.
 */
function neverLoggedOut(value) {
  return value == null || value === '' || /^(1970-01-01|jan\/01\/1970)\b/i.test(String(value));
}

const SECRET_FIELDS = ['.id', 'name', 'profile', 'service', 'disabled', 'comment',
  'last-logged-out', 'last-caller-id', 'last-disconnect-reason'];
const ACTIVE_FIELDS = ['.id', 'name', 'service', 'caller-id', 'address', 'uptime'];

/** Erro de quem fala com a RB, com a chave de tradução que a rota devolve. */
export class RouterError extends TranslatableError {
  constructor(key, vars = null, { status = 502, code = 'router_error' } = {}) {
    super(key, vars, { status, code });
    this.name = 'RouterError';
  }
}

function assertRouterOsId(id) {
  if (!ROUTEROS_ID.test(String(id ?? ''))) {
    throw new RouterError('routers.invalidClient', null, { status: 400, code: 'router_invalid_client' });
  }
  return String(id);
}

/** `"true"`/`"false"` do RouterOS para booleano. */
const asBool = (value) => value === true || value === 'true' || value === 'yes';

/** O que a tela recebe de um cliente PPPoE: sem senha, com os nomes em camelCase. */
export function shapeSecret(row, activeByName) {
  const active = activeByName.get(row.name) ?? null;
  return {
    id: row['.id'],
    name: row.name,
    profile: row.profile ?? null,
    service: row.service ?? null,
    comment: row.comment ?? null,
    disabled: asBool(row.disabled),
    online: Boolean(active),
    uptime: active?.uptime ?? null,
    address: active?.address ?? null,
    activeId: active?.['.id'] ?? null,
    lastCallerId: active?.['caller-id'] ?? row['last-caller-id'] ?? null,
    lastLoggedOut: neverLoggedOut(row['last-logged-out']) ? null : row['last-logged-out'],
    lastDisconnectReason: row['last-disconnect-reason'] ?? null
  };
}

function unreachable(reason) {
  return new RouterError('routers.unreachable', { reason: String(reason).slice(0, 120) }, { status: 502, code: 'router_unreachable' });
}

/**
 * O transporte `direct`: o egresso do painel, com a guarda de endereço dele.
 * `send` recebe a requisição já montada e devolve algo que o cliente lê
 * (`status`, `ok`, `text()`).
 */
export const directTransport = Object.freeze({
  name: 'direct',
  send: ({ url, method, headers, body, signal, verifyTls, maxBytes }) => GenieAcsEgress.fetch(url, {
    maxBytes,
    method,
    headers,
    body,
    signal,
    rejectUnauthorized: verifyTls,
    redirect: 'manual'
  })
});

/** A frase do agente, em uma linha e sem a credencial da RB, para a mensagem de recusa. */
function cleanAgentDetail(text, secrets) {
  let out = String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('***');
  }
  return out.slice(0, 160);
}

/**
 * O transporte `agent`: o pedido desce pelo agente do provedor (alvo `router`)
 * e é a máquina do provedor, na rede privada dele, que fala com a RB.
 *
 * Confere a versão do hello ANTES de mandar: um agente sem o alvo `router`
 * trataria o pedido como NBI e entregaria a credencial da RB ao GenieACS.
 */
export function agentTransport(tenantId) {
  return Object.freeze({
    name: 'agent',
    async send({ url, method, headers, body, signal, verifyTls, useTls, host, port, secrets, maxBytes }) {
      if (!agentHub.isConnected(tenantId)) {
        throw new RouterError('routers.agentOffline', null, { status: 503, code: 'router_agent_offline' });
      }
      const version = agentHub.versionOf(tenantId);
      if (!versaoAoMenos(version, AGENT_ROUTER_VERSION)) {
        throw new RouterError('routers.agentOutdated', { version: version ?? 'unknown' }, { status: 409, code: 'router_agent_outdated' });
      }
      let resposta;
      try {
        resposta = await agentHub.request(tenantId, {
          target: 'router',
          router: { host, port, tls: useTls, verifyTls },
          method,
          path: `${url.pathname}${url.search}`,
          headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
          body: body === undefined ? null : Buffer.from(body, 'utf8'),
          timeoutMs: ROUTER_TIMEOUT_MS,
          signal
        });
      } catch (error) {
        if (error instanceof AgentOfflineError) {
          throw new RouterError('routers.agentOffline', null, { status: 503, code: 'router_agent_offline' });
        }
        if (error instanceof AgentRequestError) {
          if (error.agentCode === 'bad_request') {
            const detail = cleanAgentDetail(error.agentDetail ?? 'bad_request', secrets);
            throw new RouterError('routers.agentRefused', { detail }, { status: 502, code: 'router_agent_refused' });
          }
          throw unreachable(error.agentCode);
        }
        throw error;
      }
      if (maxBytes && resposta.body.length > maxBytes) throw unreachable('response_too_large');
      const text = resposta.body.toString('utf8');
      return { status: resposta.status, ok: resposta.status >= 200 && resposta.status < 300, text: async () => text };
    }
  });
}

export class RouterOsClient {
  constructor({
    host, port, useTls = true, verifyTls = false, username, password, transport = directTransport
  }) {
    this.transport = transport;
    this.host = host;
    this.port = port;
    this.useTls = useTls;
    this.verifyTls = verifyTls;
    this.username = username;
    this.password = password;
  }

  baseUrl() {
    const host = this.host.includes(':') && !this.host.startsWith('[') ? `[${this.host}]` : this.host;
    return `${this.useTls ? 'https' : 'http'}://${host}:${this.port}/rest`;
  }

  async request(method, path, { query = null, body = undefined } = {}) {
    const url = new URL(`${this.baseUrl()}${path}`);
    if (query) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ROUTER_TIMEOUT_MS);
    const basic = Buffer.from(`${this.username}:${this.password}`).toString('base64');
    let response;
    try {
      response = await this.transport.send({
        url,
        method,
        headers: {
          Authorization: `Basic ${basic}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        verifyTls: this.verifyTls,
        useTls: this.useTls,
        host: this.host,
        port: this.port,
        maxBytes: ROUTER_MAX_RESPONSE_BYTES,
        secrets: [this.password, basic]
      });
    } catch (error) {
      if (error instanceof RouterError) throw error;
      // A guarda de endereço do painel recusou o destino: é erro de cadastro, não
      // de rede, e o código cru (`GENIEACS_EGRESS_REFUSED`) não diz ao operador o que fazer.
      if (error?.code === 'GENIEACS_EGRESS_REFUSED') {
        const porta = /port (\d+) is not allowed/.exec(String(error.message ?? ''));
        if (porta) throw new RouterError('routers.blockedPort', { port: porta[1] }, { status: 422, code: 'router_port_blocked' });
        throw new RouterError('routers.blockedAddress', {}, { status: 422, code: 'router_address_blocked' });
      }
      const reason = controller.signal.aborted ? 'timeout' : (error?.code || error?.message || 'unreachable');
      throw unreachable(reason);
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 401 || response.status === 403) {
      throw new RouterError('routers.authFailed', null, { status: 502, code: 'router_auth' });
    }
    const text = await response.text();
    let data = null;
    let malformed = false;
    if (text) {
      try { data = JSON.parse(text); } catch { malformed = true; }
    }
    if (!response.ok) {
      // O RouterOS responde `{error, message, detail}`. `detail` é a frase útil.
      const detail = data?.detail || data?.message;
      if (!data) throw notRouterOs();
      throw new RouterError('routers.refused', { detail: String(detail ?? response.status).slice(0, 160) }, { status: 502, code: 'router_refused' });
    }
    // Um 2xx que não é JSON (portal cativo, outro serviço, corpo cortado) não é a RB respondendo.
    if (malformed) throw notRouterOs();
    return data;
  }

  /** Uma listagem só vale se vier como lista de objetos: corpo vazio ou outro formato é falha. */
  async requestList(path, proplist) {
    const rows = await this.request('GET', path, { query: { '.proplist': proplist } });
    if (!Array.isArray(rows) || !rows.every((row) => row && typeof row === 'object' && !Array.isArray(row))) {
      throw notRouterOs();
    }
    return rows;
  }

  /** A versão do RouterOS e o nome da RB. Serve de teste de conexão. */
  async identity() {
    const resource = await this.request('GET', '/system/resource', { query: { '.proplist': 'version,board-name,uptime' } });
    if (!resource || typeof resource.version !== 'string') {
      throw new RouterError('routers.notRouterOs', null, { status: 502, code: 'router_not_routeros' });
    }
    return { version: resource.version, board: resource['board-name'] ?? null, uptime: resource.uptime ?? null };
  }

  async listSecrets() {
    return this.requestList('/ppp/secret', SECRET_FIELDS.join(','));
  }

  async listActive() {
    return this.requestList('/ppp/active', ACTIVE_FIELDS.join(','));
  }

  async listProfiles() {
    return (await this.requestList('/ppp/profile', '.id,name')).map((row) => row.name).filter(Boolean);
  }

  /** Os clientes PPPoE já cruzados com as sessões ativas. */
  async listClients() {
    const [secrets, active] = await Promise.all([this.listSecrets(), this.listActive()]);
    const activeByName = new Map(active.map((row) => [row.name, row]));
    return secrets.map((row) => shapeSecret(row, activeByName));
  }

  async setSecretDisabled(id, disabled) {
    await this.request('PATCH', `/ppp/secret/${assertRouterOsId(id)}`, { body: { disabled: disabled ? 'true' : 'false' } });
  }

  async setSecretProfile(id, profile) {
    if (!PPP_NAME.test(String(profile ?? ''))) {
      throw new RouterError('routers.invalidInput', null, { status: 400, code: 'router_invalid_input' });
    }
    await this.request('PATCH', `/ppp/secret/${assertRouterOsId(id)}`, { body: { profile } });
  }

  /** Troca o comentário do secret. Vazio apaga o comentário. */
  async setSecretComment(id, comment) {
    await this.request('PATCH', `/ppp/secret/${assertRouterOsId(id)}`, { body: { comment } });
  }

  /** Derruba a sessão em curso do cliente, se houver. Devolve quantas derrubou. */
  async kickActive(name, activeRows = null) {
    const active = (activeRows ?? await this.listActive()).filter((row) => row.name === name);
    for (const row of active) {
      await this.request('DELETE', `/ppp/active/${assertRouterOsId(row['.id'])}`);
    }
    return active.length;
  }

  async createSecret({ name, password, profile, service = 'pppoe', comment = '' }) {
    const body = { name, password, service };
    if (profile) body.profile = profile;
    if (comment) body.comment = comment;
    const created = await this.request('PUT', '/ppp/secret', { body });
    return created?.['.id'] ?? null;
  }

  async removeSecret(id) {
    await this.request('DELETE', `/ppp/secret/${assertRouterOsId(id)}`);
  }
}

export default RouterOsClient;
