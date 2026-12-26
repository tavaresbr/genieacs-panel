/**
 * A política da plataforma para o modo túnel.
 *
 * O túnel libera a rede privada de cliente (`isCustomerPrivateAddress`), e
 * quem aponta o painel para dentro dela é o provedor com `ownership = 'own'`.
 * Sem um limite, essa porta serve para qualquer rede privada que o painel
 * enxergue: a ponte do Docker, um vizinho de VPC, o túnel de outro provedor.
 *
 * Duas camadas, ambas sobre o endereço JÁ RESOLVIDO (a mesma resolução que o
 * socket usa, então um DNS que muda depois da gravação não passa):
 *
 * - `GENIEACS_TUNNEL_ALLOWED_CIDRS` (lista separada por vírgula): as redes onde
 *   a plataforma monta túneis. Quando definida, o túnel só alcança endereço
 *   privado de cliente dentro dela. Sem a variável, vale o comportamento
 *   anterior (toda a rede privada de cliente), e a SaaS avisa no boot.
 * - Sempre, com ou sem lista: o endereço de qualquer interface do próprio
 *   servidor e a faixa das pontes de contêiner (docker0, br-*, veth*, ...) são
 *   recusados — é o painel e os vizinhos dele (banco, redis), não o ACS do
 *   cliente. Loopback e link-local já saem em `blockedAddressReason`.
 */

import net from 'node:net';
import os from 'node:os';
import { ipv4Bytes, ipv6Bytes, isCustomerPrivateAddress } from './blockedRanges.js';

/** Os bytes do endereço (4 ou 16); IPv4 embutido em IPv6 vale pelo v4. Null se não é IP. */
function addressBytes(address) {
  const text = String(address ?? '').replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv4(text)) return ipv4Bytes(text);
  const bytes = ipv6Bytes(text);
  if (!bytes) return null;
  const zeroThrough9 = bytes.slice(0, 10).every((byte) => byte === 0);
  if (zeroThrough9 && bytes[10] === 0xff && bytes[11] === 0xff) return bytes.slice(12);
  return bytes;
}

function prefixMatches(bytes, network, prefix) {
  if (bytes.length !== network.length) return false;
  let restante = prefix;
  for (let i = 0; i < bytes.length && restante > 0; i += 1) {
    const bits = Math.min(8, restante);
    const mask = (0xff << (8 - bits)) & 0xff;
    if ((bytes[i] & mask) !== (network[i] & mask)) return false;
    restante -= bits;
  }
  return true;
}

/** `10.20.0.0/16`, `fd00::/48` ou um endereço solto (/32, /128) → `{ network, prefix }` ou null. */
function parseCidr(text) {
  const [host, bits, extra] = String(text).trim().split('/');
  if (extra !== undefined || !host) return null;
  const network = addressBytes(host);
  if (!network) return null;
  const max = network.length * 8;
  if (bits === undefined) return { network, prefix: max };
  if (!/^\d{1,3}$/.test(bits) || Number(bits) > max) return null;
  return { network, prefix: Number(bits) };
}

/** A lista em texto → `{ entries, invalid }`; entrada que não é rede não entra, e é devolvida em `invalid`. */
export function parseCidrList(text) {
  const entries = [];
  const invalid = [];
  for (const item of String(text ?? '').split(',').map((part) => part.trim()).filter(Boolean)) {
    const parsed = parseCidr(item);
    if (parsed) entries.push(parsed);
    else invalid.push(item);
  }
  return { entries, invalid };
}

export function addressInCidrs(address, entries) {
  const bytes = addressBytes(address);
  if (!bytes) return false;
  return entries.some(({ network, prefix }) => prefixMatches(bytes, network, prefix));
}

let cached = { raw: undefined, value: null };

/**
 * As redes que a plataforma liberou para o túnel, ou null quando não há lista.
 * Variável definida mas sem nenhuma rede válida é lista VAZIA (nada passa):
 * errar a digitação não pode abrir o que a lista existe para fechar.
 */
