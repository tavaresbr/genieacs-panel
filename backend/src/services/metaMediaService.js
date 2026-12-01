import crypto from 'node:crypto';
import { graphRequest, isMetaId } from './metaGraphClient.js';
import { safeFetch } from '../utils/wa/ssrfGuard.js';
import { MAX_MEDIA_BYTES } from './waMediaService.js';
import { comVagaDeDownload } from '../utils/wa/mediaQuota.js';
import WhatsAppConfigService from './whatsappConfigService.js';

/**
 * Baixa pela Graph a mídia de um eco do celular (fase B3 da ponte da Meta).
 *
 * O eco só traz o ID da mídia. São dois passos, os dois com o token do número:
 *   1. `GET /{media-id}` → `{ url, mime_type, sha256, file_size }`;
 *   2. `GET <url>` com o MESMO token no cabeçalho → os bytes.
 *
 * Duas regras duras, porque a `url` é dado de fora e o token vai junto:
 *   - o host tem de ser da Meta (`fbsbx.com`, `facebook.com`, `fbcdn.net`,
 *     `whatsapp.net`), em https, sem credencial na URL nem porta — qualquer outra
 *     coisa nem é chamada, para o token de um provedor nunca ir a um endereço
 *     escolhido por quem montou a resposta;
 *   - NENHUM redirecionamento é seguido (o cabeçalho de autorização seguiria
 *     junto): um 3xx é falha.
 *
 * Nunca lança: sem bytes a mensagem entra sem anexo, que é melhor que sem
 * mensagem (o mesmo contrato de `waMediaService`). O motivo da falha é um código
 * curto, sem URL nem token.
 */

const HOST_DA_META = /(^|\.)(fbsbx\.com|facebook\.com|fbcdn\.net|whatsapp\.net)$/i;
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** A URL de mídia que a Meta devolveu, só se for de um host dela. */
export function urlDaMidiaDaMeta(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  return HOST_DA_META.test(url.hostname) ? url : null;
}

async function baixarPadrao(url, metaToken) {
  const res = await safeFetch(url, {
    headers: { Authorization: `Bearer ${metaToken}`, Accept: '*/*' },
    timeoutMs: DOWNLOAD_TIMEOUT_MS,
    maxBytes: MAX_MEDIA_BYTES
  }, 0); // zero redirecionamentos: o token não pode seguir para outro endereço
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const declarado = Number(res.headers.get('content-length'));
  if (Number.isFinite(declarado) && declarado > MAX_MEDIA_BYTES) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const partes = [];
  let total = 0;
  for await (const pedaco of res.body ?? []) {
    total += pedaco.length;
    if (total > MAX_MEDIA_BYTES) {
      await res.body.cancel().catch(() => {});
      return null;
    }
    partes.push(Buffer.from(pedaco));
  }
  return total ? Buffer.concat(partes) : null;
}

/** Ponto de injeção para o teste: (url: URL, metaToken) => Buffer|null. */
let baixar = baixarPadrao;

export function setMetaMediaDownloader(fn) {
  baixar = typeof fn === 'function' ? fn : baixarPadrao;
}

class MetaMediaService {
  /**
   * @param {object} account a conta oficial (precisa do token do número, cifrado na linha)
   * @param {string} mediaId o id da mídia que veio no eco
   * @returns {Promise<{ ok: true, base64: string, mimetype: string } | { ok: false, reason: string }>}
   */
  static async baixarDoEco(account, mediaId) {
    const id = String(mediaId ?? '').trim();
    if (!isMetaId(id)) return { ok: false, reason: 'media_invalid_id' };
    let metaToken;
    try {
      metaToken = WhatsAppConfigService.decryptInstanceToken(account);
    } catch {
      return { ok: false, reason: 'media_no_token' };
    }
    if (!metaToken) return { ok: false, reason: 'media_no_token' };

    const info = await graphRequest({ path: `/${id}`, metaToken });
    if (!info.ok) return { ok: false, reason: 'media_lookup_failed' };
    const url = urlDaMidiaDaMeta(info.data?.url);
    if (!url) return { ok: false, reason: 'media_untrusted_host' };
    const size = Number(info.data?.file_size);
    if (Number.isFinite(size) && size > MAX_MEDIA_BYTES) return { ok: false, reason: 'media_too_large' };

    let bytes;
    try {
      bytes = await comVagaDeDownload(() => baixar(url, metaToken));
    } catch {
      return { ok: false, reason: 'media_download_failed' };
    }
    if (!bytes?.length) return { ok: false, reason: 'media_download_failed' };

    // A Meta diz o SHA-256 dos bytes: se não bater, o arquivo veio truncado ou trocado.
    const esperado = typeof info.data?.sha256 === 'string' ? info.data.sha256.trim().toLowerCase() : '';
    if (esperado && /^[0-9a-f]{64}$/.test(esperado)) {
      const real = crypto.createHash('sha256').update(bytes).digest('hex');
      if (real !== esperado) return { ok: false, reason: 'media_hash_mismatch' };
    }

    const mimetype = typeof info.data?.mime_type === 'string' ? info.data.mime_type.slice(0, 128) : '';
    return { ok: true, base64: bytes.toString('base64'), mimetype };
  }
}

export default MetaMediaService;
