import express from 'express';
import AppState from '../models/AppState.js';
import Tenant from '../models/Tenant.js';
import { currentTenantId } from '../config/tenantContext.js';
import { sniffImage } from './platformBrandingService.js';

/**
 * A marca do provedor no portal do assinante: nome, cor e logo.
 *
 * Mora em `app_state` (um blob por provedor, já com o filtro do provedor), como
 * a marca da plataforma: a imagem fica em base64 dentro dele, pequena por
 * contrato, sem disco nem tabela nova. SVG fica de fora de propósito — a imagem
 * sai da mesma origem do portal, e um SVG pode carregar script.
 */
export const PORTAL_BRAND_KEY = 'portal_brand';
export const PORTAL_BRAND_LOGO_PATH = '/api/settings/portal-brand/logo';
const LOGO_LIMIT = 256 * 1024;
const NAME_MAX = 60;
const LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export class PortalBrandError extends Error {
  constructor(message, { code, status = 400 } = {}) {
    super(message);
    this.name = 'PortalBrandError';
    this.code = code;
    this.status = status;
  }
}

/** O corpo cru da logo, com o 413 dito pelo código que a tela traduz. */
export const portalBrandRawBody = [
  express.raw({ type: () => true, limit: LOGO_LIMIT }),
  // Quatro argumentos de propósito: só assim o Express o trata como de erro.
  (err, req, res, next) => {
    if (err?.type !== 'entity.too.large') return next(err);
    return res.status(413).json({ success: false, message: 'Image too large', code: 'portal_brand_too_large' });
  }
];

async function lerBlob() {
  const bruto = await AppState.get(PORTAL_BRAND_KEY);
  if (!bruto) return {};
  try {
    const lido = JSON.parse(bruto);
    return lido && typeof lido === 'object' ? lido : {};
  } catch {
    return {};
  }
}

const gravar = (blob) => AppState.upsert(PORTAL_BRAND_KEY, JSON.stringify(blob));

/** `#RRGGBB` em minúsculas, ou null. Nada de nome de cor nem `url(...)`: o valor vira CSS. */
export function normalizeColor(value) {
  const text = String(value ?? '').trim();
  return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : null;
}

class PortalBrandService {
  /** O que o painel edita: o que foi salvo, sem inventar padrão. */
  static async read() {
    const blob = await lerBlob();
    return {
      name: blob.name ?? '',
      color: blob.color ?? '',
      hasLogo: Boolean(blob.logo?.data),
      logoVersion: blob.logo?.updatedAt ?? null
    };
  }

  /** O que o portal mostra, antes de haver sessão: nome (ou o do cadastro), cor e o endereço da logo. */
  static async publicView() {
    const blob = await lerBlob();
    let name = blob.name || '';
    if (!name) {
      const row = await Tenant.findPortalContactById(currentTenantId());
      name = String(row?.name ?? '').trim();
    }
    return {
      name: name || null,
      color: blob.color || null,
      logoUrl: blob.logo?.data
        ? `/api/customer/brand/logo?v=${encodeURIComponent(blob.logo.updatedAt ?? '')}`
        : null
    };
  }

  static async save({ name, color }) {
    const blob = await lerBlob();
    if (name !== undefined) {
      const text = String(name ?? '').trim();
      if (text.length > NAME_MAX) throw new PortalBrandError('Name too long', { code: 'portal_brand_name_invalid' });
      blob.name = text;
    }
    if (color !== undefined) {
      const text = String(color ?? '').trim();
      if (text === '') blob.color = '';
      else {
        const ok = normalizeColor(text);
        if (!ok) throw new PortalBrandError('Invalid color', { code: 'portal_brand_color_invalid' });
        blob.color = ok;
      }
    }
    await gravar(blob);
    return PortalBrandService.read();
  }

  static async saveLogo(input) {
    // O corpo vem da requisição: texto ou lista (parâmetro adulterado) não é imagem.
    if (typeof input === 'string' || Array.isArray(input) || !Buffer.isBuffer(input)) {
      throw new PortalBrandError('Empty body', { code: 'portal_brand_empty' });
    }
    const buffer = input;
    if (buffer.length === 0) {
      throw new PortalBrandError('Empty body', { code: 'portal_brand_empty' });
    }
    if (buffer.length > LOGO_LIMIT) {
      throw new PortalBrandError('Image too large', { code: 'portal_brand_too_large', status: 413 });
    }
    const mime = sniffImage(buffer);
    if (!mime || !LOGO_TYPES.has(mime)) {
      throw new PortalBrandError('Unsupported image type', { code: 'portal_brand_type_invalid', status: 415 });
    }
    const blob = await lerBlob();
    blob.logo = { mime, data: buffer.toString('base64'), updatedAt: new Date().toISOString() };
    await gravar(blob);
    return PortalBrandService.read();
  }

  static async removeLogo() {
    const blob = await lerBlob();
    delete blob.logo;
    await gravar(blob);
    return PortalBrandService.read();
  }

  /** Os bytes da logo, ou null. */
  static async logo() {
    const blob = await lerBlob();
    if (!blob.logo?.data) return null;
    return { mime: blob.logo.mime, buffer: Buffer.from(blob.logo.data, 'base64') };
  }
}

export default PortalBrandService;
