import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, insertReturningId, startTestServers, stopTestServers } from './helpers/harness.js';

/**
 * A queda em massa vista pelo lado do CLIENTE: o alerta `mass_outage` abre um
 * incidente com os aparelhos atingidos, o operador avisa, o bot responde a
 * quem pergunta, e o "normalizado" sai só para quem foi avisado.
 *
 * A telemetria é de mentira, como em `whatsapp-alerts.test.js`: o que está em
 * prova é o incidente, não o leitor do GenieACS.
 */
const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaAlertService } = await import('../src/services/waAlertService.js');
const { default: WaBotService } = await import('../src/services/waBotService.js');
const { default: WaOptOut } = await import('../src/models/WaOptOut.js');
const { default: DeviceService } = await import('../src/services/deviceService.js');
const { default: OutageIncidentService } = await import('../src/services/outageIncidentService.js');
const { conditionKey } = await import('../src/services/alertConditionKey.js');

const scan = () => asTenant(() => WaAlertService.scan({ now: Date.now() }));

const TELEFONE = {
  1: '5593981120001',
  2: '5593981120002',
  // O 3 é o mesmo contrato e o mesmo telefone do 2: um aviso só.
  3: '5593981120002',
  4: '5593981120004'
  // O 5 não tem telefone.
};
const OPT_OUT = TELEFONE[4];

let panelUrl;
let token;
let supportAccountId;
let fleet = [];
let identities = [];
let realDashboardDevices;
let realIdentityDevices;

const minutosAtras = (m) => new Date(Date.now() - m * 60_000).toISOString();
const device = (id, minutos) => ({ _id: id, rxpower: -20, temperature: 45, _lastInform: minutosAtras(minutos) });

async function saidaPara(phone) {
  return getDb()('wa_messages')
    .join('wa_conversations', 'wa_conversations.id', 'wa_messages.conversation_id')
    .where('wa_conversations.wa_phone_e164', phone)
    .where('wa_messages.direction', 'out')
    .orderBy('wa_messages.id')
    .select('wa_messages.body', 'wa_conversations.account_id');
}

function queda({ caidas = 5 } = {}) {
  identities = [1, 2, 3, 4, 5, 6].map((n) => ({ _id: `dev-${n}`, pppoe: `cliente${n}` }));
  fleet = identities.map((item, i) => device(item._id, i < caidas ? 45 : 1));
}

function normal() {
  fleet = identities.map((item) => device(item._id, 1));
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  realDashboardDevices = DeviceService.getDashboardDevices;
  realIdentityDevices = DeviceService.getCustomerIdentityDevices;
  DeviceService.getDashboardDevices = async () => fleet;
  DeviceService.getCustomerIdentityDevices = async () => identities;

  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;

  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true,
    webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook'
  }));
  await asTenant(() => WhatsAppAccount.create({
    name: 'painel-alertas', purpose: 'alerts', flavor: 'v2', base_url: 'https://evo.provedor.test',
    status: 'connected', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('t-alertas'),
    ...WhatsAppConfigService.encryptWebhookToken('w-alertas')
  }));
  const suporte = await asTenant(() => WhatsAppAccount.create({
    name: 'painel-suporte', purpose: 'support', flavor: 'v2', base_url: 'https://evo.provedor.test',
    status: 'connected', is_default: false,
    ...WhatsAppConfigService.encryptInstanceToken('t-suporte'),
    ...WhatsAppConfigService.encryptWebhookToken('w-suporte')
  }));
  supportAccountId = suporte.id;

  await asTenant(() => WaAlertService.saveSettings({
    enabled: true,
    recipients: ['5593981119000'],
    rules: {
      ont_offline: { enabled: true, threshold: 30, cooldownMinutes: 60 },
      mass_outage: { enabled: true, threshold: 5, cooldownMinutes: 60 },
      rx_power_low: { enabled: false },
      temperature_high: { enabled: false }
    }
  }));

  await insertReturningId('mapping_nodes', { node_id: 'ODP-1', type: 'odp', name: 'ODP Centro', latitude: -3.1, longitude: -60 });
  await insertReturningId('mapping_nodes', { node_id: 'ODP-2', type: 'odp', name: 'ODP Bairro', latitude: -3.2, longitude: -60 });
  for (let n = 1; n <= 6; n += 1) {
    await insertReturningId('mapping_nodes', {
      node_id: `ONT-${n}`, type: 'ont', name: `Assinante ${n}`, latitude: -3.1, longitude: -60, pppoe: `cliente${n}`
    });
    await getDb()('mapping_edges').insert({ edge_id: `E-${n}`, source: `ONT-${n}`, target: n === 6 ? 'ODP-2' : 'ODP-1', fiber_type: 'drop' });
    await insertReturningId('sgp_links', {
      device_id: `dev-${n}`,
      contract: n === 3 ? '802' : `80${n}`,
      client_name: `Cliente ${n}`,
      login: `cliente${n}`,
      state: 'active',
      link_mode: 'manual',
      phone_e164: TELEFONE[n] ?? null
    });
  }
  await asTenant(() => WaOptOut.record({ waPhone: OPT_OUT, origin: 'operator', reasonText: 'teste' }));
});

