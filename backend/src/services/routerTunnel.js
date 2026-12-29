import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config/paths.js';
import { getDb } from '../config/database.js';
import { runUnscoped } from '../config/tenantContext.js';
import GenieAcsEgress from './genieacsEgress.js';
import { RouterError } from './routerosClient.js';
import { reserveTunnelNetwork } from '../utils/net/tunnelPolicy.js';

/**
 * O túnel WireGuard do painel (transporte `wireguard` das RBs).
 *
 * O servidor do painel tem uma interface WireGuard, montada por um instalador
 * que roda como root, e cada RB disca para ela. Este módulo é a parte do PAINEL
 * nesse arranjo, e o que ele pode e não pode é o desenho:
 *
 * - **Nunca conhece a chave privada do servidor.** Do servidor ele só lê
 *   `server.json` (chave PÚBLICA, endpoint, sub-rede), escrito pelo root.
 * - **Não guarda a chave privada da RB.** Gera o par, devolve a privada uma vez
 *   (para a tela montar o script) e grava só a pública.
 * - **Não mexe na interface.** Escreve `panel/peers` (chave pública + IP de cada
 *   RB, de TODOS os provedores) e é o root que lê esse arquivo e aplica.
 * - **Um endereço do túnel é de uma RB só, na instalação inteira.** A reserva
 *   olha todos os provedores, e o transporte só fala com o endereço reservado
 *   para a RB em mãos — é isso que impede um provedor de alcançar a RB de outro
 *   pelo túnel que os dois compartilham.
 */

export const TUNNEL_DIR = path.join(DATA_DIR, 'wireguard');
const SERVER_FILE = path.join(TUNNEL_DIR, 'server.json');
const STATUS_FILE = path.join(TUNNEL_DIR, 'status');
const PANEL_DIR = path.join(TUNNEL_DIR, 'panel');
const PEERS_FILE = path.join(PANEL_DIR, 'peers');

/** Chave do WireGuard: 32 bytes em base64 (43 caracteres e um `=`). */
export const TUNNEL_KEY = /^[A-Za-z0-9+/]{43}=$/;

const PEERS_HEADER = '# TR69 Controle: peers do tunel (gerado pelo painel)';

/** Um arquivo destes tem poucas linhas; maior que isto não é o que o instalador escreve. */
const MAX_SERVER_BYTES = 16 * 1024;
const MAX_STATUS_BYTES = 8 * 1024 * 1024;

const IPV4 = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;
const HOSTNAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const INTERFACE = /^[A-Za-z0-9_=+.-]{1,15}$/;

