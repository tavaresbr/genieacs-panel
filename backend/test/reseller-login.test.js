import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

/**
 * O login da revenda no portal: CPF/CNPJ do cadastro no SGP + senha gerada, sem
 * ONT. A sessão que sai daí só alcança as rotas da revenda.
 */
let panelUrl;
let portalUrl;
let token;
const api = (rota, options = {}) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token), ...options });
const portal = (rota, options = {}) => call(`${portalUrl}/api/customer${rota}`, options);
const cookieOf = (r) => r.response.headers.getSetCookie().find((e) => e.startsWith('skygp_portal_session=')).split(';')[0];
const entrar = (document, password) => portal('/reseller/login', { method: 'POST', body: { document, password } });

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  const contato = (contract, name, document) => ({ tenant_id: 1, contract, client_name: name, state: 'active', document });
  await getDb()('sgp_contacts').insert([
    contato('900', 'REVENDA COM CPF', '123.456.789-09'),
    contato('901', 'REVENDA COM CNPJ', '11222333000181'),
    contato('902', 'SEM DOCUMENTO', null),
    contato('903', 'DOCUMENTO CURTO', '12345'),
    contato('904', 'REVENDA DOIS', '98765432100')
  ]);
});

after(async () => {
  await stopTestServers();
});

describe('tornar revenda gera o login', () => {
  it('devolve documento e senha uma vez; o banco só guarda o hash', async () => {
    const r = await api('/resellers', { method: 'POST', body: { contract: '900' } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.login.document, '12345678909');
    assert.match(r.body.data.login.password, /^[A-Z0-9]{10}$/);
    assert.notEqual(r.body.data.login.password, r.body.data.login.document);
    assert.equal(r.body.data.hasLogin, true);
    // Sem endereço de portal configurado, o painel é avisado em vez de receber um link inventado.
    assert.equal(r.body.data.login.portalUrl, null);
    const row = await getDb()('reseller_accounts').where({ contract: '900' }).first();
    assert.ok(row.password_hash);
    assert.ok(!row.password_hash.includes(r.body.data.login.password));
    const lista = await api('/resellers');
    assert.equal(JSON.stringify(lista.body).includes(r.body.data.login.password), false);
    assert.equal(lista.body.data.resellers.find((x) => x.contract === '900').hasLogin, true);
  });

  it('recusa contrato sem CPF/CNPJ válido no SGP e não cria a revenda', async () => {
    for (const contract of ['902', '903']) {
      const r = await api('/resellers', { method: 'POST', body: { contract } });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.code, 'document_required');
      assert.equal(await getDb()('reseller_accounts').where({ contract }).first(), undefined);
    }
  });
});

