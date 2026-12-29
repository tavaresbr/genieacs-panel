import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { tdb, tinsertReturningId } from '../config/database.js';
import { DATA_DIR } from '../config/paths.js';
import { currentTenantId } from '../config/tenantContext.js';
import { allNoticeKeysOf } from '../utils/noticeKey.js';
import ContactNoticeService, { today } from './contactNoticeService.js';
import { ContactProfileError } from './contactProfileService.js';

/**
 * O comprovante de pagamento que o operador anexa ao recebimento de um cliente
 * (foto/print de PIX ou PDF) e guarda no painel. NÃO é enviado ao cliente.
 *
 * É do CLIENTE, como o aviso fixo: grava em `client_key` = `noticeKeyOf(linha)`
 * e lê por todas as chaves que já foram da linha (`allNoticeKeysOf`). O
 * upload é independente do `settle` (o front o chama depois que o recebimento
 * dá certo, e também pelo cartão "Comprovantes" da ficha).
 *
 * Os bytes ficam em `DATA_DIR/payment-proofs/t<id>/<aleatório>.<ext>`: pasta
 * PRÓPRIA, e não `wa-media`, porque o varredor de `wa-media` apaga o que não
 * tem linha de mensagem. O nome em disco é sempre um id aleatório — nunca vem
 * do nome enviado, que é só texto de exibição.
 */
export const PROOF_DIR = 'payment-proofs';
export const PROOF_MAX_BYTES = 10 * 1024 * 1024;
export const PROOFS_PER_CLIENT = 200;
export const PROOF_UPLOAD_PATH = '/api/contacts/:key/payment-proofs';
const FIELD_MAX = 64;
const NAME_MAX = 255;
const AMOUNT_MAX_CENTS = 1_000_000 * 100;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

