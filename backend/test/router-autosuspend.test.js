import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import bcrypt from 'bcryptjs';

const {
  asTenant, authHeaders, call, getDb, insertReturningId, runInTenant, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { default: User } = await import('../src/models/User.js');
const { default: TenantUser } = await import('../src/models/TenantUser.js');
const { default: SgpService } = await import('../src/services/sgpService.js');
const { default: WaBillingService } = await import('../src/services/waBillingService.js');
const { default: AutoSuspend, parseConfig } = await import('../src/services/routerAutoSuspendService.js');
const { clearRouterCaches } = await import('../src/services/routerService.js');

/**
 * A suspensão automática por inadimplência.
 *
 * Uma RB de mentira (RouterOS 7) e um SGP de mentira (as faturas por contrato)
 * provam as travas, uma a uma: desligada por padrão, sem dado do SGP nada
 * acontece, só suspende o que existe e está habilitado, só religa o que ele
 * mesmo suspendeu, teto por passada, uma passada por vez, isentos, falha de um
 * cliente não derruba os outros, trilha de sistema sem senha.
 */
const RB_USER = 'painel-tr69';
const RB_PASS = 'senha-da-rb-auto';
const CONFIG_KEY = 'router_autosuspend_config';
const STATE_KEY = 'router_autosuspend_state';

let rb;
let rbPort;
let pedidos = [];
let secrets;
let active;
let panelUrl;
let donoToken;
let techToken;
let viewerToken;
let tenantId;
let routerId;
let falhaNoPatch = new Set();

let sgpReady = true;
let subscribers = [];
let invoicesOf = {};
let gate = null;

const originalGetConfig = SgpService.getConfig;
const originalSubscribers = WaBillingService.subscribers;
const originalPaced = WaBillingService.pacedInvoices;

const dia = (atras) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - atras);
  return d.toISOString().slice(0, 10);
};
const atrasada = (dias, amount = 99.9) => [{ dueDate: dia(dias), amount, paid: false }];

function resetRb() {
  pedidos = [];
  falhaNoPatch = new Set();
  secrets = [
    { '.id': '*1', name: 'a.1', password: 'segredo-a1', service: 'pppoe', profile: 'p', disabled: 'false' },
    { '.id': '*2', name: 'b.2', password: 'segredo-b2', service: 'pppoe', profile: 'p', disabled: 'false' },
    { '.id': '*3', name: 'c.3', password: 'segredo-c3', service: 'pppoe', profile: 'p', disabled: 'true' },
    { '.id': '*4', name: 'D.4', password: 'segredo-d4', service: 'pppoe', profile: 'p', disabled: 'false' },
    { '.id': '*5', name: 'e.5', password: 'segredo-e5', service: 'pppoe', profile: 'p', disabled: 'false' },
    { '.id': '*6', name: 'f.6', password: 'segredo-f6', service: 'pppoe', profile: 'p', disabled: 'false' }
  ];
  active = [
    { '.id': '*A1', name: 'a.1', service: 'pppoe', 'caller-id': 'AA', address: '10.0.0.1', uptime: '1h' }
  ];
}

function resetSgp() {
  sgpReady = true;
  gate = null;
  subscribers = [
    { contract: 'C-A1', login: 'a.1', clientName: 'Ana' },
    { contract: 'C-B2', login: 'b.2', clientName: 'Bia' },
    { contract: 'C-C3', login: 'c.3', clientName: 'Caio' },
    { contract: 'C-D4', login: 'd.4', clientName: 'Davi' },
    { contract: 'C-E5', login: 'e.5', clientName: 'Eva' },
    { contract: 'C-SEMLOGIN', login: null, clientName: 'Sem Login' },
    { contract: 'asaas:xyz', clientName: 'So Asaas' },
    { contract: 'C-OUTRO', login: 'nao-esta-na-rb', clientName: 'Fora' }
  ];
  invoicesOf = {
    'C-A1': atrasada(15),
    'C-B2': atrasada(5),
    'C-C3': atrasada(20),
    'C-D4': atrasada(30),
    'C-E5': null // o SGP recusou
  };
}

