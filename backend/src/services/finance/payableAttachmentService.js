/**
 * O anexo da conta a pagar (boleto, nota, recibo): uma foto ou um PDF por conta,
 * no mesmo molde do comprovante de pagamento (`paymentProofService.js`).
 *
 * Os bytes ficam em `DATA_DIR/finance-attachments/t<id>/<aleatório>.<ext>`; o
 * nome enviado é só texto de exibição e nunca entra no caminho.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { tdb } from '../../config/database.js';
import { DATA_DIR } from '../../config/paths.js';
import { currentTenantId } from '../../config/tenantContext.js';
import { PROOF_MAX_BYTES, sanitizeFileName, sniffProof } from '../paymentProofService.js';
import { FinanceError, fail, findPayableRow } from './financeStore.js';

export const PAYABLE_ATTACHMENT_DIR = 'finance-attachments';
export const PAYABLE_ATTACHMENT_UPLOAD_PATH = '/api/finance/payables/:id/attachment';

const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const EMPTY = { attachment_name: null, attachment_mime: null, attachment_size: null, attachment_path: null };

/** O corpo cru do upload, com o 413 em JSON. */
export const payableAttachmentRawBody = [
  express.raw({ type: () => true, limit: PROOF_MAX_BYTES }),
  // Quatro argumentos de propósito: só assim o Express o trata como de erro.
  (err, req, res, next) => {
    if (err?.type !== 'entity.too.large') return next(err);
    const message = typeof req.t === 'function' ? req.t('finance.error.fileTooLarge', { max: '10 MB' }) : 'File too large';
    return res.status(413).json({ success: false, message, error: message, code: 'fileTooLarge' });
  }
];

/** A subárvore do provedor em caminho absoluto (também para a exclusão do provedor). */
export function payableAttachmentRoot(tenantId = currentTenantId()) {
  const id = Number(tenantId);
  if (!Number.isInteger(id) || id <= 0) throw new TypeError(`payableAttachmentRoot needs a provider id; received ${tenantId}`);
  return path.resolve(DATA_DIR, PAYABLE_ATTACHMENT_DIR, `t${id}`);
}

/** O caminho absoluto de um arquivo gravado, ou `null` se escapa da pasta do provedor. */
export function resolveAttachmentPath(storagePath, tenantId = currentTenantId()) {
  const root = payableAttachmentRoot(tenantId);
  const absolute = path.resolve(DATA_DIR, String(storagePath ?? ''));
  return absolute.startsWith(root + path.sep) ? absolute : null;
}

/**
 * Apaga os arquivos, depois de a linha já ter mudado no banco: falha de disco
 * vira aviso, e não erro numa operação que já aconteceu.
 */
export async function removeAttachmentFiles(storagePaths) {
  for (const storagePath of storagePaths) {
    const absolute = storagePath ? resolveAttachmentPath(storagePath) : null;
    if (!absolute) continue;
    await fs.unlink(absolute).catch((error) => {
      if (error.code !== 'ENOENT') console.warn(`[finance] anexo ${storagePath} não pôde ser apagado: ${error.message}`);
    });
  }
}

/**
 * Troca o anexo da linha e apaga o anterior. A troca só vale se o anexo ainda é
 * o que foi lido: com dois envios juntos, o segundo relê e apaga o do primeiro,
 * e nenhum arquivo fica órfão. Devolve a linha como estava antes.
 */
async function replace(id, columns, { required = false } = {}) {
  for (;;) {
    const row = await findPayableRow(id);
    if (required && !row.attachment_path) fail('noAttachment', 404);
    const changed = await tdb('finance_payables')
      .where({ id: row.id, attachment_path: row.attachment_path ?? null })
      .update({ ...columns, updated_at: new Date() });
    if (changed) {
      await removeAttachmentFiles([row.attachment_path]);
      return row;
    }
  }
}

class PayableAttachmentService {
  /** Grava o arquivo e o liga à conta; substitui o anterior. */
  static async attach(id, rawBody, name) {
    const row = await findPayableRow(id);
    // `express.raw` entrega um Buffer; qualquer outra forma é tratada como vazia.
    const body = Buffer.isBuffer(rawBody) ? Buffer.from(rawBody) : Buffer.alloc(0);
    if (body.length === 0) fail('emptyFile');
    if (body.length > PROOF_MAX_BYTES) throw new FinanceError('finance.error.fileTooLarge', 413);
    const mime = sniffProof(body);
    if (!mime) fail('unsupportedType', 415);

    const storagePath = path.posix.join(
      PAYABLE_ATTACHMENT_DIR, `t${Number(currentTenantId())}`, `${randomBytes(16).toString('hex')}.${TYPES[mime]}`
    );
    const absolute = resolveAttachmentPath(storagePath);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, body, { flag: 'wx', mode: 0o600 });
    const fileName = sanitizeFileName(typeof name === 'string' ? name : '');
    try {
      await replace(row.id, {
        attachment_name: fileName, attachment_mime: mime, attachment_size: body.length, attachment_path: storagePath
      });
    } catch (error) {
      await fs.unlink(absolute).catch(() => {});
      throw error;
    }
    return { row, fileName, mime, size: body.length };
  }

  static async file(id) {
    const row = await findPayableRow(id);
    const absolute = row.attachment_path ? resolveAttachmentPath(row.attachment_path) : null;
    if (!absolute) fail('noAttachment', 404);
    let buffer;
    try {
      buffer = await fs.readFile(absolute);
    } catch (error) {
      if (error.code === 'ENOENT') fail('noAttachment', 404);
      throw error;
    }
    return { buffer, mime: row.attachment_mime, fileName: row.attachment_name };
  }

  static async detach(id) {
    const row = await replace(id, EMPTY, { required: true });
    return { row, mime: row.attachment_mime, size: row.attachment_size };
  }
}

export default PayableAttachmentService;