describe('POST /api/customer/reseller/login', () => {
  let senha;
  before(async () => {
    const r = await api('/resellers', { method: 'POST', body: { contract: '901' } });
    senha = r.body.data.login.password;
  });

  it('entra com o documento (com ou sem máscara) e a senha, e vê só a própria revenda', async () => {
    for (const doc of ['11222333000181', '11.222.333/0001-81']) {
      const r = await entrar(doc, senha);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.data.kind, 'reseller');
      const cookie = cookieOf(r);
      const sessao = await portal('/session', { headers: { Cookie: cookie } });
      assert.equal(sessao.body.data.kind, 'reseller');
      const painel = await portal('/reseller', { headers: { Cookie: cookie } });
      assert.equal(painel.status, 200, JSON.stringify(painel.body));
      assert.equal(painel.body.data.isReseller, true);
    }
  });

  it('a sessão da revenda NÃO abre as rotas do assinante', async () => {
    const cookie = cookieOf(await entrar('11222333000181', senha));
    for (const [rota, method] of [['/overview', 'GET'], ['/billing', 'GET'], ['/provider', 'GET'], ['/password', 'POST'], ['/wifi', 'PUT']]) {
      const r = await portal(rota, { method, headers: { Cookie: cookie }, body: method === 'GET' ? undefined : {} });
      assert.equal(r.status, 401, `${method} ${rota}`);
    }
  });

  it('senha errada, documento desconhecido e senha vazia recebem a mesma recusa', async () => {
    const respostas = [
      await entrar('11222333000181', 'ERRADA2345'),
      await entrar('00000000000', senha),
      await entrar('11222333000181', ''),
      await entrar('', senha)
    ];
    for (const r of respostas) {
      assert.equal(r.status, 401);
      assert.equal(r.body.code, 'invalid_credentials');
    }
  });

  it('o CPF não serve de senha', async () => {
    const r = await entrar('11222333000181', '11222333000181');
    assert.equal(r.status, 401);
  });

  it('redefinir a senha derruba a sessão aberta e troca a senha', async () => {
    const cookie = cookieOf(await entrar('11222333000181', senha));
    const lista = await api('/resellers');
    const id = lista.body.data.resellers.find((x) => x.contract === '901').id;
    const nova = await api(`/resellers/${id}/password`, { method: 'POST' });
    assert.equal(nova.status, 200, JSON.stringify(nova.body));
    assert.match(nova.body.data.login.password, /^[A-Z0-9]{10}$/);
    assert.notEqual(nova.body.data.login.password, senha);
    assert.equal((await portal('/reseller', { headers: { Cookie: cookie } })).status, 401);
    assert.equal((await entrar('11222333000181', senha)).status, 401);
    assert.equal((await entrar('11222333000181', nova.body.data.login.password)).status, 200);
    senha = nova.body.data.login.password;
  });

  it('a trilha registra a redefinição sem a senha', async () => {
    const trilha = await api('/resellers');
    assert.equal(JSON.stringify(trilha.body).includes(senha), false);
    const rows = await getDb()('audit_log').where({ action: 'whatsapp.reseller_password_reset' });
    assert.ok(rows.length >= 1);
    assert.equal(JSON.stringify(rows).includes(senha), false);
  });

  it('suspensa ou encerrada não entra; reativada volta', async () => {
    const id = (await api('/resellers')).body.data.resellers.find((x) => x.contract === '901').id;
    const cookie = cookieOf(await entrar('11222333000181', senha));
    await api(`/resellers/${id}`, { method: 'PATCH', body: { status: 'suspended' } });
    assert.equal((await entrar('11222333000181', senha)).status, 401);
    assert.equal((await portal('/reseller', { headers: { Cookie: cookie } })).status, 401);
    await api(`/resellers/${id}`, { method: 'PATCH', body: { status: 'active' } });
    assert.equal((await entrar('11222333000181', senha)).status, 200);
  });

  it('o "sair" encerra o cookie que alguém tenha copiado', async () => {
    const cookie = cookieOf(await entrar('11222333000181', senha));
    const fora = await portal('/logout', { method: 'POST', headers: { Cookie: cookie } });
    assert.equal(fora.status, 200, JSON.stringify(fora.body));
    assert.equal((await portal('/reseller', { headers: { Cookie: cookie } })).status, 401);
  });

  it('10 erros travam o documento, e a senha certa não destrava durante a trava', async () => {
    const r = await api('/resellers', { method: 'POST', body: { contract: '904' } });
    const certa = r.body.data.login.password;
    for (let i = 0; i < 10; i += 1) await entrar('98765432100', 'ERRADA2345');
    const travada = await entrar('98765432100', certa);
    assert.equal(travada.status, 429, JSON.stringify(travada.body));
  });
});

