import Tenant from '../models/Tenant.js';
import { resolveTenantIdBySlug, tenantSlugFromHost } from '../middleware/tenantResolver.js';

/**
 * O `<head>` do portal do assinante/revenda para quem não executa JavaScript.
 *
 * A pré-visualização de link (WhatsApp, Telegram) lê só o HTML servido, e o
 * `portal.html` é igual para todos. Aqui o título e a descrição passam a dizer
 * o que o link é: "Portal da Revenda" para `?revenda=1`, "Portal do Cliente"
 * para o resto, sempre com o nome do provedor quando ele é conhecido.
 */

const FALLBACK_NAME = 'TR69 Controle';
const NAME_MAX = 80;

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** O texto do título e da descrição para o modo pedido. */
export function portalHeadText({ revenda, providerName }) {
  const name = String(providerName ?? '').trim().replace(/\s+/g, ' ').slice(0, NAME_MAX) || FALLBACK_NAME;
  return revenda
    ? { title: `Portal da Revenda · ${name}`, description: 'Acompanhe seus clientes, comissões e o link de indicação.', name }
    : { title: `Portal do Cliente · ${name}`, description: `Portal do cliente ${name}: faturas, Wi-Fi e conexão.`, name };
}

/** O `portal.html` desta requisição, com título, descrição e Open Graph. */
export function renderPortalHtml({ html, revenda = false, providerName = null }) {
  const { title, description, name } = portalHeadText({ revenda, providerName });
  const tags = [
    '<meta property="og:type" content="website" />',
    `<meta property="og:site_name" content="${esc(name)}" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    '<meta name="twitter:card" content="summary" />',
    `<meta name="twitter:title" content="${esc(title)}" />`,
    `<meta name="twitter:description" content="${esc(description)}" />`
  ].join('\n    ');
  return html
    // Função, não texto: o nome do provedor pode trazer `$'`, `$&` e afins, que a
    // substituição por texto trocaria por pedaços da própria página.
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${esc(title)}</title>`)
    .replace(/<meta\s+name="description"[^>]*>/i, () => `<meta name="description" content="${esc(description)}" />`)
    .replace('</head>', () => `    ${tags}\n  </head>`);
}

/** O nome do provedor que o host nomeia, ou null (host sem provedor, suspenso ou erro). */
export async function providerNameForHost(host) {
  try {
    const slug = tenantSlugFromHost(String(host ?? '').toLowerCase());
    const id = slug ? await resolveTenantIdBySlug(slug) : null;
    const row = id ? await Tenant.findPortalContactById(id) : null;
    return row?.name || null;
  } catch {
    return null;
  }
}
