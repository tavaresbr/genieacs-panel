import crypto from 'node:crypto';
import express from 'express';
import WhatsAppAccount from '../../models/WhatsAppAccount.js';
import WhatsAppConfigService from '../../services/whatsappConfigService.js';
import { credencialDoPedido, tokenDaQuery } from './waWebhookAuth.js';

/**
 * Corpo grande no webhook do Evolution, só para quem prova o token.
 *
 * Mídia em base64 de uns 750 KB para cima passa do `express.json` global (1 MB)
 * e a mensagem inteira se perde. Subir o limite para todos abriria o painel a
 * qualquer um mandar corpos de dezenas de MB antes da autenticação. Aqui o
 * limite grande só vale quando o `?t=` da URL confere com o token de webhook de
 * alguma conta; sem token válido o pedido segue para o parser global (1 MB).
 * A autenticação completa — instância e token — continua na rota.
 *
 * A instância criada antes de o `?t=` existir (ou atrás de um proxy que reescreve
 * a URL) autentica pelo cabeçalho `apikey`, que a rota confere contra o token da
 * INSTÂNCIA. Ela também recebe mídia grande, então o desvio aceita esse
 * cabeçalho — mas só quando não há `?t=`: havendo, só ele vale, como na rota.
 */
export const WEBHOOK_BIG_BODY_LIMIT = '36mb';
const TTL_MS = 60_000;
const REFRESH_MIN_MS = 5_000;

const digest = (texto) => crypto.createHash('sha256').update(String(texto)).digest('hex');

let indice = new Set();
let indiceDeInstancia = new Set();
let montadoEm = 0;

/** Refaz o índice de digests dos tokens (guardam-se digests, não os tokens). */
async function montar() {
  const linhas = await WhatsAppAccount.listWebhookCredentials();
  const novo = new Set();
  const novoDeInstancia = new Set();
  for (const linha of linhas) {
    const token = WhatsAppConfigService.decryptWebhookToken(linha);
    if (token) novo.add(digest(token));
    const daInstancia = WhatsAppConfigService.decryptInstanceToken(linha);
    if (daInstancia) novoDeInstancia.add(digest(daInstancia));
  }
  indice = novo;
  indiceDeInstancia = novoDeInstancia;
  montadoEm = Date.now();
}

/** O segredo está no índice pedido? Um miss refaz os índices (no máximo a cada 5 s). */
async function conhecido(segredo, qual) {
  const texto = String(segredo ?? '');
  if (!texto || texto.length > 256) return false;
  const agora = Date.now();
  if (agora - montadoEm > TTL_MS) await montar();
  const d = digest(texto);
  if (qual().has(d)) return true;
  if (Date.now() - montadoEm > REFRESH_MIN_MS) {
    await montar();
    return qual().has(d);
  }
  return false;
}

/** O token da URL é de alguma conta? */
export async function tokenConhecido(token) {
  return conhecido(token, () => indice);
}

/** O cabeçalho `apikey` é o token de instância de alguma conta? */
export async function credencialConhecida(credencial) {
  return conhecido(credencial, () => indiceDeInstancia);
}

/** Zera o índice (testes). */
export function reiniciarIndice() {
  indice = new Set();
  indiceDeInstancia = new Set();
  montadoEm = 0;
}

const parserGrande = express.json({ limit: WEBHOOK_BIG_BODY_LIMIT });

/** Middleware: com token válido, lê o corpo com o limite grande; senão, deixa para o parser global. */
export function webhookBodyGate(req, res, next) {
  const tamanho = Number(req.headers['content-length'] || 0);
  // Só vale o desvio para corpo acima do limite comum; o resto passa como sempre.
  if (req.method !== 'POST' || !(tamanho > 1024 * 1024)) return next();
  const urlToken = tokenDaQuery(req.query);
  // Havendo `?t=`, só ele vale: um token de URL errado não é salvo por um cabeçalho certo.
  const prova = urlToken ? tokenConhecido(urlToken) : credencialConhecida(credencialDoPedido(req.headers));
  prova
    .then((ok) => (ok ? parserGrande(req, res, next) : next()))
    .catch(() => next());
}