function subirRb() {
  return new Promise((resolve) => {
    rb = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://rb');
      let corpo = '';
      req.on('data', (c) => { corpo += c; });
      req.on('end', () => {
        const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
        const esperado = `Basic ${Buffer.from(`${RB_USER}:${RB_PASS}`).toString('base64')}`;
        pedidos.push({ method: req.method, path: url.pathname, body: corpo ? JSON.parse(corpo) : null });
        if (req.headers.authorization !== esperado) return json(401, { error: 401, message: 'Unauthorized' });
        const proplist = url.searchParams.get('.proplist');
        const so = (row) => (proplist ? Object.fromEntries(proplist.split(',').filter((k) => k in row).map((k) => [k, row[k]])) : row);
        const p = url.pathname;
        if (p === '/rest/system/resource') return json(200, { version: '7.16 (stable)' });
        if (p === '/rest/ppp/profile') return json(200, [{ '.id': '*0', name: 'default' }]);
        if (p === '/rest/ppp/secret' && req.method === 'GET') return json(200, secrets.map(so));
        if (p === '/rest/ppp/active' && req.method === 'GET') return json(200, active.map(so));
        const m = p.match(/^\/rest\/ppp\/(secret|active)\/(\*[0-9A-Fa-f]+)$/);
        if (m) {
          const lista = m[1] === 'secret' ? secrets : active;
          const i = lista.findIndex((r) => r['.id'] === m[2]);
          if (i < 0) return json(404, { error: 404, message: 'Not Found', detail: 'no such item' });
          if (req.method === 'PATCH') {
            if (falhaNoPatch.has(m[2])) return json(500, { error: 500, message: 'boom' });
            Object.assign(lista[i], JSON.parse(corpo));
            return json(200, lista[i]);
          }
          if (req.method === 'DELETE') { lista.splice(i, 1); res.writeHead(204); return res.end(); }
        }
        return json(404, { error: 404, message: 'Not Found' });
      });
    });
    rb.listen(0, '127.0.0.1', () => { rbPort = rb.address().port; resolve(); });
  });
}

const api = async (token, path, options = {}) => {
  // O intervalo entre passadas manuais tem teste próprio; aqui cada passada começa do zero.
  if (path === '/autosuspend/run' && !options.mantemIntervalo) await getDb()('app_state').where({ key: 'router_autosuspend_manual_run' }).del();
  return call(`${panelUrl}/api/routers${path}`, { ...options, headers: authHeaders(token) });
};
const inTenant = (fn) => runInTenant(tenantId, fn);
const escritas = () => pedidos.filter((p) => ['PATCH', 'DELETE', 'PUT', 'POST'].includes(p.method));
const secret = (name) => secrets.find((s) => s.name === name);
const registro = async () => (await inTenant(() => AutoSuspend.status())).suspended;
const liga = (extra = {}) => inTenant(() => AutoSuspend.saveConfig({
  enabled: true, daysOverdue: 10, maxPerRun: 20, autoReactivate: true, exemptLogins: ['d.4'], ...extra
}));

async function zera() {
  resetRb();
  resetSgp();
  clearRouterCaches();
  await getDb()('app_state').whereIn('key', [CONFIG_KEY, STATE_KEY, 'router_autosuspend_last_run', 'router_autosuspend_pardons', 'router_autosuspend_manual_run']).del();
  await getDb()('audit_log').whereIn('action', [
    'router.auto_suspended', 'router.auto_reactivated', 'router.auto_released', 'router.autosuspend_changed'
  ]).del();
}

before(async () => {
  resetRb();
  resetSgp();
  await subirRb();
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dono-auto', password: 'senha-do-dono-auto-1', email: 'dono@auto.test' }
  });
  assert.equal(setup.status, 201);
  donoToken = setup.body.data.token;
  tenantId = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
  const criar = async (nome, papel) => {
    const senha = `senha-do-${nome}-1`;
    const userId = await runInTenant(tenantId, () => User.create({ username: `op-${nome}`, password: bcrypt.hashSync(senha, 10), role: papel }));
    await runInTenant(tenantId, () => TenantUser.create({ tenantId, userId, role: papel }));
    const login = await call(`${panelUrl}/api/auth/login`, { method: 'POST', body: { username: `op-${nome}`, password: senha } });
    return login.body.data.token;
  };
  techToken = await criar('tech-auto', 'tech');
  viewerToken = await criar('viewer-auto', 'viewer');
  const r = await api(donoToken, '', {
    method: 'POST', body: { name: 'RB-Auto', host: '127.0.0.1', port: rbPort, useTls: false, username: RB_USER, password: RB_PASS }
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  routerId = r.body.data.router.id;

  SgpService.getConfig = async () => (sgpReady ? { enabled: true, baseUrl: 'https://sgp.test', app: 'a', token: 't' } : { enabled: false });
  WaBillingService.subscribers = async () => subscribers;
  WaBillingService.pacedInvoices = async (contract) => {
    if (gate) await gate;
    return invoicesOf[contract] === undefined ? [] : invoicesOf[contract];
  };
});