/** IPv4 em notação canônica para inteiro sem sinal; `null` se não for um. */
function ipToInt(text) {
  if (typeof text !== 'string' || !IPV4.test(text)) return null;
  const parts = text.split('.').map(Number);
  if (parts.some((part) => part > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

const intToIp = (value) => [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join('.');

/** `a.b.c.d/n` com o prefixo entre 16 e 28 e o endereço sendo o de rede. */
function parseSubnet(text) {
  if (typeof text !== 'string') return null;
  const match = /^([0-9.]+)\/(\d{1,2})$/.exec(text);
  if (!match) return null;
  const base = ipToInt(match[1]);
  const prefix = Number(match[2]);
  if (base === null || prefix < 16 || prefix > 28) return null;
  const size = 2 ** (32 - prefix);
  // `10.213.0.7/16` não é uma sub-rede: quem escreveu isso errou o arquivo.
  if (base % size !== 0) return null;
  return { network: base, broadcast: base + size - 1, prefix };
}

/** O endereço é de uma RB nesta sub-rede? (Nem rede, nem broadcast, nem o do servidor.) */
function isPeerAddress(server, address) {
  const value = ipToInt(address);
  if (value === null) return false;
  return value > server.range.network && value < server.range.broadcast && value !== server.range.server;
}

function readSmallFile(file, maxBytes) {
  // Abre uma vez e confere o arquivo ABERTO: conferir o caminho e ler depois
  // deixaria trocar o arquivo entre uma coisa e outra.
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return fs.readFileSync(fd, 'utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/**
 * O que o instalador publicou sobre o servidor do túnel, ou `null` quando o
 * túnel não está instalado (arquivo ausente) ou o arquivo não é o esperado.
 *
 * Relido a cada uso, sem cache: o instalador roda com o painel no ar, e o
 * arquivo é pequeno. `range` (inteiros) não é enumerável — serve às contas
 * daqui e não vaza para quem serializa o objeto.
 */
export function tunnelServer() {
  const text = readSmallFile(SERVER_FILE, MAX_SERVER_BYTES);
  if (text === null) return null;
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.version !== 1) return null;
  if (typeof raw.interface !== 'string' || !INTERFACE.test(raw.interface)) return null;
  if (typeof raw.publicKey !== 'string' || !TUNNEL_KEY.test(raw.publicKey)) return null;
  if (typeof raw.endpoint !== 'string' || raw.endpoint.length > 253) return null;
  // Só dígitos e pontos tem de ser um IPv4 de verdade (`999.1.1.1` não é nome).
  if (/^[0-9.]+$/.test(raw.endpoint) ? ipToInt(raw.endpoint) === null : !HOSTNAME.test(raw.endpoint)) return null;
  if (!Number.isInteger(raw.port) || raw.port < 1 || raw.port > 65535) return null;
  const subnet = parseSubnet(raw.subnet);
  if (!subnet) return null;
  const serverInt = ipToInt(raw.serverAddress);
  if (serverInt === null || serverInt <= subnet.network || serverInt >= subnet.broadcast) return null;
  const server = {
    version: 1,
    interface: raw.interface,
    publicKey: raw.publicKey,
    endpoint: raw.endpoint,
    port: raw.port,
    subnet: raw.subnet,
    serverAddress: raw.serverAddress
  };
  Object.defineProperty(server, 'range', { value: Object.freeze({ ...subnet, server: serverInt }), enumerable: false });
  return Object.freeze(server);
}

/**
 * A sub-rede do túnel fica fora do alcance do modo túnel do GenieACS: ela é
 * privada, mas nela estão as RBs de TODOS os provedores. Com uma folga curta de
 * cache, porque esta pergunta é feita a cada pedido ao ACS de quem está em
 * modo túnel.
 */
let reservedSubnet = { at: 0, value: null };
reserveTunnelNetwork(() => {
  if (Date.now() - reservedSubnet.at > 2_000) reservedSubnet = { at: Date.now(), value: tunnelServer()?.subnet ?? null };
  return reservedSubnet.value;
});

export function tunnelUnavailable() {
  return new RouterError('routers.tunnelUnavailable', null, { status: 409, code: 'router_tunnel_unavailable' });
}

/** Os 32 bytes crus de uma chave X25519, em base64 (o formato do WireGuard). */
const rawKey = (jwkField) => Buffer.from(jwkField, 'base64url').toString('base64');

/**
 * O par de chaves de uma RB. A privada sai daqui para a resposta que monta o
 * script e não é gravada em lugar nenhum.
 */
export function generateTunnelKeys() {
  const pair = crypto.generateKeyPairSync('x25519');
  const privateKey = rawKey(pair.privateKey.export({ format: 'jwk' }).d);
  const publicKey = rawKey(pair.publicKey.export({ format: 'jwk' }).x);
  // A pública entregue tem de ser a que o WireGuard deriva da privada: se não
  // for, a RB sobe o túnel com uma chave que o servidor não conhece.
  const derived = rawKey(crypto.createPublicKey(pair.privateKey).export({ format: 'jwk' }).x);
  if (derived !== publicKey || !TUNNEL_KEY.test(publicKey) || !TUNNEL_KEY.test(privateKey)) {
    throw new Error('tunnel key generation produced an inconsistent pair');
  }
  return { privateKey, publicKey };
}

/**
 * O menor endereço livre da sub-rede para uma RB nova.
 *
 * Olha os endereços de TODOS os provedores (`runUnscoped`): o túnel é um só, e
 * dois provedores com o mesmo IP seriam um alcançando a RB do outro. A reserva
 * de verdade é o índice único da coluna — duas criações simultâneas escolhem o
 * mesmo endereço aqui, uma perde no banco e quem chamou tenta de novo.
 */
export async function allocateTunnelAddress(server) {
  if (!server?.range) throw tunnelUnavailable();
  const rows = await runUnscoped(
    'reserving a tunnel address, which is unique across every provider',
    // tenant-scope-exempt: o túnel é um só para a instalação; a reserva tem de
    // ver os endereços das RBs de todos os provedores (só a coluna do endereço).
    () => getDb()('routers').whereNotNull('tunnel_address').select('tunnel_address')
  );
  const used = new Set(rows.map((row) => ipToInt(row.tunnel_address)).filter((value) => value !== null));
  for (let candidate = server.range.network + 1; candidate < server.range.broadcast; candidate += 1) {
    if (candidate === server.range.server || used.has(candidate)) continue;
    return intToIp(candidate);
  }
  throw new RouterError('routers.tunnelFull', null, { status: 409, code: 'router_tunnel_full' });
}

async function writePeersNow() {
  const rows = await runUnscoped(
    'listing the tunnel peers of every provider for the WireGuard installer',
    // tenant-scope-exempt: o arquivo de peers é da instalação inteira — o
    // instalador precisa da chave pública e do IP das RBs de todos os provedores.
    () => getDb()('routers').where({ transport: 'wireguard' })
      .whereNotNull('tunnel_address').whereNotNull('tunnel_public_key')
      .select('tunnel_address', 'tunnel_public_key')
  );
  // Com o servidor conhecido, só entra endereço de RB da sub-rede dele: quem lê
  // este arquivo é root e vira `allowed-ips`, então um endereço de fora (resto
  // de uma sub-rede antiga) não pode passar por aqui.
  const server = tunnelServer();
  const peers = rows
    .map((row) => ({ key: String(row.tunnel_public_key), address: String(row.tunnel_address), order: ipToInt(String(row.tunnel_address)) }))
    .filter((peer) => peer.order !== null && TUNNEL_KEY.test(peer.key))
    .filter((peer) => !server || isPeerAddress(server, peer.address))
    .sort((a, b) => a.order - b.order);
  const text = `${PEERS_HEADER}\n${peers.map((peer) => `${peer.key} ${peer.address}\n`).join('')}`;

  // A pasta é criada pelo INSTALADOR (root), nunca daqui: `wireguard/` tem de
  // ser de root, e um `mkdir` do painel antes da instalação deixaria uma pasta
  // do usuário do painel no lugar — que o instalador, com razão, recusa.
  // Sem a pasta o túnel não está instalado e não há a quem dar o recado.
  try {
    if (!(await fs.promises.stat(PANEL_DIR)).isDirectory()) return 0;
  } catch {
    return 0;
  }
  // Temporário no MESMO diretório: o `rename` só é atômico dentro do mesmo
  // sistema de arquivos, e o root nunca pode ler um arquivo pela metade.
  const temporary = path.join(PANEL_DIR, `.peers.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    await fs.promises.writeFile(temporary, text, { mode: 0o644 });
    await fs.promises.rename(temporary, PEERS_FILE);
  } catch (error) {
    await fs.promises.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  return peers.length;
}

let peersQueue = Promise.resolve();

/**
 * Reescreve `panel/peers` com as RBs do túnel de todos os provedores.
 *
 * Em fila: cada reescrita lê o banco DEPOIS de a anterior terminar, para que a
 * mais antiga nunca grave por cima da mais nova. Não lança — o arquivo é um
 * recado para o instalador, e não conseguir escrevê-lo não pode derrubar o
 * pedido de quem cadastrou a RB (a próxima reescrita, ou a subida, repõe).
 */
export function writeTunnelPeers() {
  const run = peersQueue.then(async () => {
    try {
      await writePeersNow();
      return true;
    } catch (error) {
      console.warn(`Could not write the tunnel peers file: ${error.message}`);
      return false;
    }
  });
  peersQueue = run;
  return run;
}

/**
 * O último handshake de cada peer, pelo que o root publicou em `status`
 * (`<chave pública>\t<epoch em segundos>`, 0 = nunca). Sem arquivo, mapa vazio.
 */
export function tunnelStatus() {
  const status = new Map();
  const text = readSmallFile(STATUS_FILE, MAX_STATUS_BYTES);
  if (text === null) return status;
  for (const line of text.split('\n')) {
    const [key, epoch] = line.trim().split(/\s+/);
    if (!key || !TUNNEL_KEY.test(key) || !/^\d{1,12}$/.test(epoch ?? '')) continue;
    const seconds = Number(epoch);
    status.set(key, seconds > 0 ? new Date(seconds * 1000) : null);
  }
  return status;
}

function blocked() {
  return new RouterError('routers.blockedAddress', {}, { status: 422, code: 'router_address_blocked' });
}

/**
 * O transporte `wireguard`: o egresso do painel, com a faixa privada liberada
 * para UM endereço — o que foi reservado para esta RB.
 *
 * `allowPrivateAddresses` desliga a guarda que impede um provedor de apontar o
 * painel para dentro da rede do servidor, então a conferência aqui é o que fica
 * no lugar dela: o host do pedido tem de ser, literalmente, o endereço da RB, e
 * esse endereço tem de ser de RB na sub-rede do túnel (nunca o servidor). O
 * `address` vem sempre da linha do banco, nunca do formulário.
 */
export function wireguardTransport(address) {
  return Object.freeze({
    name: 'wireguard',
    async send({ url, method, headers, body, signal, verifyTls, maxBytes }) {
      const server = tunnelServer();
      if (!server) throw tunnelUnavailable();
      if (typeof address !== 'string' || !isPeerAddress(server, address)) throw blocked();
      const parsed = url instanceof URL ? url : new URL(String(url));
      if (parsed.hostname !== address) throw blocked();
      return GenieAcsEgress.fetch(parsed, {
        maxBytes,
        method,
        headers,
        body,
        signal,
        rejectUnauthorized: verifyTls,
        redirect: 'manual',
        allowPrivateAddresses: true
      });
    }
  });
}
