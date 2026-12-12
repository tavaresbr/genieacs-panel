import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
process.env.JWT_SECRET ||= 'test-secret-portal-clients';
const { default: DeviceService } = await import('../src/services/deviceService.js');

const param = (value) => ({ _value: value });

describe('DeviceService.portalClients', () => {
  it('lista só nome, tipo de ligação e se está ligado — sem MAC nem IP', () => {
    const item = {
      InternetGatewayDevice: { LANDevice: { 1: { Hosts: { Host: {
        1: { HostName: param('iPhone de Carla'), MACAddress: param('A4:83:E7:1C:90:2B'), IPAddress: param('192.168.1.10'), InterfaceType: param('802.11'), Active: param(true) },
        2: { HostName: param('TV da sala'), MACAddress: param('C8:12:0B:44:AA:10'), Layer2Interface: param('InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.1'), Active: param(false) },
        3: { HostName: param(''), MACAddress: param('F0:1F:AF:0D:12:77'), InterfaceType: param('Ethernet'), Active: param('1') }
      } } } } }
    };
    const clients = DeviceService.portalClients(item);
    assert.deepEqual(clients, [
      { name: null, connection: 'ethernet', active: true, heavy: null },
      { name: 'iPhone de Carla', connection: 'wifi', active: true, heavy: null },
      { name: 'TV da sala', connection: 'ethernet', active: false, heavy: null }
    ]);
    assert.ok(!JSON.stringify(clients).includes('A4:83'));
    assert.ok(!JSON.stringify(clients).includes('192.168'));
  });

  it('o mesmo aparelho nos dois modelos de dados aparece uma vez, e a lista vazia é vazia', () => {
    const host = { HostName: param('Notebook'), MACAddress: param('AA:BB:CC:DD:EE:FF'), Active: param(true) };
    const item = {
      InternetGatewayDevice: { LANDevice: { 1: { Hosts: { Host: { 1: host } } } } },
      Device: { Hosts: { Host: { 1: host } } }
    };
    assert.equal(DeviceService.portalClients(item).length, 1);
    assert.deepEqual(DeviceService.portalClients({}), []);
  });
});
