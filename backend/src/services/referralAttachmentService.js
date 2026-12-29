import fs from 'node:fs/promises';
import path from 'node:path';
import crypto, { randomBytes, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { getDb, tdb, tinsertReturningId } from '../config/database.js';
import { DATA_DIR } from '../config/paths.js';
import { currentTenantId } from '../config/tenantContext.js';
import { REFERRAL_ATTACHMENT_RETENTION } from '../config/retention.js';
import { forEveryTenant } from '../config/tenantJobs.js';
import { createSecretBox } from '../utils/secretBox.js';
import { sanitizeFileName, sniffProof } from './paymentProofService.js';
import { WaError } from './whatsappConfigService.js';

/**
 * Os anexos do cadastro completo de um indicado: frente e verso do documento e
 * comprovante de endereço. São documentos PESSOAIS, por isso:
 *
 * - os bytes ficam CIFRADOS (AES-256-GCM, mesma chave-mãe do `secretBox`, contexto
 *   próprio) em `DATA_DIR/referral-attachments/t<id>/<aleatório>`: o nome em
 *   disco é sempre um id aleatório, nunca o nome enviado (que é só texto de
 *   exibição);
 * - nada deles vai a log, e a resposta pública devolve só id, tipo, nome e tamanho;
 * - sobem ANTES do cadastro (`referral_id` nulo, "solto"), um por um, e o envio
 *   do cadastro referencia os ids. Solto com mais de 2 h é apagado; vinculado é
 *   apagado 30 dias depois que a indicação sai de "novo" (confirmada ou perdida)
 *   e junto com a indicação na exclusão do art. 18 (ver `purge`).
 */
export const ATTACHMENT_DIR = 'referral-attachments';
export const ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024;
export const ATTACHMENT_KINDS = Object.freeze(['doc_front', 'doc_back', 'address_proof']);
/** Chave do corpo do cadastro (`attachments`) para cada `kind`. */
export const ATTACHMENT_FIELDS = Object.freeze({ docFront: 'doc_front', docBack: 'doc_back', addressProof: 'address_proof' });
export const ATTACHMENT_UPLOAD_PATH = '/api/customer/referral/attachments';
/**
 * As cotas do upload anônimo, em camadas (quem passa de uma camada recebe 429):
 *
 * 1. por endereço: 30 envios em 15 min e 60 por dia (`rateLimit.js`, ANTES de ler o
 *    corpo) — é o que segura um anônimo só, sem prejudicar quem usa o mesmo link;
 * 2. por link (ou "geral") só uma VÁLVULA DE SEGURANÇA, alta de propósito: 300 anexos
 *    soltos por dia e 1,2 GB soltos. Um teto baixo por link deixaria um anônimo
 *    travar o formulário geral para todo mundo; este só pega abuso distribuído.
 *    Os soltos somem em 2 h, então o teto é de "agora", não acumulado.
 * 3. no processo: no máximo `MAX_CONCURRENT_UPLOADS` corpos sendo lidos ao mesmo tempo
 *    (cada um pode ocupar até 8 MB, mais a cópia cifrada).
 */
export const MAX_LOOSE_PER_LINK_DAY = 300;
export const MAX_LOOSE_BYTES_PER_LINK = 1200 * 1024 * 1024;
export const MAX_CONCURRENT_UPLOADS = 6;
/** O prazo curto que o cliente espera antes de repetir quando o servidor está cheio. */
export const UPLOAD_RETRY_AFTER_SECONDS = 2;
const GENERAL_KEY = 'general';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const LOOSE_MS = REFERRAL_ATTACHMENT_RETENTION.looseHours * HOUR_MS;
const BOUND_MS = REFERRAL_ATTACHMENT_RETENTION.boundDays * DAY_MS;
const BOUND_MAX_MS = REFERRAL_ATTACHMENT_RETENTION.boundMaxDays * DAY_MS;
const PURGE_INTERVAL_MS = HOUR_MS;
const PURGE_BATCH = 200;
/** Voltas por passada e provedor: o resto fica para a hora seguinte, sem carregar tudo na memória. */
const PURGE_MAX_BATCHES = 50;

let box;
const secretBox = () => {
  if (!box) box = createSecretBox(ATTACHMENT_SECRET_CONTEXT);
  return box;
};

const fail = (key, code, status = 400, vars = null) => new WaError(key, { code, status, vars });

/** O corpo cru do upload, com o 413 em JSON (a tela usa o `code`). */
export const referralAttachmentRawBody = [
  express.raw({ type: () => true, limit: ATTACHMENT_MAX_BYTES }),
  // Quatro argumentos de propósito: só assim o Express o trata como de erro.
  (err, req, res, next) => {
    if (err?.type !== 'entity.too.large') return next(err);
    const message = typeof req.t === 'function' ? req.t('whatsapp.referral.attachmentTooLarge', { max: '8 MB' }) : 'File too large';
    return res.status(413).json({ success: false, message, error: message, code: 'attachment_too_large' });
  }
];

/**
 * A chave do link: o contrato do token, ou `general`. Contrato comprido demais
 * para a coluna vira um resumo, e o prefixo impede que um contrato chamado
 * "general" caia na chave do formulário geral.
 */
export function linkKeyOf(contract) {
  if (contract === null || contract === undefined) return GENERAL_KEY;
  const text = String(contract);
  return text.length <= 90 ? `c:${text}` : `h:${crypto.createHash('sha256').update(text).digest('hex').slice(0, 40)}`;
}

/** Subpasta do provedor, relativa a `DATA_DIR`. */
export function attachmentDir(tenantId = currentTenantId()) {
  const id = Number(tenantId);
  if (!Number.isInteger(id) || id <= 0) throw new TypeError(`attachmentDir needs a provider id; received ${tenantId}`);
  return path.posix.join(ATTACHMENT_DIR, `t${id}`);
}

/** A subárvore do provedor em caminho absoluto (para a exclusão do provedor). */
export function attachmentRoot(tenantId = currentTenantId()) {
  return path.resolve(DATA_DIR, attachmentDir(tenantId));
}

/** O caminho absoluto de um arquivo gravado, ou `null` se o nome não é um id nosso. */
function resolveAttachmentPath(storageName, tenantId = currentTenantId()) {
  if (!/^[a-f0-9]{32}$/.test(String(storageName ?? ''))) return null;
  return path.join(attachmentRoot(tenantId), storageName);
}

/** Apaga os arquivos de uma lista de linhas; ausente é sucesso. Devolve quantos saíram. */
export async function removeAttachmentFiles(rows, tenantId = currentTenantId()) {
  let removed = 0;
  for (const row of rows) {
    const absolute = resolveAttachmentPath(row?.storage_name, tenantId);
    if (!absolute) continue;
    try {
      // eslint-disable-next-line no-await-in-loop -- um arquivo por vez, falha para o laço
      await fs.unlink(absolute);
      removed += 1;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return removed;
}

/**
 * Re-cifra os bytes de UM anexo com a `box` dada (a rotação da chave-mãe).
 * O arquivo novo nasce com OUTRO nome e a linha troca de uma vez (nome, iv, tag,
 * versão), só então o antigo sai: quem lê nunca vê arquivo de um jeito e linha do
 * outro, e uma queda no meio deixa só um arquivo cifrado sobrando.
 * `null` quando não há arquivo a mover; lança quando nenhuma chave abre o que há.
 */
export async function recryptAttachment(row, box, { dryRun = false } = {}) {
  const absolute = resolveAttachmentPath(row.storage_name);
  if (!absolute) return null;
  let stored;
  try {
    stored = await fs.readFile(absolute);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const plain = box.decryptBytes({ ciphertext: stored, iv: row.iv, tag: row.tag, keyVersion: row.key_version });
  if (!plain) return { unreadable: true };
  if (dryRun) return { unreadable: false };
  const sealed = box.encryptBytes(plain);
  const storageName = randomBytes(16).toString('hex');
  await fs.writeFile(resolveAttachmentPath(storageName), sealed.ciphertext, { flag: 'wx', mode: 0o600 });
  try {
    await tdb('referral_attachments').where({ id: row.id }).update({
      storage_name: storageName, iv: sealed.iv, tag: sealed.tag, key_version: sealed.keyVersion
    });
  } catch (error) {
    await fs.unlink(resolveAttachmentPath(storageName)).catch(() => {});
    throw error;
  }
  await fs.unlink(absolute).catch(() => {});
  return { unreadable: false };
}

/** O contexto do `secretBox` dos anexos (a rotação cria a própria caixa com ele). */
export const ATTACHMENT_SECRET_CONTEXT = 'skygenpanel-referral-attachment-v1';

const iso = (value) => (value ? new Date(value).toISOString() : null);
const ms = (value) => (value ? new Date(value).getTime() : NaN);

/** O que a resposta pública diz de um anexo: nunca o nome em disco, nem bytes. */
const presentPublic = (row, secret) => ({ id: Number(row.id), ref: `${Number(row.id)}.${secret}`, kind: row.kind, fileName: row.file_name, size: Number(row.size_bytes) });

/** O que o painel vê de um anexo de indicação. */
export const presentForPanel = (row) => ({
  id: Number(row.id),
  kind: row.kind,
  fileName: row.file_name,
  size: Number(row.size_bytes),
  createdAt: iso(row.created_at)
});

let activeUploads = 0;
/**
 * Reserva uma vaga de upload em andamento (`null` quando todas estão ocupadas).
 * Quem recebe a vaga devolve `release()` quando a resposta termina.
 */
export function acquireUploadSlot() {
  if (activeUploads >= MAX_CONCURRENT_UPLOADS) return null;
  activeUploads += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeUploads -= 1;
  };
}

/** Fila por chave (provedor + link): conferir, gravar e reconferir sem corrida. */
const queues = new Map();
function serialized(key, work) {
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.then(work, work);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const REF_FORMAT = /^(\d{1,10})\.([a-f0-9]{32})$/;

class ReferralAttachmentService {
  static #lastPassAt = 0;

  /** Valida o `kind` do upload. */
  static assertKind(kind) {
    // devolve o valor da própria lista, nunca o que veio da requisição
    const known = typeof kind === 'string' ? ATTACHMENT_KINDS.find((k) => k === kind) : undefined;
    if (!known) throw fail('whatsapp.referral.invalidKind', 'invalid_kind');
    return known;
  }

  /**
   * Guarda UM anexo solto do link `linkKey`. `rawBody` é o que o `express.raw`
   * entregou (qualquer outra forma é tratada como vazia).
   */
  static async store({ linkKey, kind, rawBody, fileName }) {
    const safeKind = this.assertKind(kind);
    const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.alloc(0);
    if (body.length === 0) throw fail('whatsapp.referral.attachmentEmpty', 'attachment_empty');
    if (body.length > ATTACHMENT_MAX_BYTES) throw fail('whatsapp.referral.attachmentTooLarge', 'attachment_too_large', 413, { max: '8 MB' });
    const mime = sniffProof(body);
    if (!mime) throw fail('whatsapp.referral.attachmentBadType', 'attachment_bad_type');

    const sealed = secretBox().encryptBytes(body);
    const storageName = randomBytes(16).toString('hex');
    const secret = randomBytes(16).toString('hex');
    const absolute = resolveAttachmentPath(storageName);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, sealed.ciphertext, { flag: 'wx', mode: 0o600 });

    const outOfQuota = async (id) => {
      const [usage] = await tdb('referral_attachments')
        .where({ link_key: linkKey }).whereNull('referral_id').where('created_at', '>', new Date(Date.now() - DAY_MS))
        .where('id', '<=', id)
        .count({ n: '*' }).sum({ bytes: 'size_bytes' });
      return Number(usage?.n ?? 0) > MAX_LOOSE_PER_LINK_DAY || Number(usage?.bytes ?? 0) > MAX_LOOSE_BYTES_PER_LINK;
    };
    try {
      // Gravar e RECONTAR andam em fila por link: no MySQL (REPEATABLE READ) a releitura
      // não enxerga a linha de um pedido concorrente, então só o banco não fecha a corrida.
      // Fica quem chegou antes (id menor); o excedente se desfaz e recebe o 429.
      const row = await serialized(`${currentTenantId()}|${linkKey}`, async () => {
        const id = await tinsertReturningId('referral_attachments', {
          link_key: linkKey,
          kind: safeKind,
          file_name: sanitizeFileName(fileName),
          mime,
          size_bytes: body.length,
          storage_name: storageName,
          secret_hash: sha256(secret),
          iv: sealed.iv,
          tag: sealed.tag,
          key_version: sealed.keyVersion,
          created_at: new Date()
        });
        if (await outOfQuota(id)) {
          await tdb('referral_attachments').where({ id }).del();
          throw fail('whatsapp.referral.attachmentsLimit', 'attachments_limit', 429);
        }
        return tdb('referral_attachments').where({ id }).first();
      });
      return presentPublic(row, secret);
    } catch (error) {
      await fs.unlink(absolute).catch(() => {});
      throw error;
    }
  }

  /**
   * Os três anexos que o cadastro completo cita, conferidos ANTES de criar a
   * indicação. Faltou algum → `attachments_required`; qualquer problema com um id
   * (não existe, é de outro link, já vinculado, vencido, tipo errado) é a MESMA
   * resposta `invalid_attachment`, para o formulário não virar consulta.
   * Devolve as linhas, na ordem frente, verso, comprovante.
   */
  static async claim(linkKey, attachments) {
    const wanted = attachments && typeof attachments === 'object' && !Array.isArray(attachments) ? attachments : {};
    const given = Object.keys(ATTACHMENT_FIELDS).map((field) => wanted[field]);
    if (given.some((value) => value === undefined || value === null || value === '')) {
      throw fail('whatsapp.referral.attachmentsRequired', 'attachments_required');
    }
    const refused = () => fail('whatsapp.referral.invalidAttachment', 'invalid_attachment');
    // A `ref` é `<id>.<segredo>`: o id sozinho (sequencial) não basta para citar o anexo de outro.
    const parsed = given.map((value) => (typeof value === 'string' ? REF_FORMAT.exec(value) : null));
    if (parsed.some((m) => !m)) throw refused();
    const ids = parsed.map((m) => Number(m[1]));
    if (new Set(ids).size !== ids.length) throw refused();
    const rows = await tdb('referral_attachments')
      .whereIn('id', ids).whereNull('referral_id').where({ link_key: linkKey })
      .where('created_at', '>', new Date(Date.now() - LOOSE_MS));
    const kinds = Object.values(ATTACHMENT_FIELDS);
    const ordered = ids.map((id, index) => {
      const row = rows.find((r) => Number(r.id) === id && r.kind === kinds[index]);
      if (!row) return null;
      const expected = Buffer.from(String(row.secret_hash), 'hex');
      const given_ = Buffer.from(sha256(parsed[index][2]), 'hex');
      return expected.length === given_.length && timingSafeEqual(expected, given_) ? row : null;
    });
    if (ordered.some((row) => !row)) throw refused();
    return ordered;
  }

  /**
   * Vincula os anexos conferidos à indicação recém-criada. Se outro envio
   * simultâneo levou algum no meio do caminho, nada fica vinculado e o chamador
   * desfaz a indicação (`false`). Com `trx`, roda dentro dela: no `false` o
   * chamador é quem desfaz a transação.
   */
  static async bind(referralId, rows, trx = null) {
    const now = new Date();
    const conflict = new Error('referral attachments already bound');
    const link = async (inside) => {
      const changed = await tdb('referral_attachments', inside)
        .whereIn('id', rows.map((row) => row.id)).whereNull('referral_id')
        .update({ referral_id: referralId, bound_at: now });
      if (changed !== rows.length) throw conflict;
    };
    try {
      if (trx) await link(trx);
      else await getDb().transaction(link);
      return true;
    } catch (error) {
      if (error === conflict) return false;
      throw error;
    }
  }

  /** Os anexos já vinculados a cada indicação (para a lista do painel), por id de indicação. */
  static async listByReferral(referralIds) {
    const ids = [...new Set(referralIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
    const byReferral = new Map();
    if (ids.length === 0) return byReferral;
    const rows = await tdb('referral_attachments').whereIn('referral_id', ids).orderBy('id');
    for (const row of rows) {
      const key = Number(row.referral_id);
      if (!byReferral.has(key)) byReferral.set(key, []);
      byReferral.get(key).push(presentForPanel(row));
    }
    return byReferral;
  }

  /** Os bytes DECIFRADOS de um anexo da indicação `referralId`; senão 404 (nunca revela o de outra). */
  static async file(referralId, attachmentId) {
    const notFound = () => fail('whatsapp.referral.attachmentNotFound', 'attachment_not_found', 404);
    const referral = Number(referralId);
    const attachment = Number(attachmentId);
    if (!Number.isInteger(referral) || referral <= 0 || !Number.isInteger(attachment) || attachment <= 0) throw notFound();
    const row = await tdb('referral_attachments').where({ id: attachment, referral_id: referral }).first();
    if (!row) throw notFound();
    const absolute = resolveAttachmentPath(row.storage_name);
    if (!absolute) throw notFound();
    let stored;
    try {
      stored = await fs.readFile(absolute);
    } catch (error) {
      if (error.code === 'ENOENT') throw notFound();
      throw error;
    }
    const buffer = secretBox().decryptBytes({ ciphertext: stored, iv: row.iv, tag: row.tag, keyVersion: row.key_version });
    if (!buffer) throw notFound();
    return { buffer, mime: row.mime, fileName: row.file_name, kind: row.kind };
  }

  /**
   * A purga DESTE provedor (no escopo): solto com mais de 2 h, e vinculado cuja
   * indicação saiu de "novo" (confirmada ou perdida) há mais de 30 dias. Os
   * arquivos saem antes das linhas — falha de disco deixa a linha para a próxima
   * volta, em vez de arquivo órfão que nada mais aponta.
   */
  static async purge({ now = new Date() } = {}) {
    const summary = { loose: 0, bound: 0 };
    const sweep = async (condition) => {
      let removed = 0;
      for (let batch = 0; batch < PURGE_MAX_BATCHES; batch += 1) {
        // eslint-disable-next-line no-await-in-loop -- lotes em série, só `PURGE_BATCH` linhas na memória
        const rows = await condition(tdb('referral_attachments')).orderBy('id').limit(PURGE_BATCH);
        if (rows.length === 0) break;
        // eslint-disable-next-line no-await-in-loop
        await removeAttachmentFiles(rows);
        // eslint-disable-next-line no-await-in-loop
        await tdb('referral_attachments').whereIn('id', rows.map((row) => row.id)).del();
        removed += rows.length;
        if (rows.length < PURGE_BATCH) break;
      }
      return removed;
    };
    // Solto: mais de 2 h.
    const looseBefore = new Date(now.getTime() - LOOSE_MS);
    summary.loose = await sweep((q) => q.whereNull('referral_id').where('created_at', '<', looseBefore));
    // Vinculado: 30 dias depois de a indicação sair de "novo" (`release_at`)...
    const releasedBefore = new Date(now.getTime() - BOUND_MS);
    summary.bound = await sweep((q) => q.whereNotNull('referral_id').whereNotNull('release_at').where('release_at', '<', releasedBefore));
    // ...e o TETO ABSOLUTO: no máximo 90 dias desde o vínculo, qualquer que seja o estado da indicação.
    const boundBefore = new Date(now.getTime() - BOUND_MAX_MS);
    summary.bound += await sweep((q) => q.whereNotNull('referral_id').where('bound_at', '<', boundBefore));
    return summary;
  }

  /**
   * Marca (ou desmarca, com `released = false`) que a indicação saiu de "novo" para o
   * fim — confirmada ou perdida —, o que começa a contar os 30 dias dos anexos dela.
   * Voltar para "novo"/"em contato" zera o relógio.
   */
  static async setReleased(referralId, released, at = new Date()) {
    const query = tdb('referral_attachments').where({ referral_id: referralId });
    if (released) await query.whereNull('release_at').update({ release_at: at });
    else await query.update({ release_at: null });
  }

  /**
   * A volta do agendador: de hora em hora (`force` ignora o relógio, para os
   * testes), em TODO provedor — suspenso também, porque a pergunta é "de quem
   * ainda guardo documento?". Nunca lança: o que falha vai ao log, sem dado do cliente.
   */
  static async schedulerPass({ now = new Date(), force = false } = {}) {
    const total = { loose: 0, bound: 0 };
    if (!force && Date.now() - this.#lastPassAt < PURGE_INTERVAL_MS) return total;
    this.#lastPassAt = Date.now();
    try {
      await forEveryTenant(async () => {
        const done = await this.purge({ now });
        total.loose += done.loose;
        total.bound += done.bound;
      }, {
        onError: (error, tenant) => {
          console.warn(`Referral attachment purge failed for provider ${tenant.slug}: ${error.code || error.message}`);
        }
      });
    } catch (error) {
      console.warn(`Referral attachment purge failed: ${error.code || error.message}`);
    }
    return total;
  }
}

export default ReferralAttachmentService;
