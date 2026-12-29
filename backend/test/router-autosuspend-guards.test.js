import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { default: SgpService } = await import('../src/services/sgpService.js');
const { default: SgpContact } = await import('../src/models/SgpContact.js');
const { default: AsaasInvoiceService } = await import('../src/services/asaasInvoiceService.js');
const { default: AutoSuspend } = await import('../src/services/routerAutoSuspendService.js');
const { clientFor, clearRouterCaches } = await import('../src/services/routerService.js');
const { default: Router } = await import('../src/models/Router.js');

/**
 * As travas contra cortar quem não devia: login ambíguo, contrato cancelado,
 * fatura sem confirmação, disjuntor, RB que responde errado, concorrência,
 * fuso e registro órfão. Aqui nada de `subscribers()` de mentira: o cadastro é
 * o de `sgp_contacts`, e só o SGP (rede) é substituído.
 */
const RB_USER = 'painel';
const RB_PASS = 'senha-da-rb-travas';
const KEYS = ['router_autosuspend_config', 'router_autosuspend_state', 'router_autosuspend_last_run',
  'router_autosuspend_pardons', 'router_autosuspend_manual_run'];

/** RouterOS de mentira. `mode`: ok | html | empty | huge. */
function fakeRb() {
  const rb = { secrets: [], mode: 'ok', gate: null, onGate: null, patches: [], failKick: false, dropAfterPatch: false };
  rb.server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://rb');
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
      const p = url.pathname;
      if (p === '/rest/system/resource') return json(200, { version: '7.16' });
      if (rb.mode === 'html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>portal</html>'); }
      if (p === '/rest/ppp/secret' && req.method === 'GET') {
        if (rb.gate) { const gate = rb.gate; rb.gate = null; rb.onGate?.(); await gate; }
        if (rb.mode === 'empty') return json(200, []);
        if (rb.mode === 'huge') {
          return json(200, [{ '.id': '*1', name: 'a', comment: 'x'.repeat(9 * 1024 * 1024), disabled: 'false' }]);
        }
        return json(200, rb.secrets);
      }
      if (p === '/rest/ppp/active') {
        if (rb.failKick) return json(500, { error: 500, message: 'boom' });
        return json(200, []);
      }
      const match = /^\/rest\/ppp\/secret\/(.+)$/.exec(p);
      if (match && req.method === 'PATCH') {
        const secret = rb.secrets.find((s) => s['.id'] === decodeURIComponent(match[1]));
        secret.disabled = JSON.parse(body).disabled;
        rb.patches.push({ name: secret.name, disabled: secret.disabled });
        return json(200, {});
      }
      return json(404, { error: 404, message: 'no' });
    });
  });
  return rb;
}

const secret = (id, name, disabled = 'false') => ({ '.id': id, name, disabled, service: 'pppoe' });
const dia = (atras, base = new Date()) => {
  const d = new Date(base.getTime());
  d.setUTCDate(d.getUTCDate() - atras);
  return d.toISOString().slice(0, 10);
};
const vencida = (dias, extra = {}) => [{ id: 'f1', dueDate: dia(dias), amount: 50, paid: false, ...extra }];

const originalConfig = SgpService.getConfig;
const originalInvoices = SgpService.listInvoices;
const originalCredential = AsaasInvoiceService.credentialFor;

let panelUrl;
let token;
let tenantId;
let invoicesOf = {};
let onInvoices = null;
const rbA = fakeRb();
const rbB = fakeRb();
let gateway;
let gatewayMode = 'ok';
let routerA;
let routerB;

const inTenant = (fn) => runInTenant(tenantId, fn);
const api = (path, options = {}) => call(`${panelUrl}/api/routers${path}`, { ...options, headers: authHeaders(token) });
const run = (extra) => inTenant(() => AutoSuspend.run(extra));
const preview = (extra) => inTenant(() => AutoSuspend.preview(extra));
const registro = async () => (await inTenant(() => AutoSuspend.status())).suspended;
const liga = (extra = {}) => inTenant(() => AutoSuspend.saveConfig({
  enabled: true, daysOverdue: 10, maxPerRun: 50, autoReactivate: true, exemptLogins: [], ...extra
}));
const contrato = (contract, login, state = 'active') => inTenant(() => SgpContact.upsertFromSgp({
  contract, login, state, client_name: `Cliente ${contract}`
}));
const lista = (rb) => new Promise((resolve) => rb.listen(0, '127.0.0.1', resolve));

