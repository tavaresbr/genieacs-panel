import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Só `PORTAL_BASE_DOMAIN`, sem `TENANT_BASE_DOMAIN`: o painel de endereço único
 * mais o portal por subdomínio (`<slug>.portal…`).
 *
 * Ligar o domínio do portal NÃO pode tirar o painel do ar. Antes, qualquer
 * domínio-base fazia o resolvedor exigir que o host nomeasse o provedor, e o
 * endereço do painel (que não nomeia ninguém) respondia 404 em toda a API.
 * O portal, esse sim, continua estrito: host que não diz de quem é não cai no
 * primeiro provedor.
 */
process.env.EDITION = 'saas';
delete process.env.TENANT_BASE_DOMAIN;
process.env.PORTAL_BASE_DOMAIN = 'portal.test';

const { startTestServers, stopTestServers } = await import('./helpers/harness.js');

let panelUrl;
let portalUrl;

function callAs(baseUrl, host, path) {
  const target = new URL(`${baseUrl}${path}`);
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: target.hostname, port: target.port, path: target.pathname + target.search,
      headers: { Host: host }
    }, (response) => {
      const chunks = [];
      response.on('data', (c) => chunks.push(c));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch { body = text; }
        resolve({ status: response.statusCode, body });
      });
    });
    request.on('error', reject);
    request.end();
  });
}

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
});

after(async () => {
  await stopTestServers();
});

describe('só o domínio do portal configurado', () => {
  it('o painel de endereço único continua respondendo', async () => {
    const res = await callAs(panelUrl, 'painel.test', '/api/tenant/public');
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  it('o portal resolve o provedor pelo subdomínio', async () => {
    const res = await callAs(portalUrl, 'default.portal.test', '/api/customer/brand');
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  it('o portal recusa host que não nomeia provedor, em vez de cair no primeiro', async () => {
    for (const host of ['portal.test', 'painel.test', 'outro.test']) {
      const res = await callAs(portalUrl, host, '/api/customer/brand');
      assert.equal(res.status, 404, host);
    }
  });

  it('o portal recusa um provedor que não existe', async () => {
    const res = await callAs(portalUrl, 'naoexiste.portal.test', '/api/customer/brand');
    assert.equal(res.status, 404);
  });
});
