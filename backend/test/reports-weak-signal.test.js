import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const {
  asTenant, authHeaders, call, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { buildDevice, startGenieAcsStub } = await import('./helpers/genieacs-stub.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');
const { weakSignalReport } = await import('../src/services/reports/weakSignalReport.js');
const { getDb } = await import('./helpers/harness.js');

const aparelho = (rxpower, extra = {}) => ({ SerialNumber: `S${rxpower}`, productclass: 'F670L', rxpower, ...extra });

describe('weakSignalReport (puro)', () => {
  it('só o abaixo de -27 dBm, do pior para o melhor, e sem leitura nunca entra', () => {
    const { summary, rows } = weakSignalReport([
      aparelho(-28.5), aparelho(-30), aparelho(-26), aparelho(-19), aparelho(''), aparelho(undefined)
    ]);
    assert.deepEqual(rows.map((r) => r.rxPower), [-30, -28.5]);
    assert.equal(summary.danger, 2);
    assert.equal(summary.total, 2);
  });

  it("com bucket 'poor' entra também a faixa ruim", () => {
    const { summary, rows } = weakSignalReport([aparelho(-28.5), aparelho(-26), aparelho(-19)], { bucket: 'poor' });
    assert.deepEqual(rows.map((r) => r.rxPower), [-28.5, -26]);
    assert.equal(summary.poor, 1);
  });

  it('lista vazia ou ausente não quebra', () => {
    assert.deepEqual(weakSignalReport(undefined).rows, []);
    assert.equal(weakSignalReport([]).summary.total, 0);
  });
});

describe('GET /api/reports/weak-signal', () => {
  let panelUrl; let token; let genie;
  before(async () => {
    ({ panelUrl } = await startTestServers());
    const dev = (id, serial, rx) => {
      const d = buildDevice({ id, pppoeUsername: `=cli-${id}`, rxPower: rx });
      d._deviceId._SerialNumber = serial;
      d.InternetGatewayDevice.DeviceInfo.SerialNumber._value = serial;
      return d;
    };
    genie = await startGenieAcsStub({ devices: [dev('A', 'SERIE0001', -19.5), dev('B', 'SERIE0002', -29.4), dev('C', 'SERIE0003', -31)] });
    const setup = await call(`${panelUrl}/api/auth/setup`, {
      method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
    });
    token = setup.body.data.token;
    await asTenant(() => Setting.upsert('genieAcsUrl', genie.url));
  });
  after(async () => { await genie.close(); await stopTestServers(); });

  it('devolve só os aparelhos fora do padrão, o pior primeiro', async () => {
    const { status, body } = await call(`${panelUrl}/api/reports/weak-signal`, { headers: authHeaders(token) });
    assert.equal(status, 200);
    assert.deepEqual(body.data.rows.map((r) => r.serial), ['SERIE0003', 'SERIE0002']);
    assert.equal(body.data.summary.danger, 2);
  });

  it('a planilha tem BOM, cabeçalho em português, RX com vírgula e PPPoE neutralizado, e entra na trilha', async () => {
    const res = await fetch(`${panelUrl}/api/reports/weak-signal?format=csv`, { headers: authHeaders(token) });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    const texto = (await res.text()).replace(/^\uFEFF/, '');
    const [cab, ...linhas] = texto.trim().split('\r\n');
    assert.ok(cab.startsWith('Série;Modelo;PPPoE;RX (dBm)'));
    assert.equal(linhas.length, 2);
    assert.ok(linhas[0].includes('-31'), linhas[0]);
    assert.ok(linhas[1].includes('-29,4'), linhas[1]);
    assert.ok(texto.includes("'=cli-"), 'PPPoE que começa com = saiu como fórmula viva');
    const trilha = await getDb()('audit_log').where({ action: AuditLog.ACTIONS.REPORT_EXPORTED });
    assert.equal(trilha.length, 1);
    assert.deepEqual(JSON.parse(trilha[0].detail), { report: 'sinal-optico', count: 2 });
  });
});
