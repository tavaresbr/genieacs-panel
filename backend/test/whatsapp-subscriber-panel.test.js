import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';
import { buildDevice, startGenieAcsStub } from './helpers/genieacs-stub.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: SgpLink } = await import('../src/models/SgpLink.js');
const { default: TeiahService } = await import('../src/services/teiahService.js');
const { default: WaSubscriberPanelService } = await import('../src/services/waSubscriberPanelService.js');

const APP = 'painel';
const SGP_TOKEN = 'token-secreto-modulo';
const DEVICE_ID = 'modulo-ont-1';
const DOCUMENTO = '15752819000182';
const ATIVO = '256';
const SUSPENSO = '255';
const ASSINANTE = '5593981215425';
const DESCONHECIDO = '5511900000009';
const WAN_IP = '100.64.10.20';
const LINHA = '34191790010104351004791020150008699999999999';
const LINHA_T3 = '34191790010104351004791020150008699999990003';
const PIX_T3 = '00020126580014br.gov.bcb.pix0136provedor-t3-pix5204000053039865406119.505802BR6304ABCD';

let panelUrl;
let token;
let genie;
let sgpServer;
let accountId;
let sgpDown = false;
const sgpRequests = [];
const fios = {};

/** The two contracts the one subscriber holds, in SGP's own shape. */
const CONTRATOS = [
  {
    contratoId: SUSPENSO,
    razaoSocial: 'SINDICATO DOS VIGILANTES',
    cpfcnpj: DOCUMENTO,
    contratoStatusDisplay: 'Suspenso',
    bloqueado: true,
    planoInternet: 'FIBRA 300',
    endereco: 'AVENIDA CARLETO BEMERGY'
  },
  {
    contratoId: ATIVO,
    clienteId: 57,
    razaoSocial: 'SINDICATO DOS VIGILANTES',
    cpfcnpj: DOCUMENTO,
    contratoStatusDisplay: 'Ativo',
    bloqueado: false,
    planoInternet: 'FIBRA 500',
    endereco: 'AVENIDA CARLETO BEMERGY, 100'
  }
];

