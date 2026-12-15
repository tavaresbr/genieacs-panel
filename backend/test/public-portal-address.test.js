import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * A entrada única da revenda (`tr69.com.br/revenda`): o código do provedor vira
 * o endereço do portal dele. Só o apex responde; todo "não" é o mesmo 404.
 */
process.env.EDITION = 'saas';
process.env.TENANT_BASE_DOMAIN = 'painel.test';
process.env.PORTAL_BASE_DOMAIN = 'portal.test';

const { getDb, startTestServers, stopTestServers } = await import('./helpers/harness.js');

let panelUrl;

function callAs(host, path) {
  const target = new URL(`${panelUrl}${path}`);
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

const noApex = (path) => callAs('painel.test', path);

before(async () => {
  ({ panelUrl } = await startTestServers());
  const db = getDb();
  await db('tenants').insert({ slug: 'suspenso', name: 'Suspenso SA', status: 'suspended', kind: 'provider' });
});

after(async () => {
  await stopTestServers();
});

describe('GET /api/public/portal-address', () => {
  it('devolve o endereço do portal de um provedor ativo, já no modo revenda', async () => {
    const res = await noApex('/api/public/portal-address?slug=default');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data, { url: 'https://default.portal.test/?revenda=1' });
  });

  it('aceita o código em maiúsculas e com espaço nas pontas', async () => {
    const res = await noApex('/api/public/portal-address?slug=%20DEFAULT%20');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.url, 'https://default.portal.test/?revenda=1');
  });

  it('responde o mesmo 404 para desconhecido, suspenso, inválido e reservado', async () => {
    const respostas = [];
    for (const slug of ['nao-existe', 'suspenso', 'A_B', 'www', '', 'a.b']) {
      const res = await noApex(`/api/public/portal-address?slug=${encodeURIComponent(slug)}`);
      assert.equal(res.status, 404, slug);
      respostas.push(JSON.stringify(res.body));
    }
    assert.equal(new Set(respostas).size, 1, 'as mensagens de 404 diferem entre si');
  });

  it('recusa slug que não é texto (array) sem estourar', async () => {
    const res = await noApex('/api/public/portal-address?slug=a&slug=b');
    assert.equal(res.status, 404);
  });

  it('não vaza nome nem id do provedor', async () => {
    const res = await noApex('/api/public/portal-address?slug=default');
    assert.deepEqual(Object.keys(res.body.data), ['url']);
  });

  it('não existe no host de um provedor', async () => {
    const res = await callAs('default.painel.test', '/api/public/portal-address?slug=default');
    assert.equal(res.status, 404);
  });
});
