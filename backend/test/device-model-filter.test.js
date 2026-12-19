import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const {
  asTenant, authHeaders, call, getDb, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { buildDevice, startGenieAcsStub } = await import('./helpers/genieacs-stub.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');
const { default: DeviceService } = await import('../src/services/deviceService.js');
const { batchFilterLabel } = await import('../src/services/deviceBatch.js');

/** Filtros fabricante/modelo/firmware da lista e da planilha. */
let panelUrl;
let token;
let genie;

function aparelho(id, { manufacturer = 'ZTE', model = 'F670L', firmware = 'V1.0.0' }) {
  const device = buildDevice({ id });
  device._deviceId._Manufacturer = manufacturer;
  device._deviceId._ProductClass = model;
  device._deviceId._SerialNumber = `SN-${id}`;
  if (firmware === null) delete device.InternetGatewayDevice.DeviceInfo.SoftwareVersion;
  else device.InternetGatewayDevice.DeviceInfo.SoftwareVersion._value = firmware;
  return device;
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  genie = await startGenieAcsStub({
    devices: [
      aparelho('A', {}),
      aparelho('B', { firmware: 'V2.0.0' }),
      aparelho('C', { model: 'Zxhn É', firmware: 'V2.0.0' }),
      aparelho('D', { manufacturer: 'Huawei', model: 'HG8245', firmware: null })
    ]
  });
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await asTenant(() => Setting.upsert('genieAcsUrl', genie.url));
});

after(async () => {
  await genie.close();
  await stopTestServers();
});

const lista = async (query) => {
  const res = await fetch(`${panelUrl}/api/devices?${new URLSearchParams(query)}`, { headers: authHeaders(token) });
  assert.equal(res.status, 200);
  const body = await res.json();
  return body.data.devices.map((d) => d._id).sort();
};
const planilha = async (query) => {
  const res = await fetch(`${panelUrl}/api/devices/export?${new URLSearchParams(query)}`, { headers: authHeaders(token) });
  assert.equal(res.status, 200);
  const [, ...linhas] = (await res.text()).replace(/^\uFEFF/, '').trim().split('\r\n');
  return linhas.length;
};

describe('deviceMatchesModelFilter', () => {
  const d = { manufacturer: 'ZTE', productclass: 'Zxhn É', softwareId: '' };
  it('é puro: sem filtro casa tudo, texto exato (caixa e acento contam), travessão é vazio', () => {
    const m = (f) => DeviceService.deviceMatchesModelFilter(d, f);
    assert.equal(m({}), true);
    assert.equal(m({ manufacturer: 'ZTE', model: ' Zxhn É ' }), true);
    assert.equal(m({ manufacturer: 'zte' }), false);
    assert.equal(m({ model: 'ZXHN e' }), false);
    assert.equal(m({ model: 'Zxhn' }), false);
    assert.equal(m({ firmware: '—' }), true);
    assert.equal(m({ manufacturer: '—' }), false);
    assert.equal(DeviceService.deviceMatchesModelFilter({}, { model: '—' }), true);
  });
  it('normalizeDeviceListQuery apara e limita', () => {
    const q = DeviceService.normalizeDeviceListQuery({ manufacturer: '  ZTE ', model: 'x'.repeat(300) });
    assert.equal(q.manufacturer, 'ZTE');
    assert.equal(q.model.length, 128);
    assert.equal(q.firmware, '');
  });
});

describe('a lista e a planilha', () => {
  it('modelo + firmware', async () => {
    assert.deepEqual(await lista({ model: 'F670L', firmware: 'V2.0.0' }), ['B']);
    assert.equal(await planilha({ model: 'F670L', firmware: 'V2.0.0' }), 1);
  });

  it('exato: caixa e acento contam, como no agrupamento do relatório', async () => {
    assert.deepEqual(await lista({ model: 'Zxhn É' }), ['C']);
    assert.deepEqual(await lista({ model: 'ZXHN e' }), []);
    assert.deepEqual(await lista({ model: 'f670l' }), []);
  });

  it('travessão casa o vazio', async () => {
    assert.deepEqual(await lista({ firmware: '—' }), ['D']);
    assert.equal(await planilha({ firmware: '—' }), 1);
  });

  it('a chave de cache não mistura filtros seguidos', async () => {
    assert.deepEqual(await lista({ manufacturer: 'ZTE' }), ['A', 'B', 'C']);
    assert.deepEqual(await lista({ manufacturer: 'Huawei' }), ['D']);
    assert.deepEqual(await lista({ firmware: 'V1.0.0' }), ['A']);
    assert.deepEqual(await lista({ firmware: 'V2.0.0' }), ['B', 'C']);
    assert.deepEqual(await lista({}), ['A', 'B', 'C', 'D']);
  });

  it('a trilha da exportação leva os três quando presentes', async () => {
    await planilha({ manufacturer: 'ZTE', model: 'F670L' });
    const [linha] = await getDb()('audit_log').where({ action: AuditLog.ACTIONS.DEVICES_EXPORTED }).orderBy('id', 'desc').limit(1);
    const detail = typeof linha.detail === 'string' ? JSON.parse(linha.detail) : linha.detail;
    assert.equal(detail.manufacturer, 'ZTE');
    assert.equal(detail.model, 'F670L');
    assert.equal('firmware' in detail, false);
  });
});

describe('batchFilterLabel', () => {
  it('inclui os três, curtos', () => {
    const out = batchFilterLabel({ manufacturer: ' ZTE ', model: 'm'.repeat(100), firmware: '—', status: 'all' });
    assert.equal(out.manufacturer, 'ZTE');
    assert.equal(out.model.length, 64);
    assert.equal(out.firmware, '—');
    assert.equal('status' in out, false);
    assert.equal(batchFilterLabel({ model: '' }), null);
  });
});
