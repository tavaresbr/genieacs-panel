import crypto from 'node:crypto';
import express from 'express';
import WhatsAppAccount from '../../models/WhatsAppAccount.js';
import WhatsAppConfigService from '../../services/whatsappConfigService.js';
import { tokenDaQuery } from './waWebhookAuth.js';

/**
 * Corpo grande no webhook do Evolution, só para quem prova o token.
 *
 * Mídia em base64 de uns 750 KB para cima passa do `express.json` global (1 MB)
 * e a mensagem inteira se perde. Subir o limite para todos abriria o painel a
 * qualquer um mandar corpos de dezenas de MB antes da autenticação. Aqui o
 * limite grande só vale quando o `?t=` da URL confere com o token de webhook de
 * alguma conta; sem token válido o pedido segue para o parser global (1 MB).
 * A autenticação completa — instância e token — continua na rota.
 */
export const WEBHOOK_BIG_BODY_LIMIT = '36mb';
const TTL_MS = 60_000;
const REFRESH_MIN_MS = 5_000;

const digest = (texto) => crypto.createHash('sha256').update(String(texto)).digest('hex');

let indice = new Set();
let montadoEm = 0;

/** Refaz o índice de digests dos tokens (guardam-se digests, não os tokens). */
async function montar() {
  const linhas = await WhatsAppAccount.listWebhookCredentials();
  const novo = new Set();
  for (const linha of linhas) {
    const token = WhatsAppConfigService.decryptWebhookToken(linha);
    if (token) novo.add(digest(token));
  }
  indice = novo;
  montadoEm = Date.now();
}

/** O token da URL é de alguma conta? Um miss refaz o índice (no máximo a cada 5 s). */
export async function tokenConhecido(token) {
  const texto = String(token ?? '');
  if (!texto || texto.length > 256) return false;
  const agora = Date.now();
  if (agora - montadoEm > TTL_MS) await montar();
  const d = digest(texto);
  if (indice.has(d)) return true;
  if (Date.now() - montadoEm > REFRESH_MIN_MS) {
    await montar();
    return indice.has(d);
  }
  return false;
}

/** Zera o índice (testes). */
export function reiniciarIndice() {
  indice = new Set();
  montadoEm = 0;
}

const parserGrande = express.json({ limit: WEBHOOK_BIG_BODY_LIMIT });

/** Middleware: com token válido, lê o corpo com o limite grande; senão, deixa para o parser global. */
export function webhookBodyGate(req, res, next) {
  const tamanho = Number(req.headers['content-length'] || 0);
  // Só vale o desvio para corpo acima do limite comum; o resto passa como sempre.
  if (req.method !== 'POST' || !(tamanho > 1024 * 1024)) return next();
  tokenConhecido(tokenDaQuery(req.query))
    .then((ok) => (ok ? parserGrande(req, res, next) : next()))
    .catch(() => next());
}
