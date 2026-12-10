import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: SgpService } = await import('../src/services/sgpService.js');
const { default: SgpContact } = await import('../src/models/SgpContact.js');

/**
 * "Cadastrar no SGP" na ficha de quem foi criado só no painel: o cliente vai
 * ao SGP pelo pré-cadastro e a MESMA ficha passa a ter o id e o contrato do
 * SGP, sem segunda ficha ao lado.
 */

const APP = 'painel';
const TOKEN = 'token-do-crm';
const CPF_NOVO = '11144477735';
const CPF_NO_SGP = '52998224725';

let panelUrl;
let token;
let sgpServer;
let proximoId = 700;
let modo = 'ok';
const enviados = [];

const auth = () => ({ headers: authHeaders(token) });

function startSgpStub() {
  sgpServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(raw || '{}'); } catch { payload = {}; }
      const send = (data, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const doc = String(payload.cpfcnpj ?? '').replace(/\D/g, '');
      if (req.url === '/api/precadastro/plano/list') return send([{ id: 7, descricao: 'Fibra 300' }]);
      if (/^\/api\/precadastro\/\w+\/list$/.test(req.url)) return send({ detail: 'Not found' }, 404);
      if (req.url.startsWith('/api/precadastro/')) {
        enviados.push({ path: req.url, body: payload });
        if (modo === 'sem-id') return send({ message: 'Pré-cadastro recebido' });
        proximoId += 1;
        return send({ cliente_id: proximoId, precadastro_id: 900 + proximoId, message: 'ok' });
      }
      if (req.url.startsWith('/api/ura/consultacliente')) {
        if (doc === CPF_NO_SGP) {
          return send({ status: 1, contratos: [{ contrato: 'K-EXISTE', contratoStatus: 'Ativo', razaoSocial: 'Já Existe', cpfCnpj: CPF_NO_SGP }] });
        }
        return send({ status: 0, msg: 'Cliente não encontrado' });
      }
      if (req.url.startsWith('/api/ura/clientes/')) return send({ status: 1, clientes: [] });
      return send({ status: 0, msg: 'Endpoint inexistente' });
    });
  });
  return new Promise((resolve) => {
    sgpServer.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${sgpServer.address().port}`));
  });
}

const ENDERECO = {
  street: 'Rua Joaquim Nabuco', number: '850', district: 'Meireles', city: 'Fortaleza', state: 'CE', zip: '60125-120'
};
const CONTRATO = (extra = {}) => ({ planId: 7, dueDayId: 10, login: 'maria.silva', password: 'senha-123', ...extra });

const criarNoPainel = async (body) => {
  const res = await call(`${panelUrl}/api/contacts`, { method: 'POST', ...auth(), body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
};
const promover = (key, body) => call(`${panelUrl}/api/contacts/${encodeURIComponent(key)}/sgp`, { method: 'POST', ...auth(), body });

before(async () => {
  ({ panelUrl } = await startTestServers());
  const sgpUrl = await startSgpStub();
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await asTenant(() => SgpService.saveConfig({ enabled: true, baseUrl: sgpUrl, app: APP, token: TOKEN, linkMode: 'manual' }));
  const cfg = await call(`${panelUrl}/api/sgp/config`, {
    method: 'PUT', ...auth(),
    body: { preRegPlans: [{ id: 7, name: 'Fibra 300' }], preRegDueDays: [{ id: 10, label: 'Dia 10' }], preRegPopId: '3', preRegPortadorId: 4 }
  });
  assert.equal(cfg.status, 200, JSON.stringify(cfg.body));
});

after(async () => {
  await stopTestServers();
  await new Promise((done) => sgpServer.close(done));
});

beforeEach(() => {
  modo = 'ok';
  enviados.length = 0;
});

describe('cadastrar no SGP um cliente criado só no painel', () => {
  it('re-chaveia a mesma ficha com o id do SGP e mantém a chave c:<id>', async () => {
    const ficha = await criarNoPainel({
      name: 'Maria Silva', document: CPF_NOVO, whatsappPhone: '(85) 99812-3456', address: ENDERECO, notes: 'veio pelo balcão'
    });
    assert.equal(ficha.source, 'panel');
    const antes = await asTenant(() => getDb()('sgp_contacts').count({ n: '*' }).first());

    const res = await promover(ficha.key, CONTRATO());
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.filed, 'sgp');
    assert.equal(res.body.data.key, ficha.key);
    assert.equal(res.body.data.source, 'sgp');
    assert.equal(res.body.data.clientId, String(proximoId));
    assert.equal(res.body.data.notes, 'veio pelo balcão');
    assert.equal(res.body.data.fields.name.value, 'Maria Silva');

    const [{ path, body }] = enviados;
    assert.equal(path, '/api/precadastro/F');
    assert.equal(body.cpfcnpj.replace(/\D/g, ''), CPF_NOVO);
    assert.equal(body.plano_id, 7);

    const depois = await asTenant(() => getDb()('sgp_contacts').count({ n: '*' }).first());
    assert.equal(Number(depois.n), Number(antes.n), 'sem segunda ficha');
    const trilha = await asTenant(() => getDb()('audit_log').where({ action: 'contact.sgp_created' }).first());
    assert.ok(trilha);
    assert.equal(JSON.parse(trilha.detail).filed, 'sgp');
  });

  it('o SGP sem id deixa a ficha como está e avisa', async () => {
    const ficha = await criarNoPainel({ name: 'João Sem Id', document: '39053344705', address: ENDERECO });
    modo = 'sem-id';
    const res = await promover(ficha.key, CONTRATO());
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.filed, 'panel');
    assert.equal(res.body.data.source, 'panel');
    assert.equal(res.body.data.key, ficha.key);
  });

  it('pede os dados que faltam na ficha, em lista', async () => {
    const ficha = await criarNoPainel({ name: 'Sem Endereço', document: '12345678909' });
    const res = await promover(ficha.key, CONTRATO());
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'missing_fields');
    assert.ok(res.body.missing.includes('address.street'));
    assert.deepEqual(enviados, []);
  });

  it('recusa o documento que o SGP já tem', async () => {
    const ficha = await criarNoPainel({ name: 'Já Existe', document: CPF_NO_SGP, address: ENDERECO });
    const res = await promover(ficha.key, CONTRATO());
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'already_in_sgp');
    assert.deepEqual(enviados, []);
  });

  it('recusa ficha que não é de cliente do painel', async () => {
    await asTenant(() => SgpContact.upsertFromSgp({
      contract: 'K-SGP-1', sgp_client_id: '555', client_name: 'Do SGP', document: '98765432100', state: 'active'
    }));
    const row = await asTenant(() => SgpContact.getByContract('K-SGP-1'));
    const res = await promover(`c:${row.id}`, CONTRATO());
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'not_panel_client');
  });

  it('exige o login', async () => {
    const ficha = await criarNoPainel({ name: 'Sem Login', document: '16899535009', address: ENDERECO });
    const res = await promover(ficha.key, CONTRATO({ login: '' }));
    assert.equal(res.status, 400);
    assert.deepEqual(enviados, []);
  });

  it('ficha que não existe dá 404', async () => {
    const res = await promover('c:999999', CONTRATO());
    assert.equal(res.status, 404);
  });

  it('exige sessão', async () => {
    const res = await call(`${panelUrl}/api/contacts/c:1/sgp`, { method: 'POST', body: CONTRATO() });
    assert.equal(res.status, 401);
  });
});