export function tunnelAllowedCidrs() {
  const raw = process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS;
  if (cached.raw === raw) return cached.value;
  const value = raw === undefined || !raw.trim() ? null : parseCidrList(raw).entries;
  cached = { raw, value };
  return value;
}

const BRIDGE_INTERFACE = /^(docker|br-|veth|cni|cali|flannel|virbr|lxcbr|podman)/i;

/** Por que o endereço é do próprio servidor ou da rede de contêineres dele, ou null. */
export function ownHostAddressReason(address, interfaces = os.networkInterfaces()) {
  const bytes = addressBytes(address);
  if (!bytes) return null;
  for (const [name, list] of Object.entries(interfaces || {})) {
    for (const entry of list || []) {
      const own = addressBytes(entry.address);
      if (own && own.length === bytes.length && own.every((byte, i) => byte === bytes[i])) {
        return 'an address of this host';
      }
      if (BRIDGE_INTERFACE.test(name) && entry.cidr) {
        const rede = parseCidr(entry.cidr);
        if (rede && prefixMatches(bytes, rede.network, rede.prefix)) {
          return 'on a container bridge network of this host';
        }
      }
    }
  }
  return null;
}

const reservedNetworks = new Set();

/**
 * Registra uma rede que o modo túnel NUNCA alcança, com ou sem lista: `source`
 * devolve o CIDR (ou null quando a rede não existe agora).
 *
 * Existe para o túnel WireGuard das RBs (`services/routerTunnel.js`): a sub-rede
 * dele é privada de cliente pelo critério daqui, mas é do PAINEL — nela estão
 * as RBs de todos os provedores, e um provedor em modo túnel que apontasse o
 * GenieACS dele para lá falaria com a RB de outro. Registro em vez de import
 * para este arquivo continuar sem depender de `DATA_DIR`.
 */
export function reserveTunnelNetwork(source) {
  reservedNetworks.add(source);
}

function reservedNetworkReason(address) {
  for (const source of reservedNetworks) {
    let cidr = null;
    try { cidr = source(); } catch { cidr = null; }
    const rede = cidr ? parseCidr(cidr) : null;
    const bytes = rede ? addressBytes(address) : null;
    if (bytes && prefixMatches(bytes, rede.network, rede.prefix)) return "on the panel's own router tunnel network";
  }
  return null;
}

/**
 * O que o modo túnel recusa além do que `blockedAddressReason` já recusa, ou
 * null. `allowedCidrs` é o retorno de `tunnelAllowedCidrs()`.
 */
export function tunnelAddressRefusal(address, allowedCidrs) {
  const own = ownHostAddressReason(address);
  if (own) return own;
  const reserved = reservedNetworkReason(address);
  if (reserved) return reserved;
  if (allowedCidrs && isCustomerPrivateAddress(address) && !addressInCidrs(address, allowedCidrs)) {
    return 'outside the networks allowed for tunnel mode';
  }
  return null;
}

let warned = false;

/** Um aviso só, no boot da SaaS, enquanto o túnel não tem lista de redes. */
export function warnTunnelPolicy(log = console.warn) {
  if (warned) return;
  warned = true;
  const raw = process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS;
  if (raw === undefined || !raw.trim()) {
    log(
      'GENIEACS_TUNNEL_ALLOWED_CIDRS is not set: a provider in tunnel mode with its own GenieACS can point the panel '
      + 'at any private network the panel can reach. Set it to the CIDRs your tunnels use (see docs/saas-operations.md).'
    );
    return;
  }
  const { entries, invalid } = parseCidrList(raw);
  if (invalid.length) log(`GENIEACS_TUNNEL_ALLOWED_CIDRS has entries that are not networks and were ignored: ${invalid.join(', ')}`);
  if (!entries.length) log('GENIEACS_TUNNEL_ALLOWED_CIDRS has no valid network: tunnel mode will refuse every private address.');
}
