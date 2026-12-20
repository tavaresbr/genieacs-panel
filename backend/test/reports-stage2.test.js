import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  asTenant, authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} from './helpers/harness.js';
import { buildDevice, startGenieAcsStub } from './helpers/genieacs-stub.js';

const { tinsert, tinsertReturningId } = await import('../src/config/database.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { offlineReport, offlineCsvRow } = await import('../src/services/reports/offlineReport.js');
const { modelsReport } = await import('../src/services/reports/modelsReport.js');
const { swapsReport } = await import('../src/services/reports/swapsReport.js');
const { linkGapsReport } = await import('../src/services/reports/linkGapsReport.js');
const { churnReport } = await import('../src/services/reports/churnReport.js');
const { outagesReport } = await import('../src/services/reports/outagesReport.js');
const { parseDay, lastMonths, intParam } = await import('../src/services/reports/dates.js');

const NOW = Date.parse('2026-12-16T12:00:00Z');
const dias = (n) => new Date(NOW - n * 86_400_000).toISOString();

describe('dates', () => {
  it('lê AAAA-MM-DD e DD/MM/AAAA; o resto é nulo', () => {
    assert.equal(parseDay('2026-10-15T10:00:00'), '2026-10-15');
    assert.equal(parseDay('15/10/2026'), '2026-10-15');
    assert.equal(parseDay('2026-13-40'), null);
    assert.equal(parseDay('ontem'), null);
    assert.equal(parseDay(null), null);
  });
  it('lastMonths atravessa o ano', () => {
    assert.deepEqual(lastMonths(3, '2026-01-20'), ['2025-11', '2025-12', '2026-01']);
  });
  it('intParam respeita limites e cai no padrão', () => {
    const o = { def: 7, min: 1, max: 365 };
    assert.equal(intParam('30', o), 30);
    assert.equal(intParam('0', o), 7);
    assert.equal(intParam('999', o), 7);
    assert.equal(intParam('abc', o), 7);
  });
});

describe('offlineReport (puro)', () => {
  const dev = (serial, inform) => ({ SerialNumber: serial, productclass: 'F670L', _lastInform: inform });
  it('só quem passou do limite, o mais antigo primeiro, e quem nunca informou por último', () => {
    const { summary, rows } = offlineReport([
      dev('A', dias(2)), dev('B', dias(10)), dev('C', dias(40)), dev('D', undefined), dev('E', dias(7))
    ], { days: 7, now: NOW });
    assert.deepEqual(rows.map((r) => r.serial), ['C', 'B', 'E', 'D']);
    assert.deepEqual(summary, { total: 4, neverSeen: 1, over30: 1 });
    assert.equal(offlineCsvRow(rows[3]).daysText, 'nunca visto');
    assert.equal(offlineCsvRow(rows[0]).daysText, '40');
  });
  it('lista vazia não quebra', () => {
    assert.equal(offlineReport(undefined).summary.total, 0);
  });
});

describe('modelsReport (puro)', () => {
  const d = (manufacturer, productclass, softwareId) => ({ manufacturer, productclass, softwareId });
  it('o firmware mais comum do modelo é a referência; os outros são divergentes', () => {
    const { summary, rows } = modelsReport([
      d('ZTE', 'F670L', 'V1'), d('ZTE', 'F670L', 'V1'), d('ZTE', 'F670L', 'V2'),
      d('Huawei', 'HG8245', 'R1'), d('ZTE', 'F670L', '')
    ]);
    assert.deepEqual(summary, { total: 5, models: 2, divergent: 2 });
    const zte = rows.filter((r) => r.model === 'F670L');
    assert.equal(zte.find((r) => r.firmware === 'V1').dominant, true);
    assert.equal(zte.find((r) => r.firmware === 'V2').dominant, false);
    assert.equal(zte.find((r) => r.firmware === '—').count, 1);
  });
  it('base vazia', () => {
    assert.deepEqual(modelsReport([]).summary, { total: 0, models: 0, divergent: 0 });
  });
});

let panelUrl; let token; let alfa; let beta; let genie;

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
  });
  token = setup.body.data.token;
  const db = getDb();
  alfa = (await db('tenants').orderBy('id', 'asc').first()).id;
  await db('tenants').insert({ slug: 'beta', name: 'Provedor Beta', status: 'active' });
  beta = (await db('tenants').where({ slug: 'beta' }).first()).id;

  const aparelho = (id, serial, lastInform) => {
    const x = buildDevice({ id, pppoeUsername: `cli-${id}`, rxPower: -20, lastInform });
    x._deviceId._SerialNumber = serial;
    x.InternetGatewayDevice.DeviceInfo.SerialNumber._value = serial;
    return x;
  };
  genie = await startGenieAcsStub({ devices: [
    aparelho('A', 'SERIE-A', new Date().toISOString()),
    aparelho('B', 'SERIE-B', '2026-01-01T00:00:00.000Z')
  ] });
  await asTenant(() => Setting.upsert('genieAcsUrl', genie.url));

  await runInTenant(alfa, async () => {
    const swap = (prev, dev, extra = {}) => ({
      previous_device_id: prev, device_id: dev, matched_by: 'pppoe', link_action: 'moved',
      customer_id: 'CSG-1', pppoe_username: 'maria', contract: '100', ...extra
    });
    await tinsert('device_swaps', swap('o1', 'n1', { occurred_at: new Date(NOW - 5 * 86_400_000) }));
    await tinsert('device_swaps', swap('o2', 'n2', { occurred_at: new Date(NOW - 200 * 86_400_000) }));
    await tinsert('device_swaps', swap('o3', 'n3', { occurred_at: new Date(NOW - 1 * 86_400_000), flapping: true, repeat_count: 4, acknowledged_at: new Date(NOW) }));

    await tinsert('sgp_contacts', { contract: '1', client_name: 'Ativo sem ONT', status_label: 'Ativo', state: 'active', plan: '300', contract_created_at: '2026-12-03', contract_cancelled_at: null });
    await tinsert('sgp_contacts', { contract: '2', client_name: 'Ativo com ONT', status_label: 'Ativo', state: 'active', plan: '500', contract_created_at: '10/11/2026' });
    await tinsert('sgp_contacts', { contract: '3', client_name: 'Cancelado com ONT', status_label: 'Cancelado', state: 'cancelled', plan: '500', contract_created_at: '2025-01-10', contract_cancelled_at: '2026-12-10', status_reason: 'Mudança' });
    await tinsert('sgp_contacts', { contract: '4', client_name: 'Cancelado', status_label: 'Cancelado', state: 'cancelled', contract_created_at: 'sem data', contract_cancelled_at: '2026-11-20', status_reason: 'Mudança' });
    await tinsert('sgp_links', { device_id: 'ONT-2', contract: '2', client_name: 'Ativo com ONT' });
    await tinsert('sgp_links', { device_id: 'ONT-3', contract: '3', client_name: 'Cancelado com ONT', status_label: 'Cancelado' });

    const quedaId = await tinsertReturningId('outage_incidents', { node_id: 'caixa-1', node_name: 'Caixa 1', status: 'resolved', started_at: new Date(NOW - 3 * 86_400_000), resolved_at: new Date(NOW - 3 * 86_400_000 + 90 * 60_000) });
    await tinsert('outage_incident_devices', { incident_id: quedaId, device_id: 'x1' });
    await tinsert('outage_incident_devices', { incident_id: quedaId, device_id: 'x2' });
    await tinsert('outage_incidents', { node_id: 'caixa-1', node_name: 'Caixa 1', status: 'open', started_at: new Date(NOW - 3600_000) });
    await tinsert('outage_incidents', { node_id: 'caixa-9', status: 'resolved', started_at: new Date(NOW - 100 * 86_400_000), resolved_at: new Date(NOW - 100 * 86_400_000 + 600_000) });
  });
  await runInTenant(beta, () => tinsert('device_swaps', { previous_device_id: 'bx', device_id: 'by', matched_by: 'pppoe', link_action: 'moved', occurred_at: new Date(NOW - 86_400_000) }));
});
after(async () => { await genie.close(); await stopTestServers(); });