describe('revenda anterior ao login', () => {
  it('sem senha não entra; gerar a senha pelo painel libera', async () => {
    await getDb()('sgp_contacts').insert({ tenant_id: 1, contract: '905', client_name: 'ANTIGA', state: 'active', document: '52998224725' });
    await getDb()('reseller_accounts').insert({
      tenant_id: 1, contract: '905', status: 'active', bonus_cents: 0, commission_bp: 0, window_months: 24,
      created_at: new Date(), updated_at: new Date()
    });
    assert.equal((await entrar('52998224725', 'QUALQUER23')).status, 401);
    const id = (await api('/resellers')).body.data.resellers.find((x) => x.contract === '905');
    assert.equal(id.hasLogin, false);
    const r = await api(`/resellers/${id.id}/password`, { method: 'POST' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await entrar('52998224725', r.body.data.login.password)).status, 200);
  });
});

describe('revenda de cliente criado só no painel (sem contrato)', () => {
  const criarCliente = async (body) => {
    const r = await call(`${panelUrl}/api/contacts`, { method: 'POST', headers: authHeaders(token), body });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.data.key;
  };

  it('vira revenda pela chave da ficha, entra com o CPF da ficha e a lista mostra o nome', async () => {
    const key = await criarCliente({ name: 'RODOLFO DO PAINEL', document: '111.444.777-35' });
    assert.match(key, /^c:\d+$/);
    const r = await api('/resellers', { method: 'POST', body: { contract: key } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.login.document, '11144477735');
    assert.equal(r.body.data.name, 'RODOLFO DO PAINEL');
    const repetida = await api('/resellers', { method: 'POST', body: { contract: key } });
    assert.equal(repetida.status, 409);
    const lista = await api('/resellers');
    assert.equal(lista.body.data.resellers.find((x) => x.contract === key).name, 'RODOLFO DO PAINEL');
    const entrou = await entrar('11144477735', r.body.data.login.password);
    assert.equal(entrou.status, 200, JSON.stringify(entrou.body));
    assert.equal(entrou.body.data.kind, 'reseller');
  });

  it('sem CPF na ficha, recusa com document_required e não cria a revenda', async () => {
    const key = await criarCliente({ name: 'SEM CPF PAINEL' });
    const r = await api('/resellers', { method: 'POST', body: { contract: key } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, 'document_required');
    assert.equal(await getDb()('reseller_accounts').where({ contract: key }).first(), undefined);
  });

  it('chave de ficha que não existe é 404', async () => {
    const r = await api('/resellers', { method: 'POST', body: { contract: 'c:999999' } });
    assert.equal(r.status, 404);
  });
});

describe('revenda sem contrato: link de indicação', () => {
  it('o painel da revenda traz o link e o formulário público aceita a indicação por ele', async () => {
    const put = await call(`${panelUrl}/api/whatsapp/referrals/base-url`, {
      method: 'PUT', headers: authHeaders(token), body: { baseUrl: 'https://portal.exemplo.test' }
    });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const k = await call(`${panelUrl}/api/contacts`, { method: 'POST', headers: authHeaders(token), body: { name: 'REVENDA LINK', document: '390.533.447-05' } });
    const key = k.body.data.key;
    const r = await api('/resellers', { method: 'POST', body: { contract: key } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const entrou = await entrar('39053344705', r.body.data.login.password);
    assert.equal(entrou.status, 200);
    const painel = await portal('/reseller', { headers: { Cookie: cookieOf(entrou) } });
    assert.equal(painel.status, 200, JSON.stringify(painel.body));
    assert.equal(painel.body.data.name, 'Revenda L.');
    const link = painel.body.data.link;
    assert.match(link, /^https:\/\/portal\.exemplo\.test\/indique\?t=/);
    const t = new URL(link).searchParams.get('t');
    const info = await portal(`/referral?t=${encodeURIComponent(t)}`);
    assert.equal(info.status, 200, JSON.stringify(info.body));
    assert.equal(info.body.data.referrerFirstName, 'Revenda');
    const envio = await portal('/referral', { method: 'POST', body: { t, name: 'Fulano Indicado', phone: '11988887777' } });
    assert.equal(envio.status, 201, JSON.stringify(envio.body));
  });
});