after(async () => {
  DeviceService.getDashboardDevices = realDashboardDevices;
  DeviceService.getCustomerIdentityDevices = realIdentityDevices;
  WaAlertService.stop();
  await stopTestServers();
});

beforeEach(async () => {
  await getDb()('wa_messages').del();
  await getDb()('wa_alert_state').del();
  await getDb()('outage_incident_devices').del();
  await getDb()('outage_incidents').del();
  WaAlertService.settingsCache.clear();
});

const listar = async () => (await call(`${panelUrl}/api/whatsapp/outages`, { headers: authHeaders(token) })).body.data.incidents;

describe('o incidente de queda em massa', () => {
  it('abre um incidente com os aparelhos atingidos, sem duplicar na varredura seguinte', async () => {
    queda();
    await scan();
    await scan();
    const incidentes = await listar();
    assert.equal(incidentes.length, 1);
    assert.equal(incidentes[0].nodeName, 'ODP Centro');
    assert.equal(incidentes[0].status, 'open');
    assert.equal(incidentes[0].affected, 5);
    // 1, 2 (=3) e 4: três telefones; o 5 não tem.
    assert.equal(incidentes[0].withPhone, 3);
  });

  it('avisa um telefone por cliente, pula o opt-out, leva a previsão e não repete', async () => {
    queda();
    await scan();
    const [incidente] = await listar();
    const aviso = await call(`${panelUrl}/api/whatsapp/outages/${incidente.id}/notify`, {
      method: 'POST', headers: authHeaders(token), body: { eta: 'hoje às 18h' }
    });
    assert.equal(aviso.status, 200, JSON.stringify(aviso.body));
    assert.equal(aviso.body.data.sent, 2);
    assert.equal(aviso.body.data.skippedOptOut, 1);

    const [msg1] = await saidaPara(TELEFONE[1]);
    assert.match(msg1.body, /ODP Centro/);
    assert.match(msg1.body, /hoje às 18h/);
    assert.equal(msg1.account_id, supportAccountId, 'o aviso ao cliente saiu pelo número de alertas');
    assert.equal((await saidaPara(TELEFONE[2])).length, 1, 'mesmo telefone, dois aparelhos: um aviso');
    assert.equal((await saidaPara(OPT_OUT)).length, 0);

    const repetido = await call(`${panelUrl}/api/whatsapp/outages/${incidente.id}/notify`, {
      method: 'POST', headers: authHeaders(token), body: {}
    });
    assert.equal(repetido.body.data.sent, 0);

    const trilha = await getDb()('audit_log').where({ action: 'outage.notified' }).orderBy('id', 'desc').first();
    assert.ok(trilha, 'o aviso não foi para a trilha');
  });

  it('dois cliques ao mesmo tempo em "Avisar" e em "Resolver" não mandam nada em dobro', async () => {
    queda();
    await scan();
    const [incidente] = await listar();
    const avisar = () => call(`${panelUrl}/api/whatsapp/outages/${incidente.id}/notify`, { method: 'POST', headers: authHeaders(token), body: {} });
    const [a, b] = await Promise.all([avisar(), avisar()]);
    assert.equal(a.body.data.sent + b.body.data.sent, 2, 'os dois telefones recebem uma vez, somando os dois pedidos');
    assert.equal((await saidaPara(TELEFONE[1])).length, 1);
    assert.equal((await saidaPara(TELEFONE[2])).length, 1);

    const resolver = () => call(`${panelUrl}/api/whatsapp/outages/${incidente.id}/resolve`, { method: 'POST', headers: authHeaders(token), body: {} });
    await Promise.all([resolver(), resolver()]);
    assert.equal((await saidaPara(TELEFONE[1])).length, 2, 'o "normalizado" sai uma vez só');
    const trilha = await getDb()('audit_log').where({ action: 'outage.resolved' });
    assert.ok(trilha.length >= 1, 'resolver entra na trilha');
  });

  it('o Telegram dos clientes avisa além do WhatsApp, só a quem vinculou, e o "normalizado" só a quem recebeu', async () => {
    const { default: TelegramCustomerBot } = await import('../src/models/TelegramCustomerBot.js');
    const { default: TelegramConversation } = await import('../src/models/TelegramConversation.js');
    const { encryptBotToken } = await import('../src/services/telegramCustomerBotService.js');
    for (const tabela of ['telegram_notices', 'telegram_messages', 'telegram_conversations', 'telegram_customer_bots']) {
      await getDb()(tabela).del();
    }
    const bot = await asTenant(() => TelegramCustomerBot.create({
      bot_username: 'provedor_bot', token: encryptBotToken('555666777:AAHcliente-token-do-bot-de-clientes-bem-longo'), enabled: true
    }));
    const vincula = (chatId, contract) => asTenant(async () => {
      const c = await TelegramConversation.ensure({ botRowId: bot.id, chatId });
      return TelegramConversation.update(c.id, { contract });
    });
    const afetado = await vincula('7001', '801');
    await vincula('7002', '805'); // o contrato 5 está na queda, mas sem telefone: o Telegram ainda avisa
    await vincula('7003', '806'); // o contrato 6 não está na queda
    queda();
    await scan();
    const [incidente] = await listar();
    const aviso = await call(`${panelUrl}/api/whatsapp/outages/${incidente.id}/notify`, {
      method: 'POST', headers: authHeaders(token), body: { eta: 'hoje às 18h' }
    });
    // O WhatsApp saiu exatamente como antes.
    assert.equal(aviso.body.data.sent, 2);
    assert.equal(aviso.body.data.skippedOptOut, 1);
    const doTelegram = await getDb()('telegram_messages').where({ source: 'notice' }).orderBy('id');
    assert.deepEqual(doTelegram.map((m) => m.conversation_id).sort(), (await getDb()('telegram_conversations').whereIn('contract', ['801', '805']).select('id')).map((c) => c.id).sort());
    assert.match(doTelegram[0].body, /ODP Centro/);
    assert.ok(doTelegram.some((m) => m.conversation_id === afetado.id));

    // "Avisar de novo" não repete no Telegram.
    await call(`${panelUrl}/api/whatsapp/outages/${incidente.id}/notify`, { method: 'POST', headers: authHeaders(token), body: {} });
    assert.equal((await getDb()('telegram_messages').where({ source: 'notice' })).length, 2);

    const fim = await call(`${panelUrl}/api/whatsapp/outages/${incidente.id}/resolve`, { method: 'POST', headers: authHeaders(token), body: {} });
    assert.equal(fim.status, 200, JSON.stringify(fim.body));
    const apos = await getDb()('telegram_messages').where({ source: 'notice' }).orderBy('id');
    assert.equal(apos.length, 4, 'o "normalizado" deveria ir às duas conversas avisadas');
    const fechamentos = apos.slice(2);
    assert.deepEqual(fechamentos.map((m) => m.conversation_id).sort(), doTelegram.map((m) => m.conversation_id).sort());
    assert.ok(fechamentos.every((m) => m.body && m.body !== doTelegram[0].body), 'o fechamento deve ser outro texto, não o aviso de novo');
    const naoAvisada = await getDb()('telegram_conversations').where({ contract: '806' }).first();
    assert.equal((await getDb()('telegram_messages').where({ conversation_id: naoAvisada.id })).length, 0, 'quem não estava na queda foi avisado');
    for (const tabela of ['telegram_notices', 'telegram_messages', 'telegram_conversations', 'telegram_customer_bots']) {
      await getDb()(tabela).del();
    }
  });

  it('o bot responde a queda a quem pergunta "sem internet"', async () => {
    queda();
    await scan();
    const conversa = await asTenant(async () => {
      const { default: WaConversation } = await import('../src/models/WaConversation.js');
      return WaConversation.ensure({
        accountId: supportAccountId,
        externalThreadId: `${TELEFONE[1]}@s.whatsapp.net`,
        waPhone: TELEFONE[1],
        waLid: null,
        pushName: 'Cliente 1'
      });
    });
    const resultado = await asTenant(() => WaBotService.responder({
      conversation: conversa, messageId: null, body: 'estou sem internet', direction: 'in'
    }));
    assert.equal(resultado.replied, true, JSON.stringify(resultado));
    const [resposta] = await saidaPara(TELEFONE[1]);
    assert.match(resposta.body, /interrupção no serviço na sua região \(ODP Centro\)/);
  });

  it('quando volta, fecha o incidente e manda o "normalizado" só a quem foi avisado', async () => {
    queda();
    await scan();
    const [incidente] = await listar();
    await call(`${panelUrl}/api/whatsapp/outages/${incidente.id}/notify`, {
      method: 'POST', headers: authHeaders(token), body: {}
    });
    await getDb()('wa_messages').del();

    normal();
    await scan();
    const [fechado] = await listar();
    assert.equal(fechado.status, 'resolved');
    assert.ok(fechado.recoverySentAt);
    const [volta] = await saidaPara(TELEFONE[1]);
    assert.match(volta.body, /normalizado/);
    assert.equal((await saidaPara(OPT_OUT)).length, 0);
  });

  it('sem aviso enviado, a volta fecha em silêncio', async () => {
    queda();
    await scan();
    normal();
    await scan();
    const [fechado] = await listar();
    assert.equal(fechado.status, 'resolved');
    const paraClientes = await getDb()('wa_messages')
      .where({ direction: 'out' })
      .whereIn('conversation_id', getDb()('wa_conversations').select('id').where({ account_id: supportAccountId }));
    assert.equal(paraClientes.length, 0);
  });

  it('caixa que entra em manutenção (condição desconhecida) mantém o incidente aberto, sem "normalizado"', async () => {
    queda();
    await scan();
    const [aberto] = await listar();
    assert.equal(aberto.status, 'open');
    // A chave tem de ser a mesma que a varredura monta; com outro formato o
    // incidente em manutenção era lido como resolvido.
    await asTenant(() => OutageIncidentService.syncFromScan({
      firing: new Map(),
      unknown: new Set([conditionKey('mass_outage', 'ODP-1')])
    }));
    const [depois] = await listar();
    assert.equal(depois.status, 'open');

    await asTenant(() => OutageIncidentService.syncFromScan({ firing: new Map(), unknown: new Set() }));
    const [fechado] = await listar();
    assert.equal(fechado.status, 'resolved');
  });

  it('sem nenhum canal de aviso pronto o incidente abre do mesmo jeito (e nada é anunciado)', async () => {
    // O número de alertas sai do ar: ninguém recebe aviso, mas a queda existe e o
    // operador precisa vê-la no quadro para avisar os clientes.
    const contas = await getDb()('whatsapp_accounts').select('id', 'status');
    await getDb()('whatsapp_accounts').update({ status: 'disconnected' });
    try {
      queda();
      const resumo = await scan();
      assert.ok(resumo.skipped, 'a tela continua dizendo por que ninguém foi avisado');
      assert.equal(resumo.notified, 0);
      const incidentes = await listar();
      assert.equal(incidentes.length, 1);
      assert.equal(incidentes[0].status, 'open');
      assert.equal(Number((await getDb()('wa_alert_state').count({ n: '*' }).first()).n), 0, 'nada gravado como anunciado');
      normal();
      await scan();
      assert.equal((await listar())[0].status, 'resolved');
    } finally {
      for (const conta of contas) await getDb()('whatsapp_accounts').where({ id: conta.id }).update({ status: conta.status });
    }
  });

  it('um id que não existe responde 404', async () => {
    const { status } = await call(`${panelUrl}/api/whatsapp/outages/999999`, { headers: authHeaders(token) });
    assert.equal(status, 404);
  });
});