describe('swapsReport', () => {
  it('só a janela pedida, do meu provedor, com vai-e-volta e abertas contadas', async () => {
    const r = await runInTenant(alfa, () => swapsReport({ days: 90, now: new Date(NOW) }));
    assert.equal(r.summary.total, 2);
    assert.equal(r.summary.flapping, 1);
    assert.equal(r.summary.open, 1);
    assert.deepEqual(r.rows.map((x) => x.deviceId), ['n3', 'n1']);
    const all = await runInTenant(alfa, () => swapsReport({ days: 365, now: new Date(NOW) }));
    assert.equal(all.summary.total, 3);
    const b = await runInTenant(beta, () => swapsReport({ days: 90, now: new Date(NOW) }));
    assert.deepEqual(b.rows.map((x) => x.deviceId), ['by']);
  });
});

describe('linkGapsReport', () => {
  it('ativo sem ONT e ONT em contrato cancelado, nos dois sentidos', async () => {
    const r = await runInTenant(alfa, () => linkGapsReport());
    assert.deepEqual(r.summary, { noDevice: 1, inactiveWithDevice: 1 });
    assert.deepEqual(r.rows.map((x) => [x.kind, x.contract]), [['noDevice', '1'], ['inactiveWithDevice', '3']]);
    const so = await runInTenant(alfa, () => linkGapsReport({ kind: 'noDevice' }));
    assert.equal(so.rows.length, 1);
    assert.equal(so.summary.inactiveWithDevice, 1, 'o resumo conta os dois casos mesmo com filtro');
  });
  it('provedor sem contratos: vazio', async () => {
    const r = await runInTenant(beta, () => linkGapsReport());
    assert.deepEqual(r.rows, []);
  });
});

