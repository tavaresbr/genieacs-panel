import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import './helpers/harness.js';
const { default: DeviceService } = await import('../src/services/deviceService.js');
const { WAN_IP_FALLBACK_PATHS, WAN_IP_TR181_PATHS, wanIpPathsFromPppoe } = await import('../src/services/deviceParameterFallbacks.js');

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

  it('descarta faixas não alcançáveis e mantém privadas e CGNAT', () => {
    for (const bad of ['0.1.2.3', '127.0.0.1', '169.254.10.1', '224.0.0.1', '240.0.0.1', '255.255.255.255']) {
      assert.equal(DeviceService.processDeviceData({ _id: 'J', ...wan(1, 'WANPPPConnection', bad) }, vp).ipAddress, null, bad);
    }
    for (const ok of ['10.0.0.2', '172.16.0.2', '192.168.0.2', '100.64.0.2']) {
      assert.equal(DeviceService.processDeviceData({ _id: 'K', ...wan(1, 'WANPPPConnection', ok) }, vp).ipAddress, ok);
    }
    // O descartado não esconde o IP bom de outra conexão.
    const item = { _id: 'L', ...wan(1, 'WANPPPConnection', '169.254.1.1') };
    item.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[2] = { WANIPConnection: { 1: { ExternalIPAddress: { _value: '203.0.113.8' } } } };
    assert.equal(DeviceService.processDeviceData(item, vp).ipAddress, '203.0.113.8');
  });

  it('a projeção da lista pede só folhas, nunca a subárvore WAN', () => {
    const projection = DeviceService.buildDeviceListProjection({});
    for (const path of WAN_IP_FALLBACK_PATHS) {
      assert.ok(projection.includes(path), path);
      assert.ok(path.endsWith('.ExternalIPAddress'));
    }
    for (const path of WAN_IP_TR181_PATHS) assert.ok(projection.includes(path), path);
    assert.ok(!projection.includes('InternetGatewayDevice.WANDevice'));
    assert.ok(!projection.includes('Device.IP.Interface'));
  });

  it('o catálogo vai até a conexão 8 (Internet em objeto separado, ZTE série F)', () => {
    for (const connection of [4, 8]) {
      const row = DeviceService.processDeviceData({ _id: 'F', ...wan(connection, 'WANPPPConnection', '198.51.100.7') }, vp);
      assert.equal(row.ipAddress, '198.51.100.7');
      assert.ok(WAN_IP_FALLBACK_PATHS.includes(
        `InternetGatewayDevice.WANDevice.1.WANConnectionDevice.${connection}.WANPPPConnection.1.ExternalIPAddress`
      ));
    }
  });

  it('o IP é pedido onde o login PPPoE foi aprendido, fora do catálogo', () => {
    const learned = ['InternetGatewayDevice.WANDevice.2.WANConnectionDevice.7.WANPPPConnection.1.Username'];
    assert.deepEqual(wanIpPathsFromPppoe(learned), [
      'InternetGatewayDevice.WANDevice.2.WANConnectionDevice.7.WANPPPConnection.1.ExternalIPAddress'
    ]);
    assert.deepEqual(wanIpPathsFromPppoe(['Device.PPP.Interface.1.Username', 'x']), []);
    const projection = DeviceService.buildDeviceListProjection({}, [], learned);
    assert.ok(projection.includes(wanIpPathsFromPppoe(learned)[0]));
    const item = {
      _id: 'G',
      InternetGatewayDevice: { WANDevice: { 2: { WANConnectionDevice: { 7: { WANPPPConnection: { 1: { ExternalIPAddress: { _value: '203.0.113.77' } } } } } } } }
    };
    assert.equal(DeviceService.processDeviceData(item, vp).ipAddress, '203.0.113.77');
  });

  it('lê o IP de ONT TR-181, ignorando ponte/LAN e loopback', () => {
    const iface = (name, ip) => ({ Name: { _value: name }, IPv4Address: { 1: { IPAddress: { _value: ip } } } });
    const item = { _id: 'H', Device: { IP: { Interface: {
      1: iface('br0', '192.168.1.1'),
      2: iface('lo', '127.0.0.1'),
      3: iface('ppp0', '100.64.1.2')
    } } } };
    assert.equal(DeviceService.processDeviceData(item, vp).ipAddress, '100.64.1.2');
    delete item.Device.IP.Interface[3];
    assert.equal(DeviceService.processDeviceData(item, vp).ipAddress, null);
  });

  it('TR-098 vale antes de TR-181', () => {
    const item = { _id: 'I', ...wan(1, 'WANPPPConnection', '203.0.113.5'),
      Device: { IP: { Interface: { 1: { Name: { _value: 'ppp0' }, IPv4Address: { 1: { IPAddress: { _value: '10.9.9.9' } } } } } } } };
    assert.equal(DeviceService.processDeviceData(item, vp).ipAddress, '203.0.113.5');
  });
});