async function cadastra(name, rb) {
  const r = await api('', { method: 'POST', body: { name, host: '127.0.0.1', port: rb.server.address().port, useTls: false, username: RB_USER, password: RB_PASS } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data.router;
}

before(async () => {
  await lista(rbA.server);
  await lista(rbB.server);
  gateway = http.createServer((req, res) => {
    if (gatewayMode === 'error') { res.writeHead(500); return res.end('{}'); }
    const id = req.url.split('/payments/')[1]?.split(/[/?]/)[0];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ id, status: gatewayMode === 'paid' ? 'RECEIVED' : 'OVERDUE', dueDate: dia(20), value: 50 }));
  });
  await lista(gateway);
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dono-travas', password: 'senha-do-dono-travas-1', email: 'dono@travas.test' }
  });
  assert.equal(setup.status, 201);
  token = setup.body.data.token;
  tenantId = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
  SgpService.getConfig = async () => ({ enabled: true, baseUrl: 'https://sgp.test', app: 'a', token: 't', invoiceLimit: 12 });
  SgpService.listInvoices = async ({ contract }) => {
    await onInvoices?.(contract);
    return { invoices: structuredClone(invoicesOf[contract] ?? []) };
  };
  AsaasInvoiceService.credentialFor = () => ({ apiKey: 'k', baseUrl: `http://127.0.0.1:${gateway.address().port}/v3` });
});

beforeEach(async () => {
  clearRouterCaches();
  invoicesOf = {};
  onInvoices = null;
  gatewayMode = 'ok';
  for (const rb of [rbA, rbB]) Object.assign(rb, { secrets: [], mode: 'ok', gate: null, patches: [], failKick: false });
  await getDb()('app_state').whereIn('key', KEYS).del();
  await getDb()('sgp_contacts').del();
  await getDb()('routers').del();
  routerA = await cadastra('RB-A', rbA);
  routerB = null;
});

after(async () => {
  SgpService.getConfig = originalConfig;
  SgpService.listInvoices = originalInvoices;
  AsaasInvoiceService.credentialFor = originalCredential;
  for (const server of [rbA.server, rbB.server, gateway]) server.close();
  await stopTestServers();
});

describe('login ambíguo e contrato cancelado', () => {
  it('lê o login do cadastro (sgp_contacts), sem ONT vinculada', async () => {
    rbA.secrets = [secret('*1', 'so.cadastro')];
    await contrato('C1', 'so.cadastro');
    invoicesOf.C1 = vencida(20);
    await liga();
    const r = await run();
    assert.equal(r.suspended, 1);
    assert.equal(rbA.secrets[0].disabled, 'true');
  });

  it('A: a dívida de um contrato cancelado não corta quem herdou o login', async () => {
    rbA.secrets = [secret('*1', 'reuso')];
    await contrato('VELHO', 'reuso', 'cancelled');
    await contrato('NOVO', 'reuso');
    invoicesOf.VELHO = vencida(200);
    await liga();
    assert.equal((await preview()).candidates.length, 0);
    const r = await run();
    assert.equal(r.suspended, 0);
    assert.equal(r.skipped.cancelled, 1);
    assert.equal(rbA.patches.length, 0);
  });

  it('dois contratos ativos no mesmo login: ambíguo, ninguém é cortado', async () => {
    rbA.secrets = [secret('*1', 'dois')];
    await contrato('C1', 'dois');
    await contrato('C2', 'dois');
    invoicesOf.C1 = vencida(20);
    await liga();
    const previa = await preview();
    assert.equal(previa.candidates.length, 0);
    assert.equal(previa.ambiguous[0].reason, 'multiple_contracts');
    const r = await run();
    assert.equal(r.suspended, 0);
    assert.equal(r.ambiguous[0].login, 'dois');
    assert.equal(rbA.patches.length, 0);
  });

  it('B: o mesmo login em duas RBs é ambíguo', async () => {
    routerB = await cadastra('RB-B', rbB);
    rbA.secrets = [secret('*1', 'joao')];
    rbB.secrets = [secret('*1', 'joao')];
    await contrato('C1', 'joao');
    invoicesOf.C1 = vencida(20);
    await liga();
    const r = await run();
    assert.equal(r.suspended, 0);
    assert.equal(r.ambiguous[0].reason, 'multiple_secrets');
    assert.equal(r.ambiguous[0].secrets.length, 2);
    assert.equal(rbA.patches.length + rbB.patches.length, 0);
  });

  it('C: `Joao` e `joao` na mesma RB são ambíguos', async () => {
    rbA.secrets = [secret('*1', 'Joao'), secret('*2', 'joao')];
    await contrato('C1', 'joao');
    invoicesOf.C1 = vencida(20);
    await liga();
    const r = await run();
    assert.equal(r.suspended, 0);
    assert.equal(rbA.patches.length, 0);
  });

  it('o que o serviço suspendeu é religado no mesmo id mesmo que o login vire ambíguo', async () => {
    rbA.secrets = [secret('*1', 'ana')];
    await contrato('C1', 'ana');
    invoicesOf.C1 = vencida(20);
    await liga();
    await run();
    rbA.secrets.push(secret('*2', 'ANA'));
    invoicesOf.C1 = [];
    const r = await run();
    assert.equal(r.reactivated, 1);
    assert.equal(rbA.secrets[0].disabled, 'false');
    assert.deepEqual(await registro(), []);
  });

  it('RB que já respondeu e está fora do ar: ninguém é suspenso', async () => {
    routerB = await cadastra('RB-B', rbB);
    rbB.mode = 'html';
    rbA.secrets = [secret('*1', 'ana')];
    await contrato('C1', 'ana');
    invoicesOf.C1 = vencida(20);
    await liga();
    const r = await run();
    assert.equal(r.suspended, 0);
    assert.equal(r.ambiguous[0].reason, 'router_unreachable');
  });
});