describe('churnReport', () => {
  it('entradas e saídas por mês, motivos, e data ilegível avisada', async () => {
    const r = await runInTenant(alfa, () => churnReport({ months: 3, today: '2026-12-16' }));
    assert.deepEqual(r.rows.map((x) => [x.month, x.added, x.cancelled, x.net]), [
      ['2026-10', 0, 0, 0], ['2026-11', 1, 1, 0], ['2026-12', 1, 1, 0]
    ]);
    assert.equal(r.summary.unreadable, 1);
    assert.deepEqual(r.summary.byReason, [{ reason: 'Mudança', count: 2 }]);
  });
});

describe('outagesReport', () => {
  it('duração só das resolvidas, aparelhos afetados e reincidência por ponto', async () => {
    const r = await runInTenant(alfa, () => outagesReport({ days: 30, now: new Date(NOW) }));
    assert.equal(r.summary.total, 2);
    assert.equal(r.summary.open, 1);
    assert.equal(r.summary.avgMinutes, 90, 'a queda aberta não entra na média');
    assert.equal(r.summary.devices, 2);
    assert.deepEqual(r.summary.byNode, [{ node: 'Caixa 1', count: 2 }]);
    const { daily } = r.summary;
    assert.equal(daily.length, 30, 'um ponto por dia do período, com os dias sem queda em zero');
    assert.equal(daily.reduce((n, d) => n + d.count, 0), 2);
    assert.ok(daily.every((d, i) => i === 0 || d.date > daily[i - 1].date), 'em ordem de data');
    const longa = await runInTenant(alfa, () => outagesReport({ days: 365, now: new Date(NOW) }));
    assert.equal(longa.summary.total, 3);
  });
});

describe('as rotas', () => {
  const get = (p) => call(`${panelUrl}/api/reports/${p}`, { headers: authHeaders(token) });
  const csv = async (p) => (await (await fetch(`${panelUrl}/api/reports/${p}`, { headers: authHeaders(token) })).text()).replace(/^\uFEFF/, '');

  it('catálogo do backend lista os 13 disponíveis', async () => {
    const { body } = await call(`${panelUrl}/api/reports`, { headers: authHeaders(token) });
    assert.equal(body.data.filter((r) => r.available).length, 13);
  });

  it('cada relatório responde JSON e planilha, e a planilha entra na trilha', async () => {
    const casos = [
      ['offline?days=1', 'Série;Modelo;PPPoE'],
      ['models', 'Fabricante;Modelo;Firmware'],
      ['swaps', 'Quando;ID do cliente'],
      ['no-device', 'Caso;Contrato'],
      ['churn?months=2', 'Mês;Novos;Cancelamentos;Saldo'],
      ['outages', 'Início;Fim;Ponto da rede']
    ];
    for (const [path, cabecalho] of casos) {
      const { status, body } = await get(path);
      assert.equal(status, 200, path);
      assert.ok(body.data.summary && Array.isArray(body.data.rows), path);
      const sep = path.includes('?') ? '&' : '?';
      const texto = await csv(`${path}${sep}format=csv`);
      assert.ok(texto.startsWith(cabecalho), `${path}: ${texto.slice(0, 60)}`);
    }
    const trilha = await getDb()('audit_log').where({ action: 'reports.exported' });
    assert.equal(trilha.length, casos.length);
  });

  it('offline na rota: o aparelho antigo entra e o recente não', async () => {
    const { body } = await get('offline?days=30');
    assert.deepEqual(body.data.rows.map((r) => r.serial), ['SERIE-B']);
  });

  it('parâmetro inválido cai no padrão, sem erro', async () => {
    const { status } = await get('swaps?days=abc');
    assert.equal(status, 200);
  });
});