/** O tipo pelos bytes (o Content-Type declarado é ignorado), ou `null`. */
export function sniffProof(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 5 && buf.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

/** O corpo cru do upload, com o 413 em JSON (o `message` genérico; a tela usa o `code`). */
export const paymentProofRawBody = [
  express.raw({ type: () => true, limit: PROOF_MAX_BYTES }),
  // Quatro argumentos de propósito: só assim o Express o trata como de erro.
  (err, req, res, next) => {
    if (err?.type !== 'entity.too.large') return next(err);
    const message = typeof req.t === 'function' ? req.t('paymentProof.fileTooLarge', { max: '10 MB' }) : 'File too large';
    return res.status(413).json({ success: false, message, error: message, code: 'file_too_large' });
  }
];

const fail = (key, code, status = 400, vars = null) => new ContactProfileError(key, { code, status, vars });
const invalid = (field) => fail('paymentProof.invalidField', 'invalid_field', 400, { field });
const notFound = () => fail('paymentProof.notFound', 'not_found', 404);

/** Nome para exibição: sem controle, barras nem reservados do cabeçalho. */
export function sanitizeFileName(value) {
  let name = String(value ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/]+/g, '_')
    .replace(/["]/g, "'")
    .trim();
  name = [...name].slice(0, NAME_MAX).join('');
  return name.replace(/^\.+/, '') || 'comprovante';
}

function isRealDay(value) {
  const m = DAY.exec(value);
  if (!m) return false;
  const [, y, mo, d] = m.map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

function shortText(value, field) {
  if (value === undefined) return null;
  if (typeof value !== 'string') throw invalid(field);
  const text = value.trim();
  if (!text) return null;
  if ([...text].length > FIELD_MAX || /[\u0000-\u001f\u007f]/.test(text)) throw invalid(field);
  return text;
}

/** Valida os metadados da query string. */
export function parseMeta(query = {}) {
  const meta = { contract: shortText(query.contract, 'contract'), invoiceId: shortText(query.invoiceId, 'invoiceId') };
  if (query.fileName !== undefined && typeof query.fileName !== 'string') throw invalid('fileName');
  meta.fileName = sanitizeFileName(query.fileName);
  meta.amountCents = null;
  if (query.amount !== undefined && query.amount !== '') {
    if (typeof query.amount !== 'string' || !/^\d{1,7}([.,]\d{1,2})?$/.test(query.amount.trim())) throw invalid('amount');
    const cents = Math.round(Number(query.amount.trim().replace(',', '.')) * 100);
    if (!(cents > 0) || cents > AMOUNT_MAX_CENTS) throw invalid('amount');
    meta.amountCents = cents;
  }
  meta.paidAt = null;
  if (query.paidAt !== undefined && query.paidAt !== '') {
    if (typeof query.paidAt !== 'string' || !isRealDay(query.paidAt) || query.paidAt > today()) throw invalid('paidAt');
    meta.paidAt = query.paidAt;
  }
  return meta;
}

/** Subpasta do provedor em escopo, relativa a `DATA_DIR`. */
export function proofDir(tenantId = currentTenantId()) {
  const id = Number(tenantId);
  if (!Number.isInteger(id) || id <= 0) throw new TypeError(`proofDir needs a provider id; received ${tenantId}`);
  return path.posix.join(PROOF_DIR, `t${id}`);
}

/** A subárvore do provedor em caminho absoluto (para a exclusão do provedor). */
export function proofRoot(tenantId = currentTenantId()) {
  return path.resolve(DATA_DIR, proofDir(tenantId));
}

/** O caminho absoluto de um arquivo gravado, ou `null` se escapa da pasta do provedor. */
export function resolveProofPath(storagePath, tenantId = currentTenantId()) {
  const root = proofRoot(tenantId);
  const absolute = path.resolve(DATA_DIR, String(storagePath ?? ''));
  return absolute.startsWith(root + path.sep) ? absolute : null;
}

/** Apaga arquivos de uma lista de linhas; ausente é sucesso. Devolve quantos saíram. */
export async function removeProofFiles(rows, tenantId = currentTenantId()) {
  let removed = 0;
  for (const row of rows) {
    const absolute = resolveProofPath(row?.storage_path, tenantId);
    if (!absolute) continue;
    try {
      await fs.unlink(absolute);
      removed += 1;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return removed;
}

const iso = (value) => (value ? new Date(value).toISOString() : null);

function present(row) {
  return {
    id: row.id,
    contract: row.contract ?? null,
    invoiceId: row.invoice_id ?? null,
    amount: row.amount_cents === null || row.amount_cents === undefined ? null : row.amount_cents / 100,
    paidAt: row.paid_at ?? null,
    fileName: row.file_name,
    mime: row.mime,
    size: row.size_bytes,
    uploadedBy: row.uploaded_by ?? null,
    uploadedAt: iso(row.uploaded_at)
  };
}

class PaymentProofService {
  /** As chaves do cliente desta ficha; a primeira é a de hoje, onde se grava. */
  static async clientKeys(key) {
    const keys = allNoticeKeysOf(await ContactNoticeService.rowOf(key));
    if (keys.length === 0) throw notFound();
    return keys;
  }

  static async list(key, { invoiceId, contract } = {}) {
    const query = tdb('payment_proofs').whereIn('client_key', await this.clientKeys(key));
    const inv = shortText(invoiceId, 'invoiceId');
    const con = shortText(contract, 'contract');
    if (inv) query.where({ invoice_id: inv });
    if (con) query.where({ contract: con });
    const rows = await query.orderBy('uploaded_at', 'desc').orderBy('id', 'desc');
    return rows.map(present);
  }

  static async attach(key, rawBody, query, actor) {
    const clientKeys = await this.clientKeys(key);
    const [clientKey] = clientKeys;
    // `express.raw` entrega um Buffer; qualquer outra forma (corpo JSON, array) é tratada como vazia.
    // A cópia fixa o tipo: daqui para a frente só existe um Buffer nosso.
    const body = Buffer.isBuffer(rawBody) ? Buffer.from(rawBody) : Buffer.alloc(0);
    if (body.length === 0) throw fail('paymentProof.emptyFile', 'empty_file');
    if (body.length > PROOF_MAX_BYTES) throw fail('paymentProof.fileTooLarge', 'file_too_large', 413, { max: '10 MB' });
    const meta = parseMeta(query);
    const mime = sniffProof(body);
    if (!mime) throw fail('paymentProof.unsupportedType', 'unsupported_type', 415);
    const [{ n }] = await tdb('payment_proofs').whereIn('client_key', clientKeys).count({ n: '*' });
    if (Number(n) >= PROOFS_PER_CLIENT) {
      throw fail('paymentProof.limitReached', 'proof_limit', 409, { max: PROOFS_PER_CLIENT });
    }

    const storagePath = path.posix.join(proofDir(), `${randomBytes(16).toString('hex')}.${TYPES[mime]}`);
    const absolute = resolveProofPath(storagePath);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, body, { flag: 'wx', mode: 0o600 });
    let id;
    try {
      id = await tinsertReturningId('payment_proofs', {
        client_key: clientKey,
        contract: meta.contract,
        invoice_id: meta.invoiceId,
        amount_cents: meta.amountCents,
        paid_at: meta.paidAt,
        file_name: meta.fileName,
        mime,
        size_bytes: body.length,
        storage_path: storagePath,
        uploaded_by: actor ?? null,
        uploaded_at: new Date()
      });
    } catch (error) {
      await fs.unlink(absolute).catch(() => {});
      throw error;
    }
    const row = await tdb('payment_proofs').where({ id }).first();
    return present(row);
  }

  /** A linha do comprovante SE for deste cliente; senão 404 (nunca revela o de outro). */
  static async rowOf(key, id) {
    const clientKeys = await this.clientKeys(key);
    const num = Number(id);
    if (!Number.isInteger(num) || num <= 0 || String(num) !== String(id)) throw notFound();
    const row = await tdb('payment_proofs').where({ id: num }).whereIn('client_key', clientKeys).first();
    if (!row) throw notFound();
    return row;
  }

  static async file(key, id) {
    const row = await this.rowOf(key, id);
    const absolute = resolveProofPath(row.storage_path);
    if (!absolute) throw notFound();
    let buffer;
    try {
      buffer = await fs.readFile(absolute);
    } catch (error) {
      if (error.code === 'ENOENT') throw notFound();
      throw error;
    }
    return { id: row.id, contract: row.contract ?? null, buffer, mime: row.mime, fileName: row.file_name };
  }

  static async remove(key, id) {
    const row = await this.rowOf(key, id);
    await removeProofFiles([row]);
    await tdb('payment_proofs').where({ id: row.id }).del();
    return { id: row.id, contract: row.contract ?? null, invoiceId: row.invoice_id ?? null, size: row.size_bytes, mime: row.mime };
  }
}

export default PaymentProofService;