describe('dado fresco, disjuntor e intervalo', () => {
  beforeEach(async () => {
    rbA.secrets = [secret('*1', 'ana')];
    await contrato('C1', 'ana');
    await liga();
  });

  it('fatura do Asaas sem confirmação do gateway não suspende; confirmada, suspende', async () => {
    invoicesOf.C1 = vencida(20, { id: 'pay_1', source: 'asaas', billingType: 'CREDIT_CARD' });
    gatewayMode = 'error';
    let r = await run();
    assert.equal(r.suspended, 0);
    assert.equal(r.skipped.unconfirmed, 1);
    assert.equal(rbA.patches.length, 0);
    gatewayMode = 'ok';
    r = await run();
    assert.equal(r.suspended, 1);
  });

  it('a fatura é relida na hora do corte: SGP recusando ali, nada acontece', async () => {
    let chamadas = 0;
    invoicesOf.C1 = vencida(20);
    onInvoices = () => { chamadas += 1; if (chamadas > 1) invoicesOf.C1 = []; };
    const r = await run();
    assert.equal(r.suspended, 0);
    assert.equal(r.skipped.unconfirmed, 1);
  });

  it('o disjuntor aborta a passada quando os candidatos passam da fatia', async () => {
    rbA.secrets = [];
    for (let i = 0; i < 12; i += 1) {
      rbA.secrets.push(secret(`*${i + 1}`, `cli${i}`));
      // eslint-disable-next-line no-await-in-loop -- poucos
      await contrato(`B${i}`, `cli${i}`);
      invoicesOf[`B${i}`] = vencida(20);
    }
    assert.equal((await preview()).breaker.tripped, true);
    const r = await run();
    assert.equal(r.suspended, 0);
    assert.deepEqual(r.aborted, { reason: 'breaker', candidates: 12, matched: 12, limit: 10 });
    assert.equal(rbA.patches.length, 0);
    assert.ok(await getDb()('audit_log').where({ action: 'router.autosuspend_aborted' }).first());
    await liga({ maxSharePercent: 100 });
    assert.equal((await run()).suspended, 12);
  });

  it('o botão "rodar agora" vale uma vez a cada 10 minutos (429)', async () => {
    assert.equal((await api('/autosuspend/run', { method: 'POST', body: {} })).status, 200);
    const r = await api('/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.status, 429);
    assert.equal(r.body.code, 'run_too_soon');
    await run(); // o agendador não passa por essa trava
  });
});

describe('RB que responde errado', () => {
  async function suspende() {
    rbA.secrets = [secret('*1', 'ana')];
    await contrato('C1', 'ana');
    invoicesOf.C1 = vencida(20);
    await liga();
    await run();
    assert.equal((await registro()).length, 1);
  }

  it('HTML com 200 é erro tipado, e o registro fica', async () => {
    await suspende();
    rbA.mode = 'html';
    const row = await inTenant(() => Router.find(routerA.id));
    await assert.rejects(clientFor(row).listSecrets(), (error) => error.code === 'router_not_routeros');
    const r = await run();
    assert.equal(r.failed, 1);
    assert.equal((await registro()).length, 1);
  });

  it('lista vazia não apaga o registro', async () => {
    await suspende();
    rbA.mode = 'empty';
    await run();
    assert.equal((await registro()).length, 1);
    rbA.mode = 'ok';
    invoicesOf.C1 = [];
    assert.equal((await run()).reactivated, 1);
  });

  it('resposta acima do teto é recusada', async () => {
    rbA.mode = 'huge';
    const row = await inTenant(() => Router.find(routerA.id));
    await assert.rejects(clientFor(row).listSecrets(), (error) => error.code === 'router_unreachable');
  });

  it('o provedor não passa de 50 RBs', async () => {
    const base = await getDb()('routers').where({ id: routerA.id }).first();
    const { id: _id, ...campos } = base;
    for (let i = 1; i < 50; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- poucas
      await getDb()('routers').insert({ ...campos, name: `extra-${i}` });
    }
    const r = await api('', { method: 'POST', body: { name: 'demais', host: '127.0.0.1', port: 80, useTls: false, username: 'u', password: 'p' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'router_limit');
  });
});

describe('concorrência, desligamento, falha parcial e órfãos', () => {
  beforeEach(async () => {
    rbA.secrets = [secret('*1', 'ana'), secret('*2', 'bia')];
    await contrato('C1', 'ana');
    await contrato('C2', 'bia');
    invoicesOf.C1 = vencida(20);
    await liga();
  });

  it('o religar manual tranca a passada e não apaga o que ela registraria', async () => {
    await run();
    invoicesOf.C2 = vencida(20);
    let abre;
    const parado = new Promise((resolve) => { rbA.onGate = resolve; });
    rbA.gate = new Promise((resolve) => { abre = resolve; });
    const religando = inTenant(() => AutoSuspend.release(routerA.id, 'ana'));
    await parado;
    const passada = await run().catch((error) => error);
    abre();
    await religando;
    assert.equal(passada.code, 'already_running');
    await run();
    assert.deepEqual((await registro()).map((s) => s.login), ['bia']);
    assert.equal(rbA.secrets[1].disabled, 'true');
  });

  it('desligar no meio interrompe as suspensões; desligada, ainda religa quem pagou', async () => {
    invoicesOf.C2 = vencida(20);
    let chamadas = 0;
    onInvoices = async () => { chamadas += 1; if (chamadas === 3) await liga({ enabled: false }); };
    const r = await run();
    assert.equal(r.suspended, 0, 'desligada durante a confirmação do primeiro');
    onInvoices = null;
    await liga();
    assert.equal((await run()).suspended, 2);
    await liga({ enabled: false });
    invoicesOf.C1 = [];
    assert.equal(await inTenant(() => AutoSuspend.due(null)), true);
    const depois = await run();
    assert.equal(depois.reactivated, 1);
    assert.equal(depois.suspended, 0);
    assert.equal(rbA.secrets[0].disabled, 'false');
    assert.equal(rbA.secrets[1].disabled, 'true');
  });

  it('o operador desativa durante a conferência: o serviço não assume a suspensão', async () => {
    let chamadas = 0;
    onInvoices = () => { chamadas += 1; if (chamadas === 2) rbA.secrets[0].disabled = 'true'; };
    assert.equal((await run()).suspended, 0);
    assert.deepEqual(await registro(), []);
  });

  it('secret desativado mas sessão que não caiu: registra e audita', async () => {
    rbA.failKick = true;
    const r = await run();
    assert.equal(r.suspended, 1);
    assert.equal(r.failed, 1);
    assert.equal((await registro()).length, 1);
    assert.ok(await getDb()('audit_log').where({ action: 'router.auto_suspended' }).first());
  });

  it('excluir a RB tira os registros dela', async () => {
    await run();
    assert.equal((await api(`/${routerA.id}`, { method: 'DELETE' })).status, 200);
    assert.deepEqual(await registro(), []);
  });

  it('a exclusão do titular tira a pessoa do registro', async () => {
    await run();
    await inTenant(() => AutoSuspend.forgetPerson({ contracts: ['C1'], logins: ['ana'] }));
    assert.deepEqual(await registro(), []);
  });

  it('avisa quando a senha da RB trafega sem proteção', async () => {
    assert.equal(routerA.insecure, true);
  });
});

describe('fuso', () => {
  it('às 22 h de Brasília do dia do vencimento ainda não há um dia de atraso', async () => {
    rbA.secrets = [secret('*1', 'ana')];
    await contrato('C1', 'ana');
    invoicesOf.C1 = [{ id: 'f', dueDate: '2030-03-10', amount: 1, paid: false }];
    await liga({ daysOverdue: 1 });
    assert.equal((await preview({ now: new Date('2030-03-11T01:00:00Z') })).candidates.length, 0);
    assert.equal((await preview({ now: new Date('2030-03-11T04:00:00Z') })).candidates.length, 1);
  });
});
