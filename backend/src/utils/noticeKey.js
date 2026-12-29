import { tdb } from '../config/database.js';
import { timestampMs } from './helpers.js';

/**
 * A chave do aviso fixo (e dos comprovantes) de um cliente: o cliente no SGP
 * quando a linha o conhece, senão a própria linha. Em arquivo à parte para o
 * dossiê e a exclusão do assinante (LGPD) usarem a MESMA regra sem puxar o
 * serviço inteiro.
 *
 * É a chave em que se GRAVA. Para LER, use `allNoticeKeysOf`: a chave de uma
 * linha muda quando ela ganha o cliente (primeira edição, sincronização), e o
 * que foi gravado antes continua sendo dela.
 */
export function noticeKeyOf(row) {
  if (!row) return null;
  const ref = String(row.client_ref ?? '').trim();
  if (ref) return `client:${ref}`;
  if (row.id) return `contact:${row.id}`;
  // A ONT sem linha em `sgp_contacts` (ficha montada do vínculo): o contrato é o que há.
  return row.contract ? `contract:${row.contract}` : null;
}

/**
 * Todas as chaves que podem ser desta linha, em ordem de precedência: a de hoje
 * (`noticeKeyOf`) primeiro, depois as que ela pode ter tido — pela própria
 * linha, pelo contrato, e pelos clientes que o painel cria sozinho quando o
 * SGP não manda o id (`doc:<CPF/CNPJ>` e `contract:<contrato>`, ver
 * `ensureClient`).
 */
export function allNoticeKeysOf(row) {
  if (!row) return [];
  const ref = String(row.client_ref ?? '').trim();
  const contract = String(row.contract ?? '').trim();
  const document = String(row.document ?? '').trim();
  const keys = [noticeKeyOf(row)];
  if (ref) keys.push(`client:${ref}`);
  if (!contract && row.sgp_client_id) keys.push(`client:${row.sgp_client_id}`);
  if (row.id) keys.push(`contact:${row.id}`);
  if (contract) keys.push(`contract:${contract}`);
  if (document) keys.push(`client:doc:${document}`.slice(0, 71));
  if (contract || row.id) keys.push(`client:contract:${contract || row.id}`);
  return [...new Set(keys.filter(Boolean))];
}

/** Todas as chaves de aviso que podem ser de uma pessoa: pelas linhas, pelos contratos e pelo cliente. */
export function noticeKeysOf({ contatos = [], contratos = [], clientes = [] } = {}) {
  const keys = new Set();
  for (const row of contatos) for (const key of allNoticeKeysOf(row)) keys.add(key);
  for (const contract of contratos) {
    if (!contract) continue;
    keys.add(`contract:${contract}`);
    keys.add(`client:contract:${contract}`);
  }
  for (const client of clientes) if (client?.sgp_client_id) keys.add(`client:${client.sgp_client_id}`);
  return [...keys];
}

/**
 * Leva o aviso e os comprovantes das chaves antigas para a nova, do provedor em
 * escopo. O aviso é um só por chave: se há mais de um, fica o mais novo (os
 * outros saem com as leituras). Os comprovantes só mudam de chave.
 * Chame dentro da transação que muda o cliente da linha.
 */
export async function rekeyNotices(oldKeys, newKey, trx = null) {
  const from = [...new Set(oldKeys)].filter((key) => key && key !== newKey);
  if (!newKey || from.length === 0) return;
  await tdb('payment_proofs', trx).whereIn('client_key', from).update({ client_key: newKey });
  const notices = await tdb('contact_notices', trx).whereIn('notice_key', [newKey, ...from]);
  if (notices.length === 0) return;
  const age = (row) => timestampMs(row.updated_at) || 0;
  notices.sort((a, b) => (age(b) - age(a))
    || (Number(b.notice_key === newKey) - Number(a.notice_key === newKey))
    || (b.id - a.id));
  const [keep, ...stale] = notices;
  if (stale.length) {
    const ids = stale.map((row) => row.id);
    await tdb('contact_notice_reads', trx).whereIn('notice_id', ids).del();
    await tdb('contact_notices', trx).whereIn('id', ids).del();
  }
  if (keep.notice_key !== newKey) await tdb('contact_notices', trx).where({ id: keep.id }).update({ notice_key: newKey });
}