function startSgpStub() {
  sgpServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(raw || '{}'); } catch { payload = {}; }
      sgpRequests.push({ url: req.url, payload });
      const send = (data) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (sgpDown) return send({ status: 0, msg: 'Erro interno do servidor' });
      if (req.url.startsWith('/api/ura/consultacliente')) {
        if (payload.cpfcnpj === DOCUMENTO) return send({ status: 1, contratos: CONTRATOS });
        const one = CONTRATOS.filter((c) => c.contratoId === String(payload.contrato));
        return send(one.length ? { status: 1, contratos: one } : { status: 0, msg: 'Cliente não encontrado' });
      }
      if (req.url.startsWith('/api/ura/titulos')) {
        return send({
          status: 1,
          titulos: [
            { numerodocumento: 'T-0', valor: '99,90', vencimento: '2019-01-10', status: 'Cancelado' },
            { numerodocumento: 'T-2', valor: '99,90', vencimento: '2099-12-10', status: 'Em aberto' },
            { numerodocumento: 'T-1', valor: '99,90', vencimento: '2020-01-10', status: 'Em aberto', linhadigitavel: LINHA },
            // Uma fatura com tudo — boleto, PIX e linha — para o "Enviar na conversa".
            {
              numerodocumento: 'T-3',
              valor: '119,50',
              vencimento: '2020-03-10',
              status: 'Em aberto',
              linhadigitavel: LINHA_T3,
              pix: PIX_T3,
              link: 'https://sgp.provedor.test/boleto/T-3'
            }
          ]
        });
      }
      if (req.url.startsWith('/api/ura/liberacao')) {
        return send({ status: 1, msg: 'Liberado por 3 dias' });
      }
      return send({ status: 0, msg: 'Endpoint inexistente' });
    });
  });
  return new Promise((resolve) => {
    sgpServer.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${sgpServer.address().port}`));
  });
}

function ontComIp() {
  const device = buildDevice({ id: DEVICE_ID });
  const ppp = device.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANPPPConnection[1];
  ppp.ExternalIPAddress = { _value: WAN_IP, _writable: false };
  ppp.Password = { _value: 'senha-pppoe-secreta', _writable: true };
  return device;
}

async function fio(apelido, phone) {
  const conversa = await asTenant(() => WaConversation.ensure({
    accountId,
    externalThreadId: `${phone}@s.whatsapp.net`,
    waPhone: phone,
    waLid: null,
    pushName: apelido
  }));
  fios[apelido] = conversa.id;
}

const painel = (id, query = '') => call(
  `${panelUrl}/api/whatsapp/conversations/${id}/subscriber${query}`,
  { headers: authHeaders(token) }
);
const agir = (id, acao, body) => call(
  `${panelUrl}/api/whatsapp/conversations/${id}/subscriber/${acao}`,
  { method: 'POST', headers: authHeaders(token), body }
);
const liberacoes = () => sgpRequests.filter((r) => r.url.startsWith('/api/ura/liberacao'));

before(async () => {
  ({ panelUrl } = await startTestServers());
  genie = await startGenieAcsStub({ devices: [ontComIp()] });
  const sgpUrl = await startSgpStub();

  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;

  await call(`${panelUrl}/api/settings/genieAcsUrl`, {
    method: 'PUT',
    headers: authHeaders(token),
    body: { value: genie.url }
  });
  await call(`${panelUrl}/api/sgp/config`, {
    method: 'PUT',
    headers: authHeaders(token),
    body: { enabled: true, baseUrl: sgpUrl, app: APP, token: SGP_TOKEN, linkMode: 'manual' }
  });

  const account = await asTenant(() => WhatsAppAccount.create({
    name: 'painel-modulo',
    purpose: 'support',
    flavor: 'v2',
    base_url: 'https://evo.provedor.com.br',
    status: 'connected',
    is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia-modulo'),
    ...WhatsAppConfigService.encryptWebhookToken('segredo-webhook-modulo')
  }));
  accountId = account.id;

  await asTenant(() => SgpLink.upsert({
    device_id: DEVICE_ID,
    contract: ATIVO,
    client_name: 'SINDICATO DOS VIGILANTES',
    document: DOCUMENTO,
    state: 'active',
    link_mode: 'manual',
    phone_e164: ASSINANTE,
    last_synced_at: new Date()
  }));

  await fio('assinante', ASSINANTE);
  await fio('estranho', DESCONHECIDO);
});

after(async () => {
  await new Promise((resolve) => sgpServer.close(resolve));
  await genie.close();
  await stopTestServers();
});

beforeEach(() => {
  // As consultas ao SGP do painel ficam guardadas por 60 s: cada teste parte do zero.
  asTenant(() => WaSubscriberPanelService.forgetLookups());
  sgpDown = false;
  sgpRequests.length = 0;
});

describe('the SGP module beside a thread', () => {
  it('finds every contract of the subscriber and picks the active one', async () => {
    const { status, body } = await painel(fios.assinante);
    assert.equal(status, 200, JSON.stringify(body));
    const data = body.data;
    assert.equal(data.ready, true);
    assert.deepEqual(data.contracts.items.map((c) => c.contract).sort(), [SUSPENSO, ATIVO].sort());
    assert.equal(data.contracts.selected, ATIVO);
    assert.equal(data.contract.state, 'active');
    assert.equal(data.attendance.clientName, 'SINDICATO DOS VIGILANTES');
    assert.equal(data.attendance.matchedOn, 'sgp');
  });

  it('links to the client page in the SGP web app, and only from a client id SGP sent', async () => {
    const { body } = await painel(fios.assinante);
    assert.match(body.data.sgpUrl, /\/admin\/cliente\/57\/contratos\/$/);
    assert.ok(body.data.sgpUrl.startsWith('http://127.0.0.1:'));

    // The suspended contract comes without a client id: no link, no guess.
    const other = await painel(fios.assinante, `?contract=${SUSPENSO}`);
    assert.equal(other.body.data.sgpUrl, null);
  });

  it('reads the router address from the ONT, not from the ERP', async () => {
    const { body } = await painel(fios.assinante);
    assert.equal(body.data.router.available, true);
    assert.equal(body.data.router.deviceId, DEVICE_ID);
    assert.equal(body.data.router.ipAddress, WAN_IP);
    assert.equal(JSON.stringify(body).includes('senha-pppoe-secreta'), false, 'no PPPoE password leaves the server');
  });

  it('points at the oldest overdue invoice, and never at a cancelled one', async () => {
    const { body } = await painel(fios.assinante);
    assert.deepEqual(body.data.invoices.items.map((i) => i.id).sort(), ['T-1', 'T-2', 'T-3']);
    assert.equal(body.data.invoices.highlight, 'T-1');
  });

  it('takes the operator pick exactly, and has no router for a contract without an ONT', async () => {
    const { body } = await painel(fios.assinante, `?contract=${SUSPENSO}`);
    assert.equal(body.data.contracts.selected, SUSPENSO);
    assert.equal(body.data.contract.state, 'blocked');
    assert.equal(body.data.router.available, false);
    assert.equal(body.data.router.reason, 'unlinked');
  });

  it('cada contrato do cadastro leva o selo de faturas: abertas e vencidas', async () => {
    asTenant(() => WaSubscriberPanelService.forgetLookups());
    const { body } = await painel(fios.assinante);
    const items = body.data.contracts.items;
    assert.equal(items.length, 2);
    for (const item of items) {
      // O SGP deste teste devolve T-1/T-3 vencidas e T-2 a vencer; a cancelada não conta.
      assert.equal(item.openCount, 3, `contrato ${item.contract}`);
      assert.equal(item.overdueCount, 2, `contrato ${item.contract}`);
    }
  });

  it('o selo de um contrato que falha some sem derrubar o painel', async () => {
    asTenant(() => WaSubscriberPanelService.forgetLookups());
    const original = (await import('../src/services/sgpService.js')).default.listInvoices;
    const SgpService = (await import('../src/services/sgpService.js')).default;
    SgpService.listInvoices = async (filters) => {
      if (String(filters.contract) === SUSPENSO) throw new Error('boom');
      return original.call(SgpService, filters);
    };
    try {
      const { status, body } = await painel(fios.assinante);
      assert.equal(status, 200);
      const suspenso = body.data.contracts.items.find((c) => c.contract === SUSPENSO);
      const ativo = body.data.contracts.items.find((c) => c.contract === ATIVO);
      assert.equal(suspenso.openCount, undefined);
      assert.equal(ativo.openCount, 3);
    } finally {
      SgpService.listInvoices = original;
      asTenant(() => WaSubscriberPanelService.forgetLookups());
    }
  });

  it('mostra a cidade do contrato: do cadastro sincronizado quando o SGP manda o endereço em linha; sem nenhuma, null', async () => {
    const db = getDb();
    // O SGP deste teste manda o endereço só como texto: a cidade vem do cadastro sincronizado.
    await db('sgp_contacts').insert({
      tenant_id: 1, contract: ATIVO, client_name: 'SINDICATO DOS VIGILANTES', state: 'active',
      address_parts: JSON.stringify({ city: 'Santarém', state: 'PA', district: 'Centro' })
    });
    try {
      asTenant(() => WaSubscriberPanelService.forgetLookups());
      const { body } = await painel(fios.assinante);
      assert.equal(body.data.contracts.selected, ATIVO);
      assert.equal(body.data.contract.city, 'Santarém');
      assert.equal(body.data.contract.uf, 'PA');
    } finally {
      await db('sgp_contacts').where({ contract: ATIVO }).del();
    }
    asTenant(() => WaSubscriberPanelService.forgetLookups());
    const sem = await painel(fios.assinante, `?contract=${SUSPENSO}`);
    assert.equal(sem.body.data.contract.city, null);
    assert.equal(sem.body.data.contract.uf, null);
  });

  it('selects nothing for a contract that is not in the list, rather than guessing', async () => {
    const { body } = await painel(fios.assinante, '?contract=9999');
    assert.equal(body.data.contracts.selected, null);
    assert.equal(body.data.contracts.missing, true);
    assert.equal(body.data.contract, null);
  });

  it('falls back to the stored link while SGP is failing', async () => {
    sgpDown = true;
    asTenant(() => WaSubscriberPanelService.forgetLookups());
    const { status, body } = await painel(fios.assinante);
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.contracts.stale, true);
    assert.ok(body.data.contracts.error?.message);
    assert.deepEqual(body.data.contracts.items.map((c) => c.contract), [ATIVO]);
    assert.equal(body.data.router.ipAddress, WAN_IP, 'the router half does not depend on the ERP');
    assert.ok(body.data.invoices.error);
  });
});

describe('acting from the thread', () => {
  it('unlocks a contract the lookup found for this conversation', async () => {
    const { status, body } = await agir(fios.assinante, 'unlock', { contract: SUSPENSO });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.contract, SUSPENSO);
    assert.equal(String(liberacoes().at(-1).payload.contrato), SUSPENSO);
  });

  it('refuses a contract that belongs to somebody else, before calling SGP', async () => {
    const { status, body } = await agir(fios.assinante, 'unlock', { contract: '9999' });
    assert.equal(status, 409);
    assert.equal(body.code, 'contract_not_in_conversation');
    assert.equal(liberacoes().length, 0);
  });

  it('refuses to authorise from the stale link while SGP is failing', async () => {
    sgpDown = true;
    asTenant(() => WaSubscriberPanelService.forgetLookups());
    const { status } = await agir(fios.assinante, 'unlock', { contract: SUSPENSO });
    assert.notEqual(status, 200);
    assert.equal(liberacoes().length, 0);
  });

  it('gives an unknown number nothing to act on', async () => {
    const { body } = await painel(fios.estranho);
    assert.equal(body.data.contracts.searched, false);
    assert.equal(body.data.contract, null);

    const { status } = await agir(fios.estranho, 'unlock', { contract: ATIVO });
    assert.equal(status, 409);
    assert.equal(liberacoes().length, 0);
  });

  it('says whether the TeiaH address check can be offered for the lead', async () => {
    const sem = await painel(fios.estranho);
    assert.equal(sem.body.data.teiahReady, false);
    await asTenant(() => TeiahService.saveConfig({ enabled: true, baseUrl: 'http://127.0.0.1:9', apiKey: 'chave-do-painel' }));
    try {
      const com = await painel(fios.estranho);
      assert.equal(com.body.data.teiahReady, true);
    } finally {
      await asTenant(() => TeiahService.saveConfig({ enabled: false }));
    }
  });

  it('finds the contracts when the operator types a contract number instead of a document', async () => {
    const { status, body } = await painel(fios.estranho, '?document=255');
    assert.equal(status, 200, JSON.stringify(body));
    const numeros = body.data.contracts.items.map((c) => c.contract);
    assert.ok(numeros.includes(SUSPENSO), 'o contrato digitado');
    assert.ok(numeros.includes(ATIVO), 'e os outros do mesmo cliente');
    assert.equal(body.data.contracts.searched, true);

    // E um documento de 11 dígitos continua sendo documento.
    const porCpf = await painel(fios.estranho, `?document=${DOCUMENTO}`);
    assert.ok(porCpf.body.data.contracts.items.length >= 2);
  });

  it('binds an unknown number after the operator searches by document', async () => {
    const wrong = await agir(fios.estranho, 'bind', { contract: '9999', document: DOCUMENTO });
    assert.equal(wrong.status, 409);

    const { status, body } = await agir(fios.estranho, 'bind', { contract: ATIVO, document: DOCUMENTO });
    assert.equal(status, 200, JSON.stringify(body));
    const row = await getDb()('wa_conversations').where({ id: fios.estranho }).first();
    assert.equal(row.contract, ATIVO);
    assert.equal(row.device_id, DEVICE_ID);
    assert.equal(body.data.router.ipAddress, WAN_IP);
  });
});

describe('the second copy and the number, from the thread', () => {
  const segundaVia = (body) => agir(fios.assinante, 'second-copy', body);

  it('renders the oldest overdue invoice into the billing text, and sends nothing', async () => {
    const antes = await getDb()('wa_messages').count({ total: '*' }).first();
    const { status, body } = await segundaVia({
      contract: ATIVO,
      template: 'Olá {{nome}}, a fatura de {{valor}} venceu há {{dias_atraso}} dias. Linha: {{linha_digitavel}}'
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.invoiceId, 'T-1');
    assert.match(body.data.text, /SINDICATO DOS VIGILANTES/);
    assert.match(body.data.text, /R\$ 99,90/);
    assert.ok(body.data.text.includes(LINHA));
    const depois = await getDb()('wa_messages').count({ total: '*' }).first();
    assert.deepEqual(depois, antes, 'the text goes back to the composer, never to the outbox');
  });

  it('refuses the whole text when the template cites a field the invoice lacks', async () => {
    const { status, body } = await segundaVia({ contract: ATIVO, template: 'PIX: {{pix}}' });
    assert.equal(status, 409);
    assert.equal(body.code, 'template_incomplete');
  });

  it('refuses a contract that is not this conversation', async () => {
    const { status, body } = await segundaVia({ contract: '9999', template: 'Olá {{nome}}' });
    assert.equal(status, 409);
    assert.equal(body.code, 'contract_not_in_conversation');
  });

  it('saves the thread number as the contract manual phone', async () => {
    const { status, body } = await agir(fios.estranho, 'phone', { contract: ATIVO });
    assert.equal(status, 200, JSON.stringify(body));
    const [link] = await getDb()('sgp_links').where({ contract: ATIVO });
    assert.equal(link.phone_manual, DESCONHECIDO);
    assert.equal(body.data.attendance.matchedOn, 'manual');

    const outro = await agir(fios.estranho, 'phone', { contract: '9999' });
    assert.equal(outro.status, 409);
  });
});

describe('"Enviar na conversa": a fatura em mensagens separadas', () => {
  const enviar = (body) => agir(fios.assinante, 'invoice', body);
  const saidas = () => getDb()('wa_messages')
    .where({ conversation_id: fios.assinante, direction: 'out' })
    .orderBy('id');

  it('manda o resumo com o boleto, depois o PIX puro e a linha pura, em ordem', async () => {
    const antes = (await saidas()).length;
    const { status, body } = await enviar({ contract: ATIVO, invoiceId: 'T-3' });
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.data.messages.length, 3);
    const novas = (await saidas()).slice(antes);
    assert.equal(novas.length, 3);
    assert.match(novas[0].body, /R\$ 119,50/);
    assert.match(novas[0].body, /https:\/\/sgp\.provedor\.test\/boleto\/T-3/);
    assert.equal(novas[1].body, PIX_T3, 'o PIX vai sozinho, para copiar');
    assert.equal(novas[2].body, LINHA_T3, 'a linha vai sozinha, para copiar');
    for (const m of novas) {
      assert.equal(m.source, 'operator');
      assert.ok(m.sent_by, 'a mensagem não ficou com o operador');
    }
    const trilha = await getDb()('audit_log').where({ action: 'whatsapp.invoice_sent' }).orderBy('id', 'desc').first();
    assert.ok(trilha, 'o envio não foi para a trilha');
    assert.ok(!String(trilha.detail).includes(PIX_T3), 'o código de pagamento foi para a trilha');
  });

  it('sem PIX nem link, manda só o resumo e a linha', async () => {
    const antes = (await saidas()).length;
    const { status, body } = await enviar({ contract: ATIVO, invoiceId: 'T-1' });
    assert.equal(status, 201, JSON.stringify(body));
    const novas = (await saidas()).slice(antes);
    assert.equal(novas.length, 2);
    assert.equal(novas[1].body, LINHA);
  });

  it('uma fatura que não está em aberto neste contrato não sai', async () => {
    const antes = (await saidas()).length;
    const { status, body } = await enviar({ contract: ATIVO, invoiceId: 'T-0' });
    assert.equal(status, 404);
    assert.equal(body.code, 'invoice_not_found');
    assert.equal((await saidas()).length, antes);
  });

  it('um contrato que não é desta conversa não sai', async () => {
    const antes = (await saidas()).length;
    const { status, body } = await enviar({ contract: '9999', invoiceId: 'T-3' });
    assert.equal(status, 409);
    assert.equal(body.code, 'contract_not_in_conversation');
    assert.equal((await saidas()).length, antes);
  });
});

describe('o painel abre depressa: cache curto, etapas medidas e roteador enxuto', () => {
  const chamadasAoSgp = () => sgpRequests.filter((r) => /\/(consultacliente|titulos|cliente)/.test(r.url) || true).length;

  it('a resposta traz o tempo de cada etapa, sem dado do cliente', async () => {
    const { status, body } = await painel(fios.assinante);
    assert.equal(status, 200, JSON.stringify(body));
    const t = body.data.timings;
    assert.ok(t && Number.isFinite(t.total) && t.total >= 0);
    for (const value of Object.values(t)) assert.equal(typeof value, 'number');
    assert.ok(!JSON.stringify(t).match(/[A-Za-z]{4,}\s[A-Za-z]{4,}/), 'só nomes de etapa e milissegundos');
  });

  it('abrir de novo dentro de 60 s não repete as idas ao SGP; uma ação esquece o que estava guardado', async () => {
    await painel(fios.assinante);
    const antes = chamadasAoSgp();
    await painel(fios.assinante);
    assert.equal(chamadasAoSgp(), antes, 'a segunda abertura saiu do cache');
    asTenant(() => WaSubscriberPanelService.forgetLookups());
    await painel(fios.assinante);
    assert.ok(chamadasAoSgp() > antes, 'depois de esquecer, vai ao SGP de novo');
  });

  it('o roteador do módulo pede uma projeção enxuta (sem as redes Wi-Fi nem a lista de aparelhos)', async () => {
    const { default: DeviceService } = await import('../src/services/deviceService.js');
    const original = DeviceService.fetchFromGenieAcs;
    const projecoes = [];
    DeviceService.fetchFromGenieAcs = async function capturar(path, params) {
      projecoes.push(String(params?.projection ?? ''));
      return original.call(this, path, params);
    };
    try {
      asTenant(() => WaSubscriberPanelService.forgetLookups());
      const { status, body } = await painel(fios.assinante);
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.data.router.available, true);
      assert.equal(body.data.router.ipAddress, WAN_IP);
    } finally {
      DeviceService.fetchFromGenieAcs = original;
    }
    const doOverview = projecoes.filter((p) => p.includes('_lastInform'));
    assert.ok(doOverview.length >= 1);
    for (const projecao of doOverview) {
      assert.ok(!projecao.includes('Hosts.Host'), 'sem a lista de aparelhos da casa');
      assert.ok(!projecao.includes('WLANConfiguration'), 'sem as redes Wi-Fi');
    }
  });
});

