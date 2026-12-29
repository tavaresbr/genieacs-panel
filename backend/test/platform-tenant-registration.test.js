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

  /** Encena as fontes públicas: `respostas` é por trecho de URL; o resto passa. */
  async function comFontes(respostas, fn) {
    const original = globalThis.fetch;
    const chamadas = [];
    globalThis.fetch = async (url, ...resto) => {
      const chave = Object.keys(respostas).find((trecho) => String(url).includes(trecho));
      if (!chave) return original(url, ...resto);
      chamadas.push(chave);
      const resposta = respostas[chave];
      return new Response(JSON.stringify(resposta.body ?? {}), {
        status: resposta.status ?? 200, headers: { 'Content-Type': 'application/json' }
      });
    };
    try {
      return await fn(chamadas);
    } finally {
      globalThis.fetch = original;
    }
  }

  const BRASILAPI_COMPLETA = {
    razao_social: 'TAVARES TELECOM LTDA', nome_fantasia: 'TAVARES FIBRA',
    cep: '65000000', logradouro: 'DAS FLORES', descricao_tipo_de_logradouro: 'RUA',
    numero: '10', bairro: 'CENTRO', municipio: 'SAO LUIS', uf: 'MA'
  };

  it('devolve o cadastro da Receita e quem já tem o CNPJ, com o cadastro de hoje', async () => {
    await comFontes({ 'brasilapi.com.br/api/cnpj': { body: BRASILAPI_COMPLETA } }, async (chamadas) => {
      const res = await noConsole(`/api/platform/cnpj?cnpj=${CNPJ}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.taxId, CNPJ);
      assert.equal(res.body.data.legalName, 'TAVARES TELECOM LTDA');
      assert.equal(res.body.data.tradeName, 'TAVARES FIBRA');
      assert.equal(res.body.data.addressLine, 'RUA DAS FLORES');
      assert.deepEqual(res.body.data.existing.map((p) => p.slug), ['tavares-fibra']);
      assert.equal(res.body.data.existing[0].billing.city, 'São Luís');
      assert.deepEqual(chamadas, ['brasilapi.com.br/api/cnpj'], 'endereço completo não gasta outra fonte');
    });
  });

  it('completa com a fonte seguinte o endereço que a primeira ocultou', async () => {
    // O empresário individual na BrasilAPI: CEP, bairro e cidade, sem rua,
    // número, e-mail nem telefone.
    const oculto = {
      razao_social: 'MARIA DA SILVA', nome_fantasia: 'MARIA NET', cep: '68180630',
      logradouro: '', numero: '', bairro: 'BELA VISTA', municipio: 'ITAITUBA', uf: 'PA',
      email: null, ddd_telefone_1: ''
    };
    const cnpjWs = {
      razao_social: 'OUTRO NOME QUE NAO VALE',
      estabelecimento: {
        nome_fantasia: 'MARIA NET', cep: '68180630', tipo_logradouro: 'TRAVESSA', logradouro: 'JOAO PESSOA',
        numero: '1383', bairro: 'BELA VISTA', cidade: { nome: 'ITAITUBA' }, estado: { sigla: 'PA' },
        email: 'maria@exemplo.test', ddd1: '93', telefone1: '91430012'
      }
    };
    await comFontes({
      'brasilapi.com.br/api/cnpj': { body: oculto },
      'publica.cnpj.ws/cnpj': { body: cnpjWs },
      'receitaws.com.br': { status: 500 }
    }, async (chamadas) => {
      const res = await noConsole(`/api/platform/cnpj?cnpj=${CNPJ}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.legalName, 'MARIA DA SILVA', 'a primeira fonte não é sobrescrita');
      assert.equal(res.body.data.addressLine, 'TRAVESSA JOAO PESSOA');
      assert.equal(res.body.data.addressNumber, '1383');
      assert.equal(res.body.data.email, 'maria@exemplo.test');
      assert.equal(res.body.data.phone, '9391430012');
      assert.deepEqual(chamadas, ['brasilapi.com.br/api/cnpj', 'publica.cnpj.ws/cnpj']);
    });
  });

  it('fica com o que tem quando as outras fontes falham', async () => {
    await comFontes({
      'brasilapi.com.br/api/cnpj': { body: { razao_social: 'MARIA DA SILVA', cep: '68180630', municipio: 'ITAITUBA', uf: 'PA' } },
      'publica.cnpj.ws/cnpj': { status: 429 },
      'receitaws.com.br': { status: 500 }
    }, async () => {
      const res = await noConsole(`/api/platform/cnpj?cnpj=${CNPJ}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.city, 'ITAITUBA');
      assert.equal(res.body.data.addressLine, undefined);
    });
  });
});

describe('PUT /api/platform/tenants/:id/billing', () => {
  let id;
  before(async () => {
    id = (await getDb()('tenants').where({ slug: 'tavares-fibra' }).first()).id;
  });

  it('atualiza só o que foi mandado e mudou, e deixa a linha na trilha com os campos', async () => {
    const res = await noConsole(`/api/platform/tenants/${id}/billing`, {
      method: 'PUT',
      body: { billing: { addressLine: 'RUA DAS FLORES', addressNumber: '10', city: 'São Luís', state: 'MA' } }
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data.changed, ['addressLine', 'addressNumber']);
    assert.equal(res.body.data.billing.addressLine, 'RUA DAS FLORES');
    assert.equal(res.body.data.billing.taxId, CNPJ, 'campo ausente não é tocado');

    const trilha = await getDb()('platform_audit')
      .where({ action: 'tenant.billing_changed', tenant_id: id }).orderBy('id', 'desc').first();
    assert.ok(trilha, 'a atualização não ficou na trilha');
    assert.deepEqual(JSON.parse(trilha.detail).fields, ['billing_address_line', 'billing_address_number']);
  });

  it('exige o console', async () => {
    const res = await call(url(`/api/platform/tenants/${id}/billing`), {
      method: 'PUT', body: { billing: { city: 'Outra' } }
    });
    assert.ok([401, 403].includes(res.status), `status ${res.status}`);
    assert.equal((await getDb()('tenants').where({ id }).first()).billing_city, 'São Luís');
  });

  it('não escreve nem registra quando nada muda', async () => {
    const antes = await getDb()('platform_audit').where({ action: 'tenant.billing_changed' }).count({ n: '*' }).first();
    const res = await noConsole(`/api/platform/tenants/${id}/billing`, {
      method: 'PUT', body: { billing: { addressNumber: '10' } }
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data.changed, []);
    const depois = await getDb()('platform_audit').where({ action: 'tenant.billing_changed' }).count({ n: '*' }).first();
    assert.equal(Number(depois.n), Number(antes.n));
  });

  it('recusa o cadastro inválido, o corpo sem cadastro e o provedor que não existe', async () => {
    const invalido = await noConsole(`/api/platform/tenants/${id}/billing`, {
      method: 'PUT', body: { billing: { taxId: '11222333000182' } }
    });
    assert.equal(invalido.status, 400, JSON.stringify(invalido.body));
    const vazio = await noConsole(`/api/platform/tenants/${id}/billing`, { method: 'PUT', body: {} });
    assert.equal(vazio.status, 400, JSON.stringify(vazio.body));
    const sumido = await noConsole('/api/platform/tenants/999999/billing', {
      method: 'PUT', body: { billing: { city: 'X' } }
    });
    assert.equal(sumido.status, 404, JSON.stringify(sumido.body));
  });
});

describe('GET /api/platform/cep', () => {
  it('exige o console', async () => {
    const res = await call(url('/api/platform/cep?cep=65000000'));
    assert.ok([401, 403].includes(res.status), `status ${res.status}`);
  });

  it('recusa o que não tem oito dígitos antes de consultar', async () => {
    const res = await noConsole('/api/platform/cep?cep=6500');
    assert.equal(res.status, 400, JSON.stringify(res.body));
  });

  it('devolve o endereço do CEP', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async (alvo, ...resto) => {
      // Só as duas fontes de CEP, pelo host exato; o resto (o próprio painel) segue.
      if (!['brasilapi.com.br', 'viacep.com.br'].includes(new URL(String(alvo)).hostname)) return original(alvo, ...resto);
      return new Response(JSON.stringify({
        cep: '65000000', state: 'MA', city: 'São Luís', neighborhood: 'Centro', street: 'Rua das Flores',
        uf: 'MA', localidade: 'São Luís', bairro: 'Centro', logradouro: 'Rua das Flores'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    try {
      const res = await noConsole('/api/platform/cep?cep=65000-000');
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.city, 'São Luís');
      assert.equal(res.body.data.state, 'MA');
      assert.equal(res.body.data.addressLine, 'Rua das Flores');
      assert.equal(res.body.data.district, 'Centro');
    } finally {
      globalThis.fetch = original;
    }
  });
});
