import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// O teto por endereço é multiplicado só aqui; só vale com APP_ENV=test.
process.env.APP_ENV = 'test';
process.env.RATE_LIMIT_SCALE = '10';

const { call, startTestServers, stopTestServers } = await import('./helpers/harness.js');

/**
 * `GET /api/customer/referral/cep/:cep`: o endereço de um CEP para o formulário
 * de cadastro vir preenchido. A consulta é a `lookupCep` do painel (BrasilAPI,
 * depois ViaCEP); aqui só o `fetch` de fora é falso.
 */
let portalUrl;
const realFetch = globalThis.fetch;
let fontes = 'ok';
const consultas = [];

function fakeFetch() {
  globalThis.fetch = (input, init) => {
    const url = String(input);
    const json = (status, body) => Promise.resolve(new Response(JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json' }
    }));
    if (url.startsWith(portalUrl)) return realFetch(input, init);
    consultas.push(url);
    if (fontes === 'fora') return json(503, {});
    if (url.startsWith('https://brasilapi.com.br/api/cep/v2/68040000')) {
      return json(200, {
        cep: '68040000', state: 'pa', city: 'Santarém', neighborhood: 'Centro', street: 'Rua das Palmeiras',
        location: { coordinates: { latitude: '-2.44', longitude: '-54.7' } }
      });
    }
    if (url.startsWith('https://brasilapi.com.br/api/cep/v2/01310100') && fontes === 'viacep') return json(503, {});
    if (url.startsWith('https://viacep.com.br/ws/01310100/json')) {
      return json(200, { cep: '01310-100', logradouro: 'Avenida Paulista', bairro: 'Bela Vista', localidade: 'São Paulo', uf: 'SP' });
    }
    if (url.startsWith('https://brasilapi.com.br/api/cep/v2/99999999')) return json(404, { message: 'CEP não encontrado' });
    return json(503, {});
  };
}

before(async () => {
  ({ portalUrl } = await startTestServers());
  fakeFetch();
});
after(async () => {
  globalThis.fetch = realFetch;
  await stopTestServers();
});

const cep = (valor) => call(`${portalUrl}/api/customer/referral/cep/${valor}`);

describe('consulta de CEP do formulário de indicação', () => {
  it('devolve o endereço, só com os cinco campos (sem coordenadas), e a UF em maiúsculas', async () => {
    const r = await cep('68040000');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.success, true);
    assert.deepEqual(r.body.data, {
      postalCode: '68040000', addressLine: 'Rua das Palmeiras', district: 'Centro', city: 'Santarém', state: 'PA'
    });
    assert.equal(JSON.stringify(r.body).includes('-2.44'), false, 'nada de coordenadas');
  });

  it('aceita o CEP com máscara', async () => {
    const r = await cep('68040-000');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.postalCode, '68040000');
    const encoded = await cep(encodeURIComponent('68.040-000'));
    assert.equal(encoded.status, 200);
  });

  it('cai para a segunda fonte quando a primeira falha', async () => {
    fontes = 'viacep';
    try {
      const r = await cep('01310100');
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.data, {
        postalCode: '01310100', addressLine: 'Avenida Paulista', district: 'Bela Vista', city: 'São Paulo', state: 'SP'
      });
    } finally {
      fontes = 'ok';
    }
  });

  it('CEP com número de dígitos errado ou letras é 400 invalid_cep, sem consultar ninguém', async () => {
    const antes = consultas.length;
    for (const valor of ['1234567', '123456789', 'abcdefgh', '6804-000', '%20', '0000000000000000']) {
      const r = await cep(valor);
      assert.equal(r.status, 400, valor);
      assert.equal(r.body.code, 'invalid_cep');
    }
    assert.equal(consultas.length, antes, 'a consulta de fora nem é feita');
  });

  it('CEP que não existe é 404 cep_not_found', async () => {
    const r = await cep('99999999');
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'cep_not_found');
  });

  it('as fontes fora do ar são 502 cep_unavailable', async () => {
    fontes = 'fora';
    try {
      const r = await cep('68040000');
      assert.equal(r.status, 502);
      assert.equal(r.body.code, 'cep_unavailable');
      assert.equal(r.body.success, false);
    } finally {
      fontes = 'ok';
    }
  });

  it('por endereço: passando do teto, 429', async () => {
    let limitado = null;
    for (let i = 0; i < 400 && !limitado; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const r = await cep('68040000');
      if (r.status === 429) limitado = r;
      else assert.equal(r.status, 200);
    }
    assert.ok(limitado, 'o limitador respondeu 429');
    assert.equal(limitado.body.code, 'rate_limited');
  });
});
