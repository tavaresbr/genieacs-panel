import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { renderPortalHtml, portalHeadText } = await import('../src/services/portalHead.js');

const HTML = `<!doctype html><html><head>
    <meta name="description" content="Portal do cliente TR69 Controle" />
    <title>Portal do Cliente · TR69 Controle</title>
  </head><body></body></html>`;

describe('portalHead', () => {
  it('revenda: título "Portal da Revenda" com o nome do provedor e Open Graph', () => {
    const out = renderPortalHtml({ html: HTML, revenda: true, providerName: 'Tavares Fibra' });
    assert.match(out, /<title>Portal da Revenda · Tavares Fibra<\/title>/);
    assert.match(out, /og:title" content="Portal da Revenda · Tavares Fibra"/);
    assert.match(out, /og:description" content="Acompanhe seus clientes/);
    assert.ok(!out.includes('Portal do Cliente'));
  });

  it('assinante: título "Portal do Cliente" e o nome do provedor', () => {
    const out = renderPortalHtml({ html: HTML, revenda: false, providerName: 'Tavares Fibra' });
    assert.match(out, /<title>Portal do Cliente · Tavares Fibra<\/title>/);
    assert.match(out, /og:title" content="Portal do Cliente · Tavares Fibra"/);
  });

  it('sem nome do provedor cai em TR69 Controle', () => {
    assert.equal(portalHeadText({ revenda: true, providerName: null }).title, 'Portal da Revenda · TR69 Controle');
    assert.equal(portalHeadText({ revenda: false, providerName: '   ' }).name, 'TR69 Controle');
  });

  it('escapa o nome do provedor', () => {
    const out = renderPortalHtml({ html: HTML, revenda: true, providerName: '"><script>alert(1)</script>' });
    assert.ok(!out.includes('<script>alert'));
    assert.match(out, /&lt;script&gt;/);
  });
});
