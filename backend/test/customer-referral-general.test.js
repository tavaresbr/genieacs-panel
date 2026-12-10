import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

/**
 * O formulário geral do portal (`/indique` sem token): quem indica não é
 * cliente. A indicação nasce sem contrato, com o nome e o telefone de quem
 * indicou, e aparece em Indicações como "sem contrato".
 */
let panelUrl;
let portalUrl;
let token;
const api = (rota) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token) });
const info = (query = '') => call(`${portalUrl}/api/customer/referral${query}`);
const enviar = (payload) => call(`${portalUrl}/api/customer/referral`, { method: 'POST', body: payload });

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
});

after(async () => {
  await stopTestServers();
});

const valido = () => ({
  referrerName: 'Carlos Lima', referrerPhone: '(93) 98888-1111',
  name: 'Ana Prado', phone: '(93) 99777-2222', neighborhood: 'Centro'
});

describe('o formulário geral', () => {
  it('abre sem token e diz que é o geral', async () => {
    const res = await info();
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.general, true);
    assert.equal(res.body.data.referrerFirstName, null);
  });

  it('cadastra a indicação sem contrato e o mesmo indicado de novo não duplica', async () => {
    const primeira = await enviar(valido());
    assert.equal(primeira.status, 201, JSON.stringify(primeira.body));
    const outra = await enviar({ ...valido(), referrerName: 'Outra Pessoa', referrerPhone: '93985550000' });
    assert.equal(outra.status, 200);
    assert.equal(outra.body.data.created, false);

    const lista = await api('/referrals');
    const linha = lista.body.data.referrals.find((r) => r.name === 'Ana Prado');
    assert.ok(linha, 'a indicação aparece na lista do operador');
    assert.equal(linha.externalReferrer, true);
    assert.equal(linha.referrerName, 'Carlos Lima');
    assert.match(linha.referrerPhone, /^55\d{10,11}$/);
    assert.equal(linha.status, 'new');
  });

  it('recusa dados faltando e quem indica a si mesmo', async () => {
    for (const patch of [
      { referrerName: '' }, { referrerPhone: '123' }, { name: 'A' }, { phone: 'abc' },
      { phone: '(93) 98888-1111' }
    ]) {
      const res = await enviar({ ...valido(), name: 'Bruno Dias', phone: '(93) 99666-3333', ...patch });
      assert.equal(res.status, 400, JSON.stringify(patch));
    }
  });

  it('um token que não é texto ou é inválido NUNCA cai no formulário geral', async () => {
    assert.equal((await info('?t=lixo')).status, 404);
    assert.equal((await info('?t=a&t=b')).status, 404);
    const post = await enviar({ ...valido(), name: 'Caio Melo', phone: '(93) 99555-4444', t: { a: 1 } });
    assert.equal(post.status, 404);
    const post2 = await enviar({ ...valido(), name: 'Caio Melo', phone: '(93) 99555-4444', t: 'lixo' });
    assert.equal(post2.status, 404);
  });

  it('os campos de texto que chegam como objeto são recusados, sem estourar', async () => {
    const res = await enviar({ ...valido(), name: 'Dara Nunes', phone: '(93) 99444-5555', referrerName: { x: 1 } });
    assert.equal(res.status, 400);
  });

  it('o link geral padrão é o formulário do portal, e o salvo vence', async () => {
    const db = getDb();
    assert.ok(db);
    const put = await call(`${panelUrl}/api/whatsapp/referrals/base-url`, {
      method: 'PUT', headers: authHeaders(token), body: { baseUrl: 'https://portal.exemplo.test' }
    });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    let lista = await api('/referrals');
    assert.equal(lista.body.data.generalLinkDefault, 'https://portal.exemplo.test/indique');
    assert.equal(lista.body.data.generalLink, null);

    await call(`${panelUrl}/api/whatsapp/referrals/general-link`, {
      method: 'PUT', headers: authHeaders(token), body: { generalLink: 'https://outro.exemplo.test/indicar' }
    });
    lista = await api('/referrals');
    assert.equal(lista.body.data.generalLink, 'https://outro.exemplo.test/indicar');
  });
});

describe('o link geral salvo', () => {
  it('recusa um endereço longo demais para uma mensagem', async () => {
    const { default: Service } = await import('../src/services/customerReferralService.js');
    const longo = `https://exemplo.test/form/?token=${'a'.repeat(200)}`;
    await assert.rejects(
      asTenant(() => Service.setGeneralLink(longo)),
      (error) => error.code === 'general_link_too_long'
    );
  });
});
