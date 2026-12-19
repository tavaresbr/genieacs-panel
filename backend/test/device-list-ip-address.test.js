import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import './helpers/harness.js';
const { default: DeviceService } = await import('../src/services/deviceService.js');
const { WAN_IP_FALLBACK_PATHS } = await import('../src/services/deviceParameterFallbacks.js');

const vp = {};

function wan(connectionDevice, kind, ip) {
  return {
    InternetGatewayDevice: {
      WANDevice: { 1: { WANConnectionDevice: { [connectionDevice]: { [kind]: { 1: { ExternalIPAddress: { _value: ip } } } } } } }
    }
  };
}

describe('lista de equipamentos: ipAddress', () => {
  it('lê o IP de WANPPPConnection.1', () => {
    const row = DeviceService.processDeviceData({ _id: 'A', ...wan(1, 'WANPPPConnection', ' 10.1.2.3 ') }, vp);
    assert.equal(row.ipAddress, '10.1.2.3');
  });

  it('cai para WANIPConnection quando não há PPPoE', () => {
    const row = DeviceService.processDeviceData({ _id: 'B', ...wan(2, 'WANIPConnection', '192.0.2.9') }, vp);
    assert.equal(row.ipAddress, '192.0.2.9');
  });

  it('prefere o PPPoE ao IP roteado', () => {
    const item = { _id: 'C', ...wan(1, 'WANIPConnection', '192.0.2.9') };
    item.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[2] = {
      WANPPPConnection: { 1: { ExternalIPAddress: { _value: '203.0.113.5' } } }
    };
    assert.equal(DeviceService.processDeviceData(item, vp).ipAddress, '203.0.113.5');
  });

  it('devolve null sem IP, vazio, 0.0.0.0 ou valor que não é IPv4', () => {
    assert.equal(DeviceService.processDeviceData({ _id: 'D' }, vp).ipAddress, null);
    for (const bad of ['', '0.0.0.0', 'abc', '300.1.1.1', '1.2.3']) {
      assert.equal(DeviceService.processDeviceData({ _id: 'E', ...wan(1, 'WANPPPConnection', bad) }, vp).ipAddress, null, bad);
    }
  });

  it('a projeção da lista pede só as folhas ExternalIPAddress', () => {
    const projection = DeviceService.buildDeviceListProjection({});
    for (const path of WAN_IP_FALLBACK_PATHS) {
      assert.ok(projection.includes(path), path);
      assert.ok(path.endsWith('.ExternalIPAddress'));
    }
    assert.ok(!projection.includes('InternetGatewayDevice.WANDevice'));
  });
});
