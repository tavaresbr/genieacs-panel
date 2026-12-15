import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * O modo túnel com a lista de redes da plataforma.
 *
 * Sem ela, `ownership = 'own'` + túnel deixava o administrador do provedor
 * gravar qualquer endereço de rede privada (a ponte do Docker, um vizinho de
 * VPC, o túnel de outro provedor) e usar o painel como proxy. Aqui:
 * - `GENIEACS_TUNNEL_ALLOWED_CIDRS` limita o túnel na gravação E na requisição,
 *   sobre o endereço resolvido (um DNS que muda depois da gravação não passa);
 * - o endereço do próprio servidor e as pontes de contêiner são sempre
 *   recusados no túnel, com ou sem lista;
 * - sem a variável, o comportamento de hoje continua.
 */
process.env.EDITION = 'saas';
delete process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS;

const {
  authHeaders, call, defaultTenantId, getDb, runInTenant, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { default: GenieAcsEgress } = await import('../src/services/genieacsEgress.js');
const { PinnedTransport } = await import('../src/utils/net/pinnedFetch.js');
const { default: GenieAcsConnection } = await import('../src/models/GenieAcsConnection.js');
const { connectorFor } = await import('../src/services/genieacs/connector.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { parseCidrList, addressInCidrs, ownHostAddressReason, tunnelAllowedCidrs } = await import('../src/utils/net/tunnelPolicy.js');
const { networkInterfaces } = await import('node:os');

const OWNER = { username: 'plataforma', password: 'plataforma-senha-1', email: 'plataforma@exemplo.test' };
const ACS = 'http://acs.cliente.invalid:7557';
const realLookup = GenieAcsEgress.lookup;
const realRequest = PinnedTransport.request;

let panelUrl;
let alfa;
let token;
let chamadas = [];

const api = (path, options = {}) => call(`${panelUrl}/api${path}`, {
  ...options,
  headers: { ...authHeaders(token), ...(options.headers || {}) }
});
const responderCom = (endereco) => {
  GenieAcsEgress.lookup = async () => [{ address: endereco, family: endereco.includes(':') ? 6 : 4 }];
};
const pedir = () => runInTenant(alfa, async () => (await connectorFor()).request('devices', { unscoped: true }));
const gravar = (value) => api('/settings/genieAcsUrl', { method: 'PUT', body: { value } });

before(async () => {
  ({ panelUrl } = await startTestServers());
  alfa = await defaultTenantId();
  const setup = await call(`${panelUrl}/api/auth/setup`, { method: 'POST', body: OWNER });
  assert.equal(setup.status, 201, JSON.stringify(setup.body));
  token = setup.body.data.token;
  const userId = setup.body.data.user.id;
  if (!(await getDb()('platform_admins').where({ user_id: userId }).first())) {
    await getDb()('platform_admins').insert({ user_id: userId });
  }
  await runInTenant(alfa, () => Setting.upsert('genieAcsUrl', ACS));
  await runInTenant(alfa, () => GenieAcsConnection.setOwnership('own'));
  await runInTenant(alfa, () => GenieAcsConnection.setMode('tunnel'));
  PinnedTransport.request = async (opcoes) => {
    chamadas.push(opcoes.addresses.map((a) => a.address));
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
});

after(async () => {
  GenieAcsEgress.lookup = realLookup;
  PinnedTransport.request = realRequest;
  delete process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS;
  await stopTestServers();
});

afterEach(() => {
  chamadas = [];
  GenieAcsEgress.lookup = realLookup;
  delete process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS;
});

describe('a lista de redes', () => {
  it('lê CIDRs v4 e v6, endereço solto e separa o que não é rede', () => {
    const lista = parseCidrList('10.20.0.0/16, fd00:1::/48 ,192.168.7.9, lixo, 10.0.0.0/99');
    assert.equal(lista.invalid.length, 2);
    assert.equal(addressInCidrs('10.20.255.1', lista.entries), true);
    assert.equal(addressInCidrs('10.21.0.1', lista.entries), false);
    assert.equal(addressInCidrs('fd00:1:0:5::1', lista.entries), true);
    assert.equal(addressInCidrs('fd00:2::1', lista.entries), false);
    assert.equal(addressInCidrs('192.168.7.9', lista.entries), true);
    assert.equal(addressInCidrs('192.168.7.10', lista.entries), false);
    // IPv4 embutido em IPv6 vale pelo v4
    assert.equal(addressInCidrs('::ffff:10.20.1.1', lista.entries), true);
  });

  it('variável ausente é "sem lista"; variável só com lixo é lista vazia (nada passa)', () => {
    assert.equal(tunnelAllowedCidrs(), null);
    process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS = '   ';
    assert.equal(tunnelAllowedCidrs(), null);
    process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS = 'lixo';
    assert.deepEqual(tunnelAllowedCidrs(), []);
  });
});

describe('o endereço do próprio servidor', () => {
  const interfaces = {
    lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true, cidr: '127.0.0.1/8' }],
    eth0: [{ address: '172.18.0.5', netmask: '255.255.0.0', family: 'IPv4', internal: false, cidr: '172.18.0.5/16' }],
    docker0: [{ address: '172.17.0.1', netmask: '255.255.0.0', family: 'IPv4', internal: false, cidr: '172.17.0.1/16' }],
    'br-1a2b3c': [{ address: '172.19.0.1', netmask: '255.255.0.0', family: 'IPv4', internal: false, cidr: '172.19.0.1/16' }],
    wg0: [{ address: '10.8.0.1', netmask: '255.255.255.0', family: 'IPv4', internal: false, cidr: '10.8.0.1/24' }]
  };

  it('recusa o IP de qualquer interface e a faixa das pontes de contêiner', () => {
    assert.ok(ownHostAddressReason('172.18.0.5', interfaces), 'IP do próprio eth0');
    assert.ok(ownHostAddressReason('10.8.0.1', interfaces), 'IP do próprio wg0');
    assert.ok(ownHostAddressReason('172.17.0.7', interfaces), 'vizinho na docker0');
    assert.ok(ownHostAddressReason('172.19.4.4', interfaces), 'vizinho numa br-*');
  });

  it('não recusa o resto da faixa do túnel', () => {
    assert.equal(ownHostAddressReason('10.8.0.2', interfaces), null);
    assert.equal(ownHostAddressReason('10.1.2.3', interfaces), null);
  });
});

describe('na requisição, sobre o endereço resolvido', () => {
  it('sem a variável, a rede privada passa como sempre', async () => {
    responderCom('10.1.2.3');
    assert.equal((await pedir()).status, 200);
    assert.deepEqual(chamadas, [['10.1.2.3']]);
  });

  it('com a variável, só passa o que está na lista — mesmo se o DNS mudar depois da gravação', async () => {
    process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS = '10.20.0.0/16';
    responderCom('10.20.1.1');
    assert.equal((await pedir()).status, 200);
    for (const fora of ['10.1.2.3', '172.17.0.2', '192.168.0.10', '100.64.0.1', 'fd00::1']) {
      responderCom(fora);
      await assert.rejects(pedir(), /allowed for tunnel mode|cannot be reached/, fora);
    }
    assert.deepEqual(chamadas, [['10.20.1.1']], 'abriu socket fora da lista');
  });

  it('endereço público não é o que a lista guarda: continua como no modo direto', async () => {
    process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS = '10.20.0.0/16';
    responderCom('203.0.113.9');
    assert.equal((await pedir()).status, 200);
  });

  it('lista só com lixo recusa toda rede privada (falha fechada)', async () => {
    process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS = 'lixo';
    responderCom('10.20.1.1');
    await assert.rejects(pedir(), /allowed for tunnel mode/);
  });

  it('o IP do próprio servidor é recusado até sem lista', async () => {
    const proprio = Object.values(networkInterfaces()).flat()
      .find((i) => i && !i.internal && i.family === 'IPv4' && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(i.address));
    if (!proprio) return; // a máquina de teste não tem IP privado próprio
    responderCom(proprio.address);
    await assert.rejects(pedir(), /this host|cannot be reached/);
    assert.deepEqual(chamadas, []);
  });
});

describe('na gravação do endereço pelo provedor', () => {
  it('sem a variável, grava a rede privada como sempre, mas nunca loopback', async () => {
    assert.equal((await gravar('http://10.1.2.3:7557')).status, 200);
    const loop = await gravar('http://127.0.0.1:7557');
    assert.equal(loop.status, 400, JSON.stringify(loop.body));
  });

  it('com a variável, recusa o endereço fora da lista e grava o de dentro', async () => {
    process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS = '10.20.0.0/16';
    const fora = await gravar('http://172.17.0.2:7557');
    assert.equal(fora.status, 400, JSON.stringify(fora.body));
    const dentro = await gravar('http://10.20.3.4:7557');
    assert.equal(dentro.status, 200, JSON.stringify(dentro.body));
  });

  it('o nome que resolve para fora da lista é recusado na gravação', async () => {
    process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS = '10.20.0.0/16';
    responderCom('172.17.0.2');
    const { status } = await gravar('http://acs.cliente.invalid:7557');
    assert.equal(status, 400);
  });

  it('fora do túnel a gravação não muda', async () => {
    process.env.GENIEACS_TUNNEL_ALLOWED_CIDRS = '10.20.0.0/16';
    await runInTenant(alfa, () => GenieAcsConnection.setMode('direct'));
    try {
      assert.equal((await gravar('http://172.17.0.2:7557')).status, 200);
    } finally {
      await runInTenant(alfa, () => GenieAcsConnection.setMode('tunnel'));
    }
  });
});
