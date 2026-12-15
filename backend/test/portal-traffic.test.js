import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
process.env.JWT_SECRET ||= 'test-secret-portal-traffic';
const { createTrafficTracker, readWifiCounters, HEAVY_BYTES_PER_SECOND } = await import('../src/services/portalTraffic.js');
const { default: DeviceService } = await import('../src/services/deviceService.js');

const MAC = 'A4:83:E7:1C:90:2B';
const at = (seconds) => new Date(Date.UTC(2026, 11, 12, 12, 0, seconds)).toISOString();
const item = (sent, received, seconds, mac = MAC) => ({
  Device: { WiFi: { AccessPoint: { 1: { AssociatedDevice: { 1: {
    MACAddress: { _value: mac },
    Stats: { BytesSent: { _value: sent, _timestamp: at(seconds) }, BytesReceived: { _value: received, _timestamp: at(seconds) } }
  } } } } } }
});
const clock = (seconds) => () => Date.UTC(2026, 11, 12, 12, 0, seconds);

describe('readWifiCounters', () => {
  it('soma enviado e recebido por aparelho e usa o instante da leitura', () => {
    const counters = readWifiCounters(item(1000, '500', 30));
    assert.deepEqual([...counters], [['A483E71C902B', { bytes: 1500, at: Date.parse(at(30)) }]]);
  });
  it('ignora o que não tem MAC, contador ou instante, e a árvore vazia', () => {
    assert.equal(readWifiCounters({}).size, 0);
    assert.equal(readWifiCounters(item(1, 1, 0, 'xx')).size, 0);
    const semInstante = item(1, 1, 0);
    delete semInstante.Device.WiFi.AccessPoint[1].AssociatedDevice[1].Stats.BytesSent._timestamp;
    delete semInstante.Device.WiFi.AccessPoint[1].AssociatedDevice[1].Stats.BytesReceived._timestamp;
    assert.equal(readWifiCounters(semInstante).size, 0);
  });
});

describe('createTrafficTracker', () => {
  it('a primeira leitura não tem taxa; a segunda tem', () => {
    const tracker = createTrafficTracker({ now: clock(120) });
    assert.equal(tracker.observe('d1', readWifiCounters(item(0, 0, 0))).size, 0);
    const rates = tracker.observe('d1', readWifiCounters(item(30_000_000, 0, 60)));
    assert.equal(rates.get('A483E71C902B'), 500_000);
  });
  it('contador que voltou para baixo, janela curta ou longa demais: sem taxa', () => {
    const tracker = createTrafficTracker({ now: clock(2000) });
    tracker.observe('d1', readWifiCounters(item(1_000_000, 0, 0)));
    assert.equal(tracker.observe('d1', readWifiCounters(item(10, 0, 60))).size, 0); // reiniciou
    assert.equal(tracker.observe('d1', readWifiCounters(item(9_000_000, 0, 65))).size, 0); // 5 s: curta
    assert.equal(tracker.observe('d1', readWifiCounters(item(99_000_000, 0, 1500))).size, 0); // 24 min: longa
  });
  it('leitura repetida mantém a taxa até ficar velha', () => {
    let agora = 120;
    const tracker = createTrafficTracker({ now: () => Date.UTC(2026, 11, 12, 12, 0, agora) });
    tracker.observe('d1', readWifiCounters(item(0, 0, 0)));
    tracker.observe('d1', readWifiCounters(item(30_000_000, 0, 60)));
    assert.equal(tracker.observe('d1', readWifiCounters(item(30_000_000, 0, 60))).size, 1);
    agora = 60 + 16 * 60;
    assert.equal(tracker.observe('d1', readWifiCounters(item(30_000_000, 0, 60))).size, 0);
  });
  it('o mesmo id de dispositivo em provedores diferentes não se mistura', () => {
    const tracker = createTrafficTracker({ now: clock(120) });
    tracker.observe('d1', readWifiCounters(item(0, 0, 0)), 1);
    // O provedor 2 tem um aparelho de mesmo id: a leitura do 1 não vira a "anterior" dele.
    assert.equal(tracker.observe('d1', readWifiCounters(item(30_000_000, 0, 60)), 2).size, 0);
    assert.equal(tracker.observe('d1', readWifiCounters(item(30_000_000, 0, 60)), 1).size, 1);
  });
  it('dispositivos não se misturam e a memória tem teto', () => {
    const tracker = createTrafficTracker({ now: clock(120), maxDevices: 2 });
    tracker.observe('a', readWifiCounters(item(0, 0, 0)));
    tracker.observe('b', readWifiCounters(item(0, 0, 0)));
    tracker.observe('c', readWifiCounters(item(0, 0, 0))); // expulsa 'a'
    assert.equal(tracker.observe('b', readWifiCounters(item(30_000_000, 0, 60))).size, 1);
    assert.equal(tracker.observe('a', readWifiCounters(item(30_000_000, 0, 60))).size, 0); // já foi expulso
  });
});

describe('portalClients com taxa', () => {
  const host = { HostName: { _value: 'TV da sala' }, MACAddress: { _value: MAC }, InterfaceType: { _value: '802.11' }, Active: { _value: true } };
  const base = { Device: { Hosts: { Host: { 1: host } } } };
  it('heavy é true acima do limite, false abaixo e null sem taxa', () => {
    const mac = 'A483E71C902B';
    assert.equal(DeviceService.portalClients(base, new Map([[mac, HEAVY_BYTES_PER_SECOND]]))[0].heavy, true);
    assert.equal(DeviceService.portalClients(base, new Map([[mac, HEAVY_BYTES_PER_SECOND - 1]]))[0].heavy, false);
    assert.equal(DeviceService.portalClients(base, new Map())[0].heavy, null);
    assert.ok(!JSON.stringify(DeviceService.portalClients(base, new Map([[mac, 1]]))).includes('A483'));
  });
});
