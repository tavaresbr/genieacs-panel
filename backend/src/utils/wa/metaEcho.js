/**
 * Tradutor do eco do celular (`smb_message_echoes`, da Meta) para o evento que o
 * Evolution já entrega ao painel (`messages.upsert` com `key.fromMe = true`).
 *
 * É pura (sem rede, sem banco) de propósito: o formato de entrada vem da
 * documentação da Meta e ainda não foi confirmado com um número real (a B0 do
 * desenho), então cada decisão aqui é conservadora — o que não se reconhece é
 * PULADO com um motivo, nunca adivinhado. Mensagem perdida aparece nos
 * contadores; mensagem gravada errada, não.
 *
 * Formato (documentação da Meta):
 *   value.message_echoes[]: { from, to, to_user_id, id, timestamp, type, <type>: {...} }
 *   `to` some quando o cliente adotou nome de usuário e o telefone não está disponível.
 */

const PHONE_DIGITS = /^\d{5,20}$/;
const MESSAGE_ID = /^[\w.=+/-]{1,200}$/;
const MAX_BODY = 4096;

/** Tipos de mídia da Meta → nó que o painel já sabe resumir (`waMediaService.NOS_DE_MIDIA`). */
export const MEDIA_NODES = Object.freeze({
  image: 'imageMessage',
  video: 'videoMessage',
  audio: 'audioMessage',
  document: 'documentMessage',
  sticker: 'stickerMessage'
});

const skip = (reason) => ({ ok: false, reason });

function text(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/**
 * Um item de `message_echoes` → o item que `WaInboundService` espera em `data`.
 * `{ ok: true, item, media }` (`media`: `{ id, node }` ou `null`) ou `{ ok: false, reason }`.
 */
export function traduzirEco(echo) {
  if (!echo || typeof echo !== 'object') return skip('invalid_echo');

  const id = typeof echo.id === 'string' ? echo.id : '';
  if (!MESSAGE_ID.test(id)) return skip('no_message_id');

  // O telefone vem com ou sem "+". Sem telefone (cliente só com identificador
  // da Meta) a mensagem é pulada: gravar o identificador como se fosse telefone é
  // o defeito que `waJid.js` existe para não repetir.
  const phone = String(echo.to ?? '').replace(/^\+/, '').trim();
  if (!phone) return skip('no_phone');
  if (!PHONE_DIGITS.test(phone)) return skip('invalid_phone');

  const seconds = Number(echo.timestamp);
  const messageTimestamp = Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined;

  const type = typeof echo.type === 'string' ? echo.type : '';
  let message;
  let media = null;
  if (type === 'text') {
    const body = text(echo.text?.body, MAX_BODY);
    if (!body) return skip('empty_text');
    message = { conversation: body };
  } else if (MEDIA_NODES[type]) {
    // O eco só traz o ID da mídia: os bytes são baixados pela Graph (`metaMediaService`).
    // Aqui só o resumo do tipo e a legenda; quem chama anexa os bytes se conseguir baixar.
    const node = echo[type] && typeof echo[type] === 'object' ? echo[type] : {};
    if (typeof node.id === 'string' && node.id) media = { id: node.id, node: MEDIA_NODES[type] };
    message = {
      [MEDIA_NODES[type]]: {
        mimetype: text(node.mime_type, 128) || undefined,
        caption: text(node.caption, MAX_BODY) || undefined,
        fileName: type === 'document' ? text(node.filename, 255) || undefined : undefined
      }
    };
  } else if (type === 'revoke' || type === 'edit') {
    // Apagar e editar mexem numa mensagem que já existe; é outro tratamento.
    return skip(`echo_${type}`);
  } else {
    return skip('unsupported_type');
  }

  return {
    ok: true,
    item: {
      key: { remoteJid: `${phone}@s.whatsapp.net`, fromMe: true, id },
      message,
      ...(messageTimestamp ? { messageTimestamp } : {})
    },
    // Presente só quando o eco é de mídia e traz o id para baixar.
    media
  };
}

/** O `status`/`last_error` de uma conta por evento de `account_update`. `null` = não é com o painel. */
export function efeitoDeAccountUpdate(value) {
  const event = typeof value?.event === 'string' ? value.event : '';
  switch (event) {
    case 'ACCOUNT_OFFBOARDED':
      return { status: 'disconnected', last_error: 'meta_offboarded' };
    case 'ACCOUNT_DELETED':
      return { status: 'disconnected', last_error: 'meta_account_deleted' };
    case 'PARTNER_REMOVED': {
      // `disconnection_info.reason` só vem para quem usava o app e a API juntos.
      const reason = typeof value?.disconnection_info?.reason === 'string' ? value.disconnection_info.reason : '';
      const code = /^[A-Z_]{1,40}$/.test(reason) ? `meta_${reason.toLowerCase()}` : 'meta_partner_removed';
      return { status: 'disconnected', last_error: code };
    }
    case 'ACCOUNT_RECONNECTED':
      return { status: 'connected', last_error: null };
    default:
      return null;
  }
}
