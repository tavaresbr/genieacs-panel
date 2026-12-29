import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * O cadastro completo de um provedor pelo console: `POST /api/platform/tenants`
 * com `billing`, e a consulta `GET /api/platform/cnpj`.
 *
 * O que se fixa aqui é o contrato das duas portas, sem a Receita: o provedor
 * nasce com o cadastro fiscal normalizado, um CNPJ errado não deixa provedor
 * para trás, e a consulta recusa o número inválido antes de sair para a rede.
 */
// Antes do `app.js`: o console só é montado na edição SaaS.
process.env.EDITION = 'saas';

const { call, getDb, startTestServers, stopTestServers } = await import('./helpers/harness.js');

const DONO = { username: 'dono', password: 'senha-do-dono-1', email: 'dono@exemplo.test' };
/** Um CNPJ de dígitos verificadores válidos, que não é de ninguém. */
const CNPJ = '11222333000181';

let token;
let panelUrl;
const url = (path) => `${panelUrl}${path}`;
const noConsole = (path, options = {}) => call(url(path), {
  ...options,
  headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) }
});

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(url('/api/auth/setup'), { method: 'POST', body: DONO });
  assert.equal(setup.status, 201, JSON.stringify(setup.body));
  token = setup.body.data.token;
  const db = getDb();
  const donoId = setup.body.data.user.id;
  if (!(await db('platform_admins').where({ user_id: donoId }).first())) {
    await db('platform_admins').insert({ user_id: donoId });
  }
});

after(async () => {
  await stopTestServers();
});

describe('cadastro completo do provedor pelo console', () => {
  it('cria o provedor já com o cadastro fiscal, normalizado', async () => {
    const res = await noConsole('/api/platform/tenants', {
      method: 'POST',
      body: {
        slug: 'tavares-fibra',
        name: 'Tavares Fibra',
        billing: {
          legalName: ' TAVARES TELECOM LTDA ',
          taxId: '11.222.333/0001-81',
          postalCode: '65000-000',
          city: 'São Luís',
          state: 'ma',
          email: 'financeiro@tavares.exemplo.test'
        }
      }
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.billing.taxId, CNPJ);
    assert.equal(res.body.data.billing.legalName, 'TAVARES TELECOM LTDA');

    const linha = await getDb()('tenants').where({ slug: 'tavares-fibra' }).first();
    assert.equal(linha.billing_tax_id, CNPJ);
    assert.equal(linha.billing_postal_code, '65000000');
    assert.equal(linha.billing_state, 'MA');
    assert.equal(linha.billing_city, 'São Luís');
    assert.equal(linha.billing_phone, null, 'campo ausente não é tocado');
  });

  it('recusa o CNPJ errado sem deixar o provedor para trás', async () => {
    const res = await noConsole('/api/platform/tenants', {
      method: 'POST',
      body: { slug: 'cnpj-errado', name: 'CNPJ errado', billing: { taxId: '11222333000182' } }
    });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(await getDb()('tenants').where({ slug: 'cnpj-errado' }).first(), undefined);
  });

  it('recusa um cadastro que não é um objeto', async () => {
    const res = await noConsole('/api/platform/tenants', {
      method: 'POST',
      body: { slug: 'cadastro-lista', name: 'Lista', billing: ['x'] }
    });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(await getDb()('tenants').where({ slug: 'cadastro-lista' }).first(), undefined);
  });

  it('continua criando sem cadastro, como o formulário rápido', async () => {
    const res = await noConsole('/api/platform/tenants', {
      method: 'POST', body: { slug: 'sem-cadastro', name: 'Sem cadastro' }
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.billing.taxId, null);
  });
});

describe('GET /api/platform/cnpj', () => {
  it('exige o console', async () => {
    const res = await call(url(`/api/platform/cnpj?cnpj=${CNPJ}`));
    assert.ok([401, 403].includes(res.status), `status ${res.status}`);
  });

  it('recusa o que não é um CNPJ antes de consultar', async () => {
    const res = await noConsole('/api/platform/cnpj?cnpj=11222333000182');
    assert.equal(res.status, 400, JSON.stringify(res.body));
  });

  it('devolve o cadastro da Receita e quem já tem o CNPJ', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async (url, ...resto) => {
      if (!String(url).includes('brasilapi.com.br/api/cnpj')) return original(url, ...resto);
      return new Response(JSON.stringify({
        razao_social: 'TAVARES TELECOM LTDA', nome_fantasia: 'TAVARES FIBRA',
        cep: '65000000', logradouro: 'DAS FLORES', descricao_tipo_de_logradouro: 'RUA',
        numero: '10', bairro: 'CENTRO', municipio: 'SAO LUIS', uf: 'MA'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    try {
      const res = await noConsole(`/api/platform/cnpj?cnpj=${CNPJ}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.taxId, CNPJ);
      assert.equal(res.body.data.legalName, 'TAVARES TELECOM LTDA');
      assert.equal(res.body.data.tradeName, 'TAVARES FIBRA');
      assert.equal(res.body.data.addressLine, 'RUA DAS FLORES');
      assert.deepEqual(res.body.data.existing.map((p) => p.slug), ['tavares-fibra']);
    } finally {
      globalThis.fetch = original;
    }
  });
});
