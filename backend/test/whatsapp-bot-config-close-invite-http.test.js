import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, startTestServers, stopTestServers } from './helpers/harness.js';

/**
 * "Deixar marcado o convite Indique e Ganhe" pela ROTA: o controller repassa os
 * campos um a um, e `closeInvite` ficou de fora — a tela salvava, confirmava e
 * a opção voltava desmarcada. Os testes do serviço não passam por aqui.
 */
let panelUrl;
let token;
before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'dona-senha-123', email: 'dona@exemplo.test' }
  });
  token = setup.body.data.token;
});
after(stopTestServers);

const put = (body) => call(`${panelUrl}/api/whatsapp/bot-config`, { method: 'PUT', headers: authHeaders(token), body });
const get = () => call(`${panelUrl}/api/whatsapp/bot-config`, { headers: authHeaders(token) });

describe('bot-config: convite Indique e Ganhe marcado por padrão', () => {
  it('salva pela rota e a leitura seguinte devolve o valor', async () => {
    assert.equal((await get()).body.data.closeInvite.defaultOn, false);
    const salvo = await put({ closeInvite: { defaultOn: true } });
    assert.equal(salvo.status, 200, JSON.stringify(salvo.body));
    assert.equal(salvo.body.data.closeInvite.defaultOn, true);
    assert.equal((await get()).body.data.closeInvite.defaultOn, true);
  });

  it('desmarcar também persiste, e salvar sem o campo mantém o valor', async () => {
    await put({ closeInvite: { defaultOn: true } });
    await put({ enabled: true });
    assert.equal((await get()).body.data.closeInvite.defaultOn, true);
    assert.equal((await put({ closeInvite: { defaultOn: false } })).body.data.closeInvite.defaultOn, false);
    assert.equal((await get()).body.data.closeInvite.defaultOn, false);
  });
});