after(async () => {
  SgpService.getConfig = originalGetConfig;
  WaBillingService.subscribers = originalSubscribers;
  WaBillingService.pacedInvoices = originalPaced;
  await new Promise((resolve) => rb.close(resolve));
  await stopTestServers();
});

describe('config', () => {
  it('nasce desligada, com os padrões, e uma passada com ela desligada recusa sem tocar na RB', async () => {
    await zera();
    const r = await api(donoToken, '/autosuspend');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual({ ...r.body.data.config }, { enabled: false, daysOverdue: 10, maxPerRun: 20, maxSharePercent: 20, autoReactivate: true, exemptLogins: [] });
    assert.equal(r.body.data.lastRun, null);
    assert.deepEqual(r.body.data.suspended, []);
    assert.equal(r.body.data.sgpReady, true);
    pedidos = [];
    const run = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(run.status, 409);
    assert.equal(run.body.code, 'not_enabled');
    assert.equal(escritas().length, 0);
    assert.equal(await inTenant(() => AutoSuspend.due(null)), false, 'desligada, o agendador nem começa');
  });

  it('valida os tipos com rigor (400 routers.invalidInput)', async () => {
    const ruins = [
      { enabled: 'true' }, { enabled: 1 }, { daysOverdue: 0 }, { daysOverdue: 91 }, { daysOverdue: '10' }, { daysOverdue: 1.5 },
      { maxPerRun: 0 }, { maxPerRun: 201 }, { autoReactivate: 'sim' }, { exemptLogins: 'a.1' }, { exemptLogins: [1] },
      { exemptLogins: ['com espaço'] }, { exemptLogins: ['a/b'] }
    ];
    for (const ruim of ruins) {
      const r = await api(donoToken, '/autosuspend', { method: 'PUT', body: { enabled: false, daysOverdue: 10, maxPerRun: 20, autoReactivate: true, exemptLogins: [], ...ruim } });
      assert.equal(r.status, 400, JSON.stringify(ruim));
      assert.equal(r.body.code, 'router_invalid_input');
    }
    assert.throws(() => parseConfig(null), /routers\.invalidInput/);
    assert.throws(() => parseConfig([]), /routers\.invalidInput/);
    assert.equal((await api(donoToken, '/autosuspend')).body.data.config.enabled, false, 'nada foi gravado');
  });

  it('ligar é salvar a config e fica na trilha; isentos sem repetição de caixa', async () => {
    const r = await api(donoToken, '/autosuspend', {
      method: 'PUT', body: { enabled: true, daysOverdue: 7, maxPerRun: 5, autoReactivate: false, exemptLogins: ['VIP.1', 'vip.1', 'x.2'] }
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.config.exemptLogins, ['VIP.1', 'x.2']);
    const lida = await api(donoToken, '/autosuspend');
    assert.equal(lida.body.data.config.enabled, true);
    assert.equal(lida.body.data.config.daysOverdue, 7);
    const trilha = await getDb()('audit_log').where({ action: 'router.autosuspend_changed' }).orderBy('id', 'desc').first();
    assert.ok(trilha, 'ligar vai para a trilha');
    assert.equal(JSON.parse(trilha.detail).enabled, true);
  });
});

describe('prévia', () => {
  it('lista os candidatos e não muda a RB, o estado nem a trilha', async () => {
    await zera();
    await liga();
    pedidos = [];
    const r = await api(donoToken, '/autosuspend/preview', { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { candidates, skipped, checked, truncated } = r.body.data;
    assert.deepEqual(candidates.map((c) => c.login), ['a.1']);
    assert.equal(candidates[0].routerId, routerId);
    assert.equal(candidates[0].routerName, 'RB-Auto');
    assert.equal(candidates[0].contract, 'C-A1');
    assert.equal(candidates[0].clientName, 'Ana');
    assert.equal(candidates[0].daysOverdue, 15);
    assert.equal(candidates[0].amount, 99.9);
    assert.equal(truncated, false);
    assert.equal(checked, 5);
    assert.deepEqual({ ...skipped }, { noLogin: 2, notOnRouter: 1, cancelled: 0, alreadySuspended: 1, exempt: 1, sgpRefused: 1, pardoned: 0 });
    assert.equal(escritas().length, 0, 'a prévia não escreve na RB');
    assert.equal(secret('a.1').disabled, 'false');
    assert.equal(await getDb()('app_state').where({ key: STATE_KEY }).first(), undefined, 'nem o registro');
    assert.equal(await getDb()('audit_log').where({ action: 'router.auto_suspended' }).first(), undefined);
  });

  it('o SGP não pronto recusa a prévia com 409 sgp_not_ready', async () => {
    sgpReady = false;
    const r = await api(donoToken, '/autosuspend/preview', { method: 'POST', body: {} });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'sgp_not_ready');
    sgpReady = true;
  });
});

describe('a passada', () => {
  it('suspende só quem passou do prazo, existe e está habilitado; derruba a sessão; audita como sistema', async () => {
    await zera();
    await liga();
    pedidos = [];
    const r = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { skipped, ambiguous, ...totais } = r.body.data;
    assert.deepEqual(totais, { suspended: 1, reactivated: 0, checked: 5, failed: 0, truncated: false });
    assert.equal(skipped.unconfirmed, 0);
    assert.deepEqual(ambiguous, []);
    assert.equal(secret('a.1').disabled, 'true');
    assert.equal(active.some((a) => a.name === 'a.1'), false, 'a sessão caiu');
    assert.equal(secret('b.2').disabled, 'false', 'menos de 10 dias');
    assert.equal(secret('D.4').disabled, 'false', 'isento (sem diferenciar caixa)');
    assert.equal(secret('e.5').disabled, 'false', 'o SGP recusou: sem dado, sem ação');
    assert.equal(secret('f.6').disabled, 'false', 'sem contrato no SGP');
    assert.equal(secret('c.3').disabled, 'true');
    assert.equal(escritas().some((p) => p.path === '/rest/ppp/secret' && p.method === 'PUT'), false, 'nunca cria nada na RB');
    assert.equal(escritas().some((p) => p.path.endsWith('/*3')), false, 'o desativado pelo operador nem é tocado');

    const status = (await api(donoToken, '/autosuspend')).body.data;
    assert.equal(status.suspended.length, 1);
    assert.deepEqual({ ...status.suspended[0], since: 'x' }, {
      routerId, routerName: 'RB-Auto', login: 'a.1', contract: 'C-A1', clientName: 'Ana', daysOverdue: 15, since: 'x'
    });
    assert.equal(status.lastRun.suspended, 1);
    assert.equal(status.lastRun.manual, true);
    assert.ok(status.lastRun.at);

    const trilha = await getDb()('audit_log').where({ action: 'router.auto_suspended' });
    assert.equal(trilha.length, 1);
    assert.equal(trilha[0].actor_kind, 'system');
    assert.deepEqual(JSON.parse(trilha[0].detail), { routerId, login: 'a.1', contract: 'C-A1', daysOverdue: 15 });
    const tudo = JSON.stringify(await getDb()('audit_log').select('detail')) + JSON.stringify(status);
    assert.equal(tudo.includes('segredo-'), false, 'nunca grava senha');
    assert.equal(tudo.includes(RB_PASS), false);
  });

  it('o secret desativado por um operador não entra no registro nem é religado depois', async () => {
    invoicesOf['C-C3'] = []; // o c.3 pagou
    const r = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.equal(secret('c.3').disabled, 'true', 'quem o operador suspendeu, o robô não religa');
    assert.equal((await registro()).some((s) => s.login === 'c.3'), false);
  });

  it('religa quando o cliente paga (autoReactivate) e audita; sem autoReactivate, não', async () => {
    invoicesOf['C-A1'] = atrasada(3); // pagou o atrasado; sobrou uma fatura de 3 dias
    await liga({ autoReactivate: false });
    pedidos = [];
    let r = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.body.data.reactivated, 0);
    assert.equal(secret('a.1').disabled, 'true');
    assert.equal(escritas().length, 0);

    await liga({ autoReactivate: true });
    r = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.body.data.reactivated, 1);
    assert.equal(secret('a.1').disabled, 'false');
    assert.deepEqual(await registro(), []);
    const trilha = await getDb()('audit_log').where({ action: 'router.auto_reactivated' });
    assert.equal(trilha.length, 1);
    assert.equal(trilha[0].actor_kind, 'system');
    assert.equal(JSON.parse(trilha[0].detail).login, 'a.1');
  });

  it('SGP recusando o contrato (sem dado) nunca suspende nem religa', async () => {
    await zera();
    await liga();
    await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(secret('a.1').disabled, 'true');
    invoicesOf['C-A1'] = null; // agora o SGP recusa o a.1
    invoicesOf['C-B2'] = null;
    pedidos = [];
    const r = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.reactivated, 0);
    assert.equal(secret('a.1').disabled, 'true', 'sem dado, nada de religar');
    assert.equal(escritas().length, 0);
    assert.equal((await registro()).length, 1, 'o registro continua');
  });

  it('SGP não pronto: a passada recusa, o agendador nem começa e a RB fica intacta', async () => {
    await zera();
    await liga();
    sgpReady = false;
    pedidos = [];
    const r = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'sgp_not_ready');
    assert.equal(await inTenant(() => AutoSuspend.due(null)), false);
    assert.equal(escritas().length, 0);
    assert.equal((await api(donoToken, '/autosuspend')).body.data.sgpReady, false);
    sgpReady = true;
    assert.equal(await inTenant(() => AutoSuspend.due(null)), true);
    assert.equal(await inTenant(() => AutoSuspend.due(new Date().toISOString())), false, 'intervalo de 3 h');
    assert.equal(await inTenant(() => AutoSuspend.due(new Date(Date.now() - 4 * 3600_000).toISOString())), true);
  });

  it('se o operador religou à mão um registrado, o registro fecha sem mexer na RB', async () => {
    await zera();
    await liga();
    await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    secret('a.1').disabled = 'false'; // o operador religou
    invoicesOf['C-A1'] = []; // e o cliente regularizou: nada a suspender de novo
    pedidos = [];
    const r = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.deepEqual(await registro(), [], 'fechado como manual');
    assert.equal(r.body.data.suspended, 0);
    assert.equal(r.body.data.reactivated, 0);
    assert.equal(escritas().length, 0, 'a RB não é tocada');
    assert.equal(secret('a.1').disabled, 'false');
  });

  it('quem o operador religou à mão, ainda em atraso, ganha carência e não é suspenso de novo', async () => {
    await zera();
    await liga();
    await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    secret('a.1').disabled = 'false'; // o operador religou à mão; a fatura segue vencida
    pedidos = [];
    const prev = await api(donoToken, '/autosuspend/preview', { method: 'POST', body: {} });
    // ainda não fechado como manual: a prévia vê o secret habilitado e em atraso
    const r = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.suspended, 0, 'carência: não derruba de novo');
    assert.equal(secret('a.1').disabled, 'false');
    const depois = await api(donoToken, '/autosuspend/preview', { method: 'POST', body: {} });
    assert.equal(depois.body.data.skipped.pardoned, 1);
    assert.ok(!depois.body.data.candidates.some((c) => c.login === 'a.1'));
    assert.ok(prev.status === 200);
  });

  it('o botão Religar também dá carência; vencida a carência, volta a valer', async () => {
    await zera();
    await liga();
    await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    const rel = await api(donoToken, '/autosuspend/release', { method: 'POST', body: { routerId, login: 'a.1' } });
    assert.equal(rel.status, 200);
    const r = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.body.data.suspended, 0);
    // a carência vence: simula gravando o prazo no passado
    const { default: AppState } = await import('../src/models/AppState.js');
    const { runInTenant } = await import('../src/config/tenantContext.js');
    await runInTenant(1, () => AppState.upsert('router_autosuspend_pardons', JSON.stringify({ 'a.1': new Date(Date.now() - 1000).toISOString() })));
    const de_novo = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(de_novo.body.data.suspended, 1, 'sem carência, volta a ser suspenso');
  });

  it('o teto maxPerRun para a passada e marca truncated', async () => {
    await zera();
    invoicesOf['C-B2'] = atrasada(40);
    invoicesOf['C-E5'] = atrasada(50);
    await liga({ maxPerRun: 2, exemptLogins: [] });
    const r = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.body.data.suspended, 2);
    assert.equal(r.body.data.truncated, true);
    assert.equal(secrets.filter((s) => s.disabled === 'true').length, 3, 'c.3 já estava + 2');
    await liga({ maxPerRun: 1, exemptLogins: [] });
    const previa = await api(donoToken, '/autosuspend/preview', { method: 'POST', body: {} });
    assert.equal(previa.body.data.candidates.length, 1);
    assert.equal(previa.body.data.truncated, true);
  });

  it('falha em um cliente não derruba os outros', async () => {
    await zera();
    invoicesOf['C-B2'] = atrasada(40);
    await liga({ exemptLogins: [] });
    falhaNoPatch.add('*1');
    const r = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.failed, 1);
    assert.equal(r.body.data.suspended, 2, 'b.2 e d.4 foram');
    assert.equal(secret('a.1').disabled, 'false');
    assert.equal(secret('b.2').disabled, 'true');
    assert.equal((await registro()).some((s) => s.login === 'a.1'), false, 'o que falhou e segue habilitado não fica no registro');
  });

  it('uma passada por vez: a segunda dá 409 already_running', async () => {
    await zera();
    await liga();
    let abre;
    gate = new Promise((resolve) => { abre = resolve; });
    const primeira = api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const segunda = await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal(segunda.status, 409);
    assert.equal(segunda.body.code, 'already_running');
    assert.equal(await inTenant(() => AutoSuspend.due(null)), false, 'o agendador também espera');
    abre();
    gate = null;
    assert.equal((await primeira).status, 200);
  });
});