describe('os filtros do quadro', () => {
  const nos = (incidentes) => incidentes.map((i) => i.nodeName);
  const filtrar = async (query) => (await call(`${panelUrl}/api/whatsapp/outages${query}`, { headers: authHeaders(token) })).body.data.incidents;
  // Em segundos inteiros: o TIMESTAMP do MySQL não guarda milissegundos.
  const horasAtras = (h) => new Date(Math.floor((Date.now() - h * 3600_000) / 1000) * 1000);

  beforeEach(async () => {
    const incidente = (node, { aberto = false, horas, avisado = false }) => ({
      tenant_id: 1,
      node_id: node.toLowerCase().replace(/\s+/g, '-'),
      node_name: node,
      status: aberto ? 'open' : 'resolved',
      started_at: horasAtras(horas + 1),
      resolved_at: aberto ? null : horasAtras(horas),
      notice_sent_at: avisado ? horasAtras(horas + 0.5) : null
    });
    await getDb()('outage_incidents').insert([
      incidente('CTO-12 Centro', { aberto: true, horas: 1 }),
      incidente('CTO-30', { horas: 2, avisado: true }),
      incidente('CTO-12 Bairro', { horas: 72 }),
      incidente('CTO-99', { horas: 24 * 40 })
    ]);
  });

  it('sem filtro, os abertos e os resolvidos nas últimas 24 h', async () => {
    assert.deepEqual(nos(await filtrar('')), ['CTO-12 Centro', 'CTO-30']);
  });

  it('o período olha mais para trás, e o aberto aparece em qualquer período', async () => {
    assert.deepEqual(nos(await filtrar('?days=7')), ['CTO-12 Centro', 'CTO-30', 'CTO-12 Bairro']);
    assert.deepEqual(nos(await filtrar('?days=90')), ['CTO-12 Centro', 'CTO-30', 'CTO-12 Bairro', 'CTO-99']);
    assert.deepEqual(nos(await filtrar('?days=999')), ['CTO-12 Centro', 'CTO-30'], 'período fora da lista vale 24 h');
  });

  it('a situação separa em andamento e normalizadas', async () => {
    assert.deepEqual(nos(await filtrar('?status=open&days=90')), ['CTO-12 Centro']);
    assert.deepEqual(nos(await filtrar('?status=resolved&days=7')), ['CTO-30', 'CTO-12 Bairro']);
  });

  it('procura pelo ponto do mapa, sem diferenciar maiúsculas', async () => {
    assert.deepEqual(nos(await filtrar('?search=cto-12&days=90')), ['CTO-12 Centro', 'CTO-12 Bairro']);
    assert.deepEqual(await filtrar('?search=%25&days=90'), [], 'um termo só de curinga não acha nada');
  });

  it('separa as que ainda não tiveram aviso', async () => {
    assert.deepEqual(nos(await filtrar('?notified=pending&days=90')), ['CTO-12 Centro', 'CTO-12 Bairro', 'CTO-99']);
    assert.deepEqual(nos(await filtrar('?notified=sent&days=90')), ['CTO-30']);
  });
});
