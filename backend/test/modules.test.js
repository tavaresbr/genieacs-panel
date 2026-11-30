import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  authHeaders, call, startTestServers, stopTestServers
} from './helpers/harness.js';

const { dependentsOf, isEnabled, parseDisabled, findModule } = await import('../src/config/modules.js');

/**
 * Configurações > Módulos.
 *
 * 1. Sem nada guardado, TUDO está ligado: quem já usa não perde recurso.
 * 2. Desligar fecha as rotas do módulo (403 `module_disabled`) e ligar de novo
 *    as devolve — sem apagar dado.
 * 3. Desligar um módulo de que outros dependem pede confirmação (409), e com
 *    `force` os dependentes param junto.
 * 4. A regra pura (registro) não depende do banco.
 */
let panelUrl;
let token;

const modulos = () => call(`${panelUrl}/api/modules`, { headers: authHeaders(token) });
const mudar = (code, body) => call(`${panelUrl}/api/modules`, {
  method: 'PUT', headers: authHeaders(token), body: { code, ...body }
});
const mapa = () => call(`${panelUrl}/api/mapping-data/nodes`, { headers: authHeaders(token) });

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'a-dona', password: 'senha-da-dona-1', email: 'a-dona@exemplo.test' }
  });
  token = setup.body.data.token;
});

after(async () => {
  await stopTestServers();
});

describe('o registro de módulos', () => {
  it('lê a lista guardada e ignora lixo e códigos que não existem', () => {
    assert.deepEqual([...parseDisabled('["whatsapp","nao-existe"]')], ['whatsapp']);
    assert.equal(parseDisabled('lixo').size, 0);
    assert.equal(parseDisabled(null).size, 0);
  });

  it('um módulo cuja dependência está desligada não está ligado', () => {
    assert.equal(isEnabled('messenger', new Set()), true);
    assert.equal(isEnabled('messenger', new Set(['whatsapp'])), false);
    assert.deepEqual(dependentsOf('whatsapp').sort(), ['messenger', 'telegram']);
    assert.equal(findModule('whatsapp').settingsTab, 'whatsapp');
  });
});

describe('o liga/desliga do provedor', () => {
  it('começa com tudo ligado', async () => {
    const { status, body } = await modulos();
    assert.equal(status, 200);
    assert.ok(body.data.modules.length >= 5);
    assert.ok(body.data.modules.every((m) => m.enabled && m.switchedOn));
  });

  it('exige sessão e um valor booleano', async () => {
    assert.equal((await call(`${panelUrl}/api/modules`)).status, 401);
    assert.equal((await mudar('network-map', {})).status, 400);
    assert.equal((await mudar('nao-existe', { enabled: false })).status, 404);
  });

  it('desligar o mapa fecha a rota (403) e ligar de novo a devolve', async () => {
    assert.notEqual((await mapa()).status, 403);

    const off = await mudar('network-map', { enabled: false });
    assert.equal(off.status, 200);
    assert.equal(off.body.data.modules.find((m) => m.code === 'network-map').enabled, false);

    const fechada = await mapa();
    assert.equal(fechada.status, 403);
    assert.equal(fechada.body.code, 'module_disabled');
    assert.equal(fechada.body.module, 'network-map');

    // Um anônimo continua ouvindo o 401: o estado do módulo não vaza.
    assert.equal((await call(`${panelUrl}/api/mapping-data/nodes`)).status, 401);

    const on = await mudar('network-map', { enabled: true });
    assert.equal(on.status, 200);
    assert.notEqual((await mapa()).status, 403);
  });

  it('desligar o WhatsApp pede confirmação por causa dos dependentes', async () => {
    const recusa = await mudar('whatsapp', { enabled: false });
    assert.equal(recusa.status, 409);
    assert.equal(recusa.body.code, 'has_dependents');

    const ok = await mudar('whatsapp', { enabled: false, force: true });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.data.stopped.sort(), ['messenger', 'telegram']);
    const lista = ok.body.data.modules;
    assert.equal(lista.find((m) => m.code === 'messenger').enabled, false);
    // O interruptor do Messenger continua como o provedor deixou.
    assert.equal(lista.find((m) => m.code === 'messenger').switchedOn, true);

    const conversa = await call(`${panelUrl}/api/messenger/pages`, { headers: authHeaders(token) });
    assert.equal(conversa.status, 403);
    assert.equal(conversa.body.code, 'module_disabled');

    // Ligar o Messenger com o WhatsApp desligado é recusado.
    const volta = await mudar('messenger', { enabled: true });
    assert.equal(volta.status, 200); // já estava com o interruptor ligado: sem mudança
    const religa = await mudar('whatsapp', { enabled: true });
    assert.equal(religa.status, 200);
    assert.ok(religa.body.data.modules.every((m) => m.enabled));
  });
});

describe('os módulos de integração', () => {
  it('desligar o SGP fecha a API dele, mas o webhook que chega de fora continua aberto', async () => {
    const lista = (await modulos()).body.data.modules.map((m) => m.code);
    for (const code of ['sgp', 'asaas', 'teiah', 'focuschat']) assert.ok(lista.includes(code), code);

    assert.equal((await mudar('sgp', { enabled: false })).status, 200);
    const fechada = await call(`${panelUrl}/api/sgp/events`, { headers: authHeaders(token) });
    assert.equal(fechada.status, 403);
    assert.equal(fechada.body.code, 'module_disabled');

    const webhook = await call(`${panelUrl}/api/sgp/events/webhook`, { method: 'POST', body: {} });
    assert.notEqual(webhook.body?.code, 'module_disabled');
    assert.equal((await mudar('sgp', { enabled: true })).status, 200);
  });
});