describe('lista de clientes e liberação manual', () => {
  it('o cliente suspenso pelo robô vem marcado como autoSuspended', async () => {
    await zera();
    await liga();
    await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    const r = await api(techToken, `/${routerId}/clients`);
    assert.equal(r.status, 200);
    const por = Object.fromEntries(r.body.data.clients.map((c) => [c.name, c.autoSuspended]));
    assert.equal(por['a.1'], true);
    assert.equal(por['c.3'], false);
    assert.equal(por['b.2'], false);
  });

  it('release religa na RB, tira do registro e audita; repetir é 404', async () => {
    const r = await api(donoToken, '/autosuspend/release', { method: 'POST', body: { routerId, login: 'A.1' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual({ ...r.body.data }, {});
    assert.equal(secret('a.1').disabled, 'false');
    assert.deepEqual(await registro(), []);
    const trilha = await getDb()('audit_log').where({ action: 'router.auto_released' }).first();
    assert.ok(trilha);
    assert.equal(JSON.parse(trilha.detail).login, 'a.1');
    const de_novo = await api(donoToken, '/autosuspend/release', { method: 'POST', body: { routerId, login: 'a.1' } });
    assert.equal(de_novo.status, 404);
    const ruim = await api(donoToken, '/autosuspend/release', { method: 'POST', body: { routerId: '1', login: 'a.1' } });
    assert.equal(ruim.status, 400);
  });
});

describe('papéis e isolamento', () => {
  it('tech e viewer levam 403 nas rotas novas; o dono, 200', async () => {
    await zera();
    const rotas = [
      ['GET', '/autosuspend', undefined],
      ['PUT', '/autosuspend', { enabled: false, daysOverdue: 10, maxPerRun: 20, autoReactivate: true, exemptLogins: [] }],
      ['POST', '/autosuspend/preview', {}],
      ['POST', '/autosuspend/run', {}],
      ['POST', '/autosuspend/release', { routerId, login: 'a.1' }]
    ];
    for (const token of [techToken, viewerToken]) {
      for (const [method, path, body] of rotas) {
        // eslint-disable-next-line no-await-in-loop -- poucas rotas
        const r = await api(token, path, { method, body });
        assert.equal(r.status, 403, `${method} ${path}`);
      }
    }
    assert.equal((await api(donoToken, '/autosuspend')).status, 200);
    assert.equal((await api(donoToken, '/autosuspend/preview', { method: 'POST', body: {} })).status, 200);
    assert.ok([401, 403].includes((await api('', '/autosuspend')).status));
  });

  it('o registro é de cada provedor: o vizinho não vê nem religa', async () => {
    await zera();
    await liga();
    await api(donoToken, '/autosuspend/run', { method: 'POST', body: {} });
    assert.equal((await registro()).length, 1);
    const beta = await insertReturningId('tenants', { slug: 'beta-auto', name: 'Provedor Beta', status: 'active' });
    const doBeta = await runInTenant(beta, () => AutoSuspend.status());
    assert.deepEqual(doBeta.suspended, []);
    assert.equal(doBeta.config.enabled, false, 'a config também é de cada um');
    await assert.rejects(() => runInTenant(beta, () => AutoSuspend.release(routerId, 'a.1')), /clientNotFound/);
    assert.equal(secret('a.1').disabled, 'true');
    assert.equal((await registro()).length, 1);
    void asTenant;
  });
});
