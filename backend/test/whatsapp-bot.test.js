import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  asTenant,
  authHeaders,
  call,
  getDb,
  insertReturningId,
  startTestServers,
  stopTestServers,
  waInboundIdle
} from './helpers/harness.js';
import { buildDevice, startGenieAcsStub } from './helpers/genieacs-stub.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaBotService } = await import('../src/services/waBotService.js');
const { RETRY_ECHO_MARK, UNCONFIRMED_MARK } = await import('../src/services/waSendFailure.js');
const { default: WaBotConfigService } = await import('../src/services/waBotConfigService.js');
const { default: WaSubscriberPanelService } = await import('../src/services/waSubscriberPanelService.js');
const { INTENT_GROUP } = await import('../src/services/waTagService.js');
const { faturaParaPedido } = await import('../src/utils/wa/waCobranca.js');
const { tinsert } = await import('../src/config/database.js');

const INSTANCE = 'painel-bot';
const INSTANCE_TOKEN = 'token-instancia-bot';
const WEBHOOK_TOKEN = 'segredo-webhook-bot';
const APP = 'painel';
const SGP_TOKEN = 'token-secreto-bot';

const DEVICE_ID = 'bot-device-1';
const CONTRACT = '4321';
const PORTAL_BASE = 'https://painel.provedor.example';

/** The subscriber's number, and a number the panel has never seen. */
const ASSINANTE = '5593981110001';
const DESCONHECIDO = '5593981119999';

/**
 * The WiFi passphrase the stub ONT holds. It exists for exactly one assertion:
 * that no bot answer ever contains it. If this string ever shows up in an
 * outbound body, the bot has become a second, weaker door into the portal.
 */
const SENHA_WIFI = 'senha-secreta-do-wifi-99';

/** The optical reading `whatsapp.bot.signalOk` is built around. */
const RX_POWER = -22.4;

const LINHA_DIGITAVEL = '34191790010104351004791020150008699999999999';
const PIX = '00020126580014BR.GOV.BCB.PIX0136bot-teste-chave-pix5204000053039865802BR';
const LINK_BOLETO = 'https://provedor.example/boleto/900123/';
const TEM_LINK_BOLETO = /https:\/\/provedor\.example\/boleto\/900123\//;

/**
 * Etapa 2: o número que o cadastro não conhece se identifica pelo CPF/CNPJ.
 * Três CPFs válidos — um com um contrato (suspenso), um com dois, um sem
 * cadastro — e o que o SGP de mentira recebeu, para provar o que NÃO foi
 * consultado.
 */
const DOC_UM = '52998224725';
const DOC_DOIS = '11144477735';
const DOC_NENHUM = '93541134780';
const CONTRATOS_SGP = [
  { contratoId: '7001', cpfcnpj: DOC_UM, razaoSocial: 'Maria Souza', contratoStatusDisplay: 'Suspenso', bloqueado: true, endereco: 'Rua A, 10' },
  { contratoId: '7101', cpfcnpj: DOC_DOIS, razaoSocial: 'Pedro Lima', contratoStatusDisplay: 'Ativo', bloqueado: false, endereco: 'Rua B, 20' },
  { contratoId: '7102', cpfcnpj: DOC_DOIS, razaoSocial: 'Pedro Lima', contratoStatusDisplay: 'Ativo', bloqueado: false, endereco: 'Rua C, 30' }
];
const pedidosSgp = [];
let liberacaoRecusada = false;
/** Faturas por contrato, só nos testes de vários contratos: `{ '4322': [titulo...] }`. */
let titulosPorContrato = null;
// Contratos marcados 'erro-uma-vez' cuja primeira leitura já falhou.
const titulosJaFalharam = new Set();

let panelUrl;
let token;
let genie;
let sgpServer;
let sgpUrl;

/** A stub ONT that carries an optical reading AND a WiFi passphrase. */
function ontDoTeste() {
  const device = buildDevice({ id: DEVICE_ID, ssid: 'CLIENTE-WIFI' });
  device.VirtualParameters.OpticalRXPower = {
    _value: RX_POWER,
    _writable: false,
    _timestamp: '2026-09-01T00:00:00.000Z'
  };
  const wlan = device.InternetGatewayDevice.LANDevice[1].WLANConfiguration;
  wlan[1].PreSharedKey[1].KeyPassphrase._value = SENHA_WIFI;
  wlan[5].PreSharedKey[1].KeyPassphrase._value = SENHA_WIFI;
  return device;
}

/** Minimal SGP that answers one contract with one open and one settled title. */
function startSgpStub() {
  sgpServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(raw || '{}'); } catch { payload = {}; }
      const send = (data) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (payload.app !== APP || payload.token !== SGP_TOKEN) {
        return send({ status: 0, msg: 'Token inválido' });
      }
      pedidosSgp.push({ url: req.url, payload });
      if (req.url.startsWith('/api/ura/consultacliente')) {
        const achados = CONTRATOS_SGP.filter((c) => (payload.cpfcnpj && c.cpfcnpj === payload.cpfcnpj)
          || (payload.contrato && c.contratoId === String(payload.contrato)));
        return send(achados.length ? { status: 1, contratos: achados } : { status: 0, msg: 'Cliente não encontrado' });
      }
      if (req.url.startsWith('/api/ura/liberacaopromessa')) {
        if (liberacaoRecusada) return send({ status: 2, liberado: false, msg: 'Promessa já utilizada' });
        return send({ status: 1, liberado: true, liberado_dias: 3, protocolo: 'PROT-777', msg: 'Liberação efetuada' });
      }
      if (req.url.startsWith('/api/ura/titulos')) {
        // 'erro': o SGP não responde por este contrato (a leitura falha).
        // 'erro-uma-vez': a primeira leitura falha e a repetição encontra o contrato sem fatura.
        if (titulosPorContrato && payload.contrato && titulosPorContrato[String(payload.contrato)] === 'erro-uma-vez') {
          if (titulosJaFalharam.has(String(payload.contrato))) return send({ status: 1, titulos: [] });
          titulosJaFalharam.add(String(payload.contrato));
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end('{}');
        }
        if (titulosPorContrato && payload.contrato && titulosPorContrato[String(payload.contrato)] === 'erro') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end('{}');
        }
        if (titulosPorContrato && payload.contrato && Array.isArray(titulosPorContrato[String(payload.contrato)])) {
          return send({ status: 1, titulos: titulosPorContrato[String(payload.contrato)] });
        }
        return send({
          status: 1,
          titulos: [
            {
              numerodocumento: '900123',
              valor: '129,90',
              vencimento: vencimentoSgp,
              status: 'Em aberto',
              linha_digitavel: LINHA_DIGITAVEL,
              pix: PIX,
              link: LINK_BOLETO
            },
            {
              numerodocumento: '900122',
              valor: 129.9,
              vencimento: '2026-09-10',
              status: 'Pago',
              dataPagamento: '2026-09-08'
            }
          ]
        });
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 0, msg: 'Endpoint inexistente' }));
    });
  });
  return new Promise((resolve) => {
    sgpServer.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${sgpServer.address().port}`);
    });
  });
}

/** Every event goes in the way the Evolution server sends it: over HTTP. */
async function hook(body) {
  return call(`${panelUrl}/api/whatsapp-webhook?t=${WEBHOOK_TOKEN}`, { method: 'POST', body });
}

let contadorDeIds = 0;

/** One inbound (or `fromMe`) text message from `telefone`. */
async function receber(telefone, texto, { fromMe = false, id } = {}) {
  contadorDeIds += 1;
  const externalId = id ?? `BOT-${contadorDeIds}`;
  const { body } = await hook({
    event: 'messages.upsert',
    instance: INSTANCE,
    data: {
      key: { remoteJid: `${telefone}@s.whatsapp.net`, fromMe, id: externalId },
      pushName: 'Cliente',
      message: { conversation: texto },
      messageType: 'conversation',
      messageTimestamp: 1739990000
    }
  });
  return body;
}

async function conversaDe(telefone) {
  return getDb()('wa_conversations').where({ wa_phone_e164: telefone }).first();
}

/** O atendente confirmou o vínculo feito pelo CPF: passa a valer como o do telefone cadastrado. */
async function confirmarComoAtendente(telefone) {
  await getDb()('wa_conversations').where({ wa_phone_e164: telefone }).update({ bound_via: 'operator' });
}

/**
 * What the PANEL put on this contact's thread, oldest first.
 *
 * `external_id IS NULL` is what separates the two kinds of outbound row: an
 * echo of the provider typing on their own phone arrives from the server with
 * an id already on it, while a message the panel composed has none until the
 * outbox worker sends it — and no worker runs in this suite.
 */
async function respostas(telefone) {
  const conversa = await conversaDe(telefone);
  if (!conversa) return [];
  return getDb()('wa_messages')
    .where({ conversation_id: conversa.id, direction: 'out' })
    .whereNull('external_id')
    .orderBy('id')
    .pluck('body');
}

/**
 * Starts the subscriber's thread over.
 *
 * There is exactly one subscriber fixture because `sgp_links.device_id` is
 * unique and the signal answer has to reach the one ONT the GenieACS stub
 * serves. So every test that needs a RESOLVED contact reuses that number and
 * clears the thread first — otherwise the per-contact ceiling, which is the
 * point of another test, would silence the ones after it.
 */
async function limparFio(telefone, { manterTeto = false } = {}) {
  const conversa = await conversaDe(telefone);
  // O teto por documento é do dia, e os testes reusam os mesmos CPFs.
  if (!manterTeto) await getDb()('app_state').where('key', 'like', 'wa_doc_cap:%').del();
  if (!conversa) return;
  // O aviso do teto por hora é um por janela: cada fio novo começa sem ele.
  await getDb()('app_state').where({ key: `wa_bot_cap:${conversa.id}` }).del();
  await getDb()('wa_messages').where({ conversation_id: conversa.id }).del();
  await getDb()('wa_opt_outs').where({ conversation_id: conversa.id }).del();
  await getDb()('wa_conversations').where({ id: conversa.id }).del();
}

/**
 * A thread that exists and holds nothing.
 *
 * The seeded tests below need the conversation — `wa_messages.conversation_id`
 * has to point somewhere — but not a single message on it, and `limparFio`
 * takes the conversation with it. So the thread is opened the only way the
 * panel opens one, by an inbound message, and then emptied.
 */
async function fioVazio(telefone) {
  await limparFio(telefone);
  await receber(telefone, 'oi');
  const conversa = await conversaDe(telefone);
  await getDb()('wa_messages').where({ conversation_id: conversa.id }).del();
  return conversa;
}

/**
 * Automatic outbound rows, written the way the sender named by `origem` writes
 * them: inside the hour, no `sent_by`, delivered by nobody.
 *
 * `origem` of `null` omits the column entirely rather than writing a null into
 * it, which is exactly the shape of a row that existed before the migration:
 * `source` is NOT NULL DEFAULT 'operator', so the upgrade gave every old row
 * that value and none of them may be read as the bot's.
 */
async function semear(conversa, origem, quantas) {
  const agora = new Date();
  for (let i = 0; i < quantas; i += 1) {
    const linha = {
      conversation_id: conversa.id,
      direction: 'out',
      body: `mensagem automatica ${origem ?? 'sem origem'} ${i}`,
      is_note: false,
      delivery_status: 'sent',
      sent_by: null,
      created_at: agora,
      updated_at: agora
    };
    if (origem) linha.source = origem;
    // eslint-disable-next-line no-await-in-loop -- the ceiling counts rows, and the order they were written in is the fixture
    await insertReturningId('wa_messages', linha);
  }
}

/** What the panel put on this thread, with the origin recorded against each. */
async function origens(telefone) {
  const conversa = await conversaDe(telefone);
  if (!conversa) return [];
  return getDb()('wa_messages')
    .where({ conversation_id: conversa.id, direction: 'out' })
    .orderBy('id')
    .pluck('source');
}

/** The single answer to one inbound message, asserted to be exactly one. */
async function unicaResposta(telefone, texto) {
  await limparFio(telefone);
  await receber(telefone, texto);
  const saidas = await respostas(telefone);
  assert.equal(saidas.length, 1, `expected exactly one answer, got ${saidas.length}`);
  return saidas[0];
}

/** O vencimento (DD/MM/AAAA) que o SGP de mentira devolve para a fatura em aberto. */
let vencimentoSgp = '10/10/2026';
const emDias = (dias) => {
  const d = new Date(Date.now() + dias * 24 * 60 * 60 * 1000);
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
};

/** A fatura sai em três mensagens: o resumo, o PIX e a linha digitável. */
async function faturaEmMensagens(telefone, texto) {
  await limparFio(telefone);
  await receber(telefone, texto);
  const saidas = await respostas(telefone);
  assert.equal(saidas.length, 3, `resumo + PIX + linha digitável, recebi ${saidas.length}`);
  return saidas;
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  genie = await startGenieAcsStub({ devices: [ontDoTeste()] });
  sgpUrl = await startSgpStub();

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
    body: { enabled: true, baseUrl: sgpUrl, app: APP, token: SGP_TOKEN, linkMode: 'pppoe' }
  });
  // The webhook address the Evolution server would reach, and — separately —
  // where the customer portal answers. Two settings because they are two
  // addresses: the portal is its own Express app on its own port, and only a
  // reverse proxy in front of both makes them the same hostname.
  await asTenant(() => WhatsAppConfigService.saveConfig({
    webhookBaseUrl: `${PORTAL_BASE}/api/whatsapp-webhook`,
    portalPublicUrl: PORTAL_BASE
  }));

  // The number has to be CONNECTED or `enqueue` refuses every answer with
  // `no_account`, and the bot would look silent for the wrong reason.
  await asTenant(() => WhatsAppAccount.create({
    name: INSTANCE,
    purpose: 'support',
    flavor: 'v2',
    base_url: 'https://evo.provedor.com.br',
    status: 'connected',
    is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken(INSTANCE_TOKEN),
    ...WhatsAppConfigService.encryptWebhookToken(WEBHOOK_TOKEN)
  }));

  // What makes `ASSINANTE` a subscriber and `DESCONHECIDO` a stranger.
  await insertReturningId('sgp_links', {
    device_id: DEVICE_ID,
    contract: CONTRACT,
    client_name: 'João da Silva',
    document: '12345678909',
    login: 'joao@provedor',
    state: 'active',
    link_mode: 'manual',
    phone_e164: ASSINANTE
  });
});

after(async () => {
  await new Promise((resolve) => sgpServer.close(resolve));
  await genie.close();
  await stopTestServers();
});

describe('intent routing for a resolved subscriber', () => {
  it('answers a second-copy request with the invoice, then each code alone in its own message', async () => {
    await limparFio(ASSINANTE);
    await receber(ASSINANTE, 'boa tarde, queria a segunda via do boleto');
    const saidas = await respostas(ASSINANTE);
    assert.equal(saidas.length, 3, `resumo + PIX + linha digitável, recebi ${saidas.length}`);
    const [resumo, pix, linha] = saidas;
    assert.match(resumo, /R\$ 129,90/);
    assert.match(resumo, /10\/10\/2026/);
    assert.ok(resumo.includes(LINK_BOLETO), 'the second-copy link rides the first message');
    assert.match(resumo, /Segunda via:/);
    assert.match(resumo, /PIX copia e cola, linha digitável/, 'the first message says the order of the codes');
    // Cada código SOZINHO: tocar e segurar copia só ele, sem rótulo na frente.
    assert.equal(pix, PIX);
    assert.equal(linha, LINHA_DIGITAVEL);
    assert.ok(!resumo.includes(PIX) && !resumo.includes(LINHA_DIGITAVEL), 'no code inside the summary');
  });

  it('answers "sem internet" with the connection state and the optical signal', async () => {
    const texto = await unicaResposta(ASSINANTE, 'minha internet caiu, o que houve?');
    assert.match(texto, /online/i);
    assert.ok(texto.includes(String(RX_POWER)), 'the rxPower reading should be there');
  });

  it('reports an ONT that is not answering rather than an optical reading', async () => {
    genie.state.devices = [{ ...ontDoTeste(), _lastInform: '2026-01-01T00:00:00.000Z' }];
    try {
      const texto = await unicaResposta(ASSINANTE, 'estou sem internet desde ontem');
      assert.ok(!texto.includes(String(RX_POWER)), 'a stale ONT has no signal to report');
      assert.match(texto, /não está respondendo/i);
      // What it must NOT say is that a ticket was opened: this panel has no
      // ticket system, and the sentence used to promise one.
      assert.ok(!/chamado/i.test(texto), 'the bot must not promise a ticket it cannot open');
    } finally {
      genie.state.devices = [ontDoTeste()];
    }
  });

  it('says the connection is online when the ONT reports no optical reading', async () => {
    // An ONT that informs but has no vendor optical parameter mapped is a real
    // state, and the customer asked whether the connection is up — which the
    // panel knows. It answers that and stops there rather than inventing a
    // number or falling silent.
    const semOptico = ontDoTeste();
    delete semOptico.VirtualParameters.OpticalRXPower;
    genie.state.devices = [semOptico];
    try {
      const texto = await unicaResposta(ASSINANTE, 'estou sem internet, o sinal caiu');
      assert.match(texto, /online/i);
      // Not "0 dBm": the overview returns null for a parameter the ONT does
      // not carry, and `Number(null)` is 0, which would read as an impossibly
      // strong signal rather than as a missing one.
      assert.ok(!/dBm/i.test(texto), 'no reading means no reading is quoted');
      assert.ok(!texto.includes('0'), 'a missing reading must not become a zero');
    } finally {
      genie.state.devices = [ontDoTeste()];
    }
  });

  it('answers anything it does not know with the numbered menu', async () => {
    const texto = await unicaResposta(ASSINANTE, 'vocês atendem no bairro Aeroporto?');
    assert.match(texto, /1 — 2ª via/);
    assert.match(texto, /2 — Situação da conexão/);
    assert.match(texto, /3 — Falar com um atendente/);
  });

  it('answers a greeting with the menu', async () => {
    const texto = await unicaResposta(ASSINANTE, 'Olá, bom dia!');
    assert.match(texto, /Responda com o número/);
  });

  it('answers the menu numbers with the invoice and the connection', async () => {
    const fatura = (await faturaEmMensagens(ASSINANTE, '1')).join('\n');
    assert.ok(fatura.includes(LINHA_DIGITAVEL), 'option 1 is the invoice');
    const sinal = await unicaResposta(ASSINANTE, 'opção 2');
    assert.match(sinal, /online/i);
  });
});

describe('asking for a person', () => {
  it('confirms, pauses the bot and lets the thread go quiet until the subscriber asks for the menu', async () => {
    const telefone = ASSINANTE;
    const texto = await unicaResposta(telefone, '3');
    assert.match(texto, /atendente vai te responder/i);

    const conversa = await conversaDe(telefone);
    assert.ok(conversa.bot_paused_until, 'the pause is recorded on the thread');
    assert.ok(new Date(conversa.bot_paused_until).getTime() > Date.now());

    // Anything else while paused: silence, the thread is the humans'.
    await receber(telefone, 'alguém aí? preciso da segunda via');
    assert.equal((await respostas(telefone)).length, 1, 'no answer while paused');

    // "menu" is the subscriber taking the bot back.
    await receber(telefone, 'menu');
    const saidas = await respostas(telefone);
    assert.equal(saidas.length, 2);
    assert.match(saidas[1], /Responda com o número/);
    assert.equal((await conversaDe(telefone)).bot_paused_until, null, 'the menu lifts the pause');
  });

  it('shows the pause to the inbox while it lasts', async () => {
    const telefone = ASSINANTE;
    await unicaResposta(telefone, 'quero falar com um atendente');
    const conversa = await conversaDe(telefone);
    const { default: WaConversationService } = await import('../src/services/waConversationService.js');
    const publica = WaConversationService.publicConversation(conversa);
    assert.ok(publica.botPausedUntil, 'the inbox gets the pause');
    const vencida = WaConversationService.publicConversation({ ...conversa, bot_paused_until: new Date(Date.now() - 1000) });
    assert.equal(vencida.botPausedUntil, null, 'an expired pause is not shown');
  });
});

describe('the on/off switch', () => {
  it('stays silent on every message while the bot is off', async () => {
    await asTenant(() => WhatsAppConfigService.saveConfig({ botEnabled: false }));
    try {
      const telefone = ASSINANTE;
      await limparFio(telefone);
      await receber(telefone, 'oi');
      await receber(telefone, '1');
      assert.deepEqual(await respostas(telefone), []);
      const config = await asTenant(() => WhatsAppConfigService.getPublicConfig());
      assert.equal(config.botEnabled, false);
    } finally {
      await asTenant(() => WhatsAppConfigService.saveConfig({ botEnabled: true }));
    }
  });

  it('is on by default for a provider that never saved the switch', async () => {
    const config = await asTenant(() => WhatsAppConfigService.getPublicConfig());
    assert.equal(config.botEnabled, true);
  });
});

describe('the line the bot must not cross', () => {
  it('answers "qual a senha do meu wifi" with the portal link and NO credential', async () => {
    const telefone = ASSINANTE;
    const texto = await unicaResposta(telefone, 'qual a senha do meu wifi?');

    // The whole point of the feature.
    assert.ok(
      !texto.includes(SENHA_WIFI),
      'the bot must never put a WiFi password in a message'
    );
    assert.ok(texto.includes(PORTAL_BASE), 'the portal link should be there');
    assert.match(texto, /portal/i);

    // And not by any other route either: nothing on the thread carries it.
    const todas = await respostas(telefone);
    assert.ok(todas.every((body) => !String(body).includes(SENHA_WIFI)));
  });

  it('sends a request to change the network name to the portal, not to the ONT', async () => {
    const texto = await unicaResposta(ASSINANTE, 'quero trocar o nome da rede wifi');
    assert.ok(texto.includes(PORTAL_BASE));
    assert.ok(!texto.includes(SENHA_WIFI));
  });

  it('sends a reboot request to the portal and reboots nothing', async () => {
    const antes = genie.state.tasks.length;
    const texto = await unicaResposta(ASSINANTE, 'pode reiniciar meu equipamento?');
    assert.ok(texto.includes(PORTAL_BASE));
    assert.equal(genie.state.tasks.length, antes, 'the bot must not post a task to GenieACS');
  });

  it('hands off instead of sending a broken link when no public URL is configured', async () => {
    await asTenant(() => WhatsAppConfigService.saveConfig({ portalPublicUrl: '' }));
    try {
      const texto = await unicaResposta(ASSINANTE, 'esqueci a senha do wifi');
      assert.match(texto, /atendente/i);
      assert.ok(!texto.includes('http'), 'no link at all beats a link that opens nothing');
    } finally {
      await asTenant(() => WhatsAppConfigService.saveConfig({ portalPublicUrl: PORTAL_BASE }));
    }
  });

  it('does not recognise by phone a thread the operator unlinked by hand', async () => {
    const conversa = await fioVazio(ASSINANTE);
    await getDb()('wa_conversations').where({ id: conversa.id }).update({
      contract: null, device_id: null, sgp_contact_id: null, unlinked_at: new Date()
    });
    await receber(ASSINANTE, 'me manda a segunda via do boleto');
    const saidas = (await respostas(ASSINANTE)).join('\n');
    assert.match(saidas, /contrato/i, 'pede o CPF/CNPJ, como para um número desconhecido');
    assert.ok(!saidas.includes(LINHA_DIGITAVEL), 'nenhuma linha digitável');
    assert.ok(!saidas.includes(PIX), 'nenhum PIX');
    const depois = await conversaDe(ASSINANTE);
    assert.equal(depois.contract, null, 'e o telefone não religou a conversa');
  });

  it('never answers contract data to a number it does not recognise', async () => {
    const texto = await unicaResposta(DESCONHECIDO, 'me manda a segunda via do boleto');
    assert.match(texto, /contrato/i);
    assert.ok(!texto.includes(LINHA_DIGITAVEL), 'no digitable line to an unknown number');
    assert.ok(!texto.includes(PIX), 'no PIX code to an unknown number');
    assert.ok(!texto.includes('129,90'), 'no amount to an unknown number');
  });
});

describe('when the bot stays quiet', () => {
  it('says nothing to a fromMe echo', async () => {
    const telefone = '5593981110030';
    await receber(telefone, 'segunda via do boleto', { fromMe: true });
    assert.deepEqual(await respostas(telefone), []);
  });

  it('stays silent while an operator is in the thread', async () => {
    const telefone = ASSINANTE;
    await limparFio(telefone);
    await receber(telefone, 'oi');
    const conversa = await conversaDe(telefone);

    // The operator answers by hand. `sent_by` is what marks a human.
    const agora = new Date();
    await insertReturningId('wa_messages', {
      conversation_id: conversa.id,
      direction: 'out',
      body: 'Oi João, já estou vendo aqui.',
      is_note: false,
      delivery_status: 'sent',
      sent_by: 1,
      created_at: agora,
      updated_at: agora
    });
    const antes = (await respostas(telefone)).length;

    await receber(telefone, 'queria a segunda via do boleto');
    const depois = await respostas(telefone);
    assert.equal(depois.length, antes, 'the bot must not talk over an operator');
    assert.ok(depois.every((body) => !String(body).includes(LINHA_DIGITAVEL)));
  });

  it('answers a redelivered message exactly once', async () => {
    const telefone = ASSINANTE;
    await limparFio(telefone);
    const externalId = 'BOT-REDELIVERY-1';
    await receber(telefone, 'quero a segunda via', { id: externalId });
    const primeira = await respostas(telefone);
    assert.equal(primeira.length, 3, 'a fatura sai em resumo, PIX e linha digitável');

    // The same event again, byte for byte, which is what both servers do.
    const repetido = await receber(telefone, 'quero a segunda via', { id: externalId });
    assert.equal(repetido.duplicate, true);
    assert.deepEqual(await respostas(telefone), primeira);
  });

  it('does not route an opt-out request — only the opt-out confirmation goes out', async () => {
    const telefone = '5593981110033';
    await receber(telefone, 'SAIR');
    // A única resposta é a confirmação do pedido (uma vez, com como voltar),
    // escrita por `waMarketingOptOutService`; o bot não passa o "SAIR" pela
    // tabela de intenções.
    const { DEFAULT_CONFIG } = await import('../src/services/waMarketingOptOutService.js');
    assert.deepEqual(await respostas(telefone), [DEFAULT_CONFIG.confirmText]);
    const optOut = await getDb()('wa_opt_outs').where({ wa_phone_e164: telefone }).first();
    assert.ok(optOut, 'the opt-out itself must still be recorded');
  });

  it('holds the per-contact ceiling: it counts the customer messages answered, hands off once and stops', async () => {
    const telefone = ASSINANTE;
    await limparFio(telefone);
    for (let i = 0; i < WaBotService.TETO_POR_HORA + 3; i += 1) {
      // Sequential on purpose: the ceiling is a count of answers already written.
      // eslint-disable-next-line no-await-in-loop
      await receber(telefone, `segunda via do boleto ${i}`);
    }
    const saidas = await respostas(telefone);
    // An invoice is three rows and ONE answer, and six messages get an answer
    // (the ceiling used to count rows and went silent after the second one).
    // The invoice itself goes out ONCE: the same invoice is not sent again to
    // the same thread inside five minutes, so requests 2 to 6 are told it is
    // right above (one row each). The seventh is told, once, that a person
    // takes over; the rest is silence. 3 + 5 + 1 rows.
    const ACABEI = 'Acabei de enviar essa fatura: ela está logo acima, nesta conversa. Se não encontrar, digite *atendente* para falar com uma pessoa.';
    assert.equal(saidas.length, 3 + (WaBotService.TETO_POR_HORA - 1) + 1, saidas.join(' | '));
    assert.equal(saidas.filter((body) => body === LINHA_DIGITAVEL).length, 1, 'the same invoice is never sent twice in a row');
    assert.equal(saidas.filter((body) => body === PIX).length, 1);
    assert.equal(saidas.filter((body) => body === ACABEI).length, WaBotService.TETO_POR_HORA - 1);
    assert.equal(saidas.at(-1), 'Vou passar para um atendente.');
    assert.equal(saidas.filter((body) => body === 'Vou passar para um atendente.').length, 1, 'the hand-off is said once per window');
    // And every one of the rows is its own: the ceiling counts what the bot
    // wrote, so what the bot writes has to say so.
    assert.deepEqual(await origens(telefone), Array(saidas.length).fill('bot'));
    const conversa = await conversaDe(telefone);
    // "Vou passar para um atendente" is true: the same pause as asking for a person.
    assert.ok(new Date(conversa.bot_paused_until).getTime() > Date.now() + WaBotService.PAUSA_ATENDENTE_MS - 60_000, 'the thread waits for a person');
    const evento = await getDb()('wa_bot_events').where({ conversation_id: conversa.id }).orderBy('id', 'desc').first();
    assert.equal(evento.intent, 'handoff', 'the report and the distribution read it as a request for a person');
  });
});

/**
 * The bug this column exists for.
 *
 * All three automatic senders write `sent_by: NULL`, so a ceiling built on that
 * column counted a billing campaign and a technical alert as the bot's own
 * answers. A subscriber who got three dunning messages in an hour had spent the
 * bot's whole budget on their thread before asking anything, and the question
 * they then asked was met with silence — no reply, no hand-off, nothing on the
 * thread at all.
 */
describe('the ceiling counts the bot and nothing else', () => {
  it('still answers after three campaign messages on the same thread', async () => {
    const telefone = ASSINANTE;
    const conversa = await fioVazio(telefone);
    await semear(conversa, 'campaign', WaBotService.TETO_POR_HORA);

    const antes = await respostas(telefone);
    assert.equal(antes.length, WaBotService.TETO_POR_HORA, 'the campaign wrote its three');

    await receber(telefone, 'quero a segunda via do boleto');

    const depois = await respostas(telefone);
    assert.equal(depois.length, antes.length + 3, 'a campaign must not spend the bot budget');
    assert.ok(
      depois.at(-1).includes(LINHA_DIGITAVEL),
      'and the answer is the real one, not a hand-off'
    );
  });

  it('answers even when a campaign wrote into the thread after the question', async () => {
    // The dedupe belt reads an outbound row newer than the inbound one as "this
    // was already answered". A campaign message landing in the seconds between
    // the two is not an answer to anything, and reading it as one swallows a
    // real question — the same misidentification as the ceiling, one guard up.
    const telefone = ASSINANTE;
    const conversa = await fioVazio(telefone);

    const entrada = await asTenant(() => insertReturningId('wa_messages', {
      conversation_id: conversa.id,
      direction: 'in',
      body: 'quero a segunda via do boleto',
      is_note: false,
      created_at: new Date(),
      updated_at: new Date()
    }));
    // Written AFTER the question, exactly as a campaign flush would.
    await semear(conversa, 'campaign', 1);

    const resposta = await asTenant(() => WaBotService.responder({
      conversation: conversa,
      messageId: entrada,
      body: 'quero a segunda via do boleto',
      direction: 'in'
    }));
    assert.equal(resposta.replied, true, resposta.reason ?? '');
    const depois = await respostas(telefone);
    assert.ok(depois.at(-1).includes(LINHA_DIGITAVEL));
  });

  it('after six of its own replies it hands off once, and then goes quiet', async () => {
    const telefone = ASSINANTE;
    const conversa = await fioVazio(telefone);
    await semear(conversa, 'bot', WaBotService.TETO_POR_HORA);

    await receber(telefone, 'quero a segunda via do boleto');

    let depois = await respostas(telefone);
    assert.equal(depois.length, WaBotService.TETO_POR_HORA + 1, 'one hand-off instead of silence');
    assert.equal(depois.at(-1), 'Vou passar para um atendente.');

    await receber(telefone, 'quero a segunda via do boleto');
    await receber(telefone, 'oi');
    depois = await respostas(telefone);
    assert.equal(depois.length, WaBotService.TETO_POR_HORA + 1, 'the loop guard still holds');
    assert.ok(depois.every((body) => !String(body).includes(LINHA_DIGITAVEL)));
  });

  it('holds a second ceiling in ROWS: thirty of its own lines in the hour, even for fewer than six answered messages', async () => {
    const telefone = ASSINANTE;
    const conversa = await fioVazio(telefone);
    // One answered message with thirty rows behind it (a loop of "todos" does this in three).
    const agora = new Date();
    for (let i = 0; i < WaBotService.TETO_DE_LINHAS_POR_HORA; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await insertReturningId('wa_messages', {
        conversation_id: conversa.id, direction: 'out', body: `linha do bot ${i}`, is_note: false, delivery_status: 'sent',
        sent_by: null, source: 'bot', answers_message_id: 1, created_at: agora, updated_at: agora
      });
    }
    assert.equal(WaBotService.TETO_DE_LINHAS_POR_HORA, 30);

    await receber(telefone, 'quero a segunda via do boleto');
    let depois = await respostas(telefone);
    assert.equal(depois.length, WaBotService.TETO_DE_LINHAS_POR_HORA + 1, 'one hand-off, not an invoice');
    assert.equal(depois.at(-1), 'Vou passar para um atendente.');
    // The hand-off is real: the thread is paused for a person, like "atendente".
    const pausada = await conversaDe(telefone);
    assert.ok(new Date(pausada.bot_paused_until).getTime() > Date.now(), 'paused for a person');

    await receber(telefone, 'quero a segunda via do boleto');
    await receber(telefone, 'menu');
    depois = await respostas(telefone);
    assert.equal(depois.length, WaBotService.TETO_DE_LINHAS_POR_HORA + 1, 'and then silence, even for "menu"');
  });

  it('twenty-nine rows are still under the row ceiling', async () => {
    const telefone = ASSINANTE;
    const conversa = await fioVazio(telefone);
    const agora = new Date();
    for (let i = 0; i < WaBotService.TETO_DE_LINHAS_POR_HORA - 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await insertReturningId('wa_messages', {
        conversation_id: conversa.id, direction: 'out', body: `linha do bot ${i}`, is_note: false, delivery_status: 'sent',
        sent_by: null, source: 'bot', answers_message_id: 1, created_at: new Date(agora.getTime() - 10 * 60 * 1000), updated_at: agora
      });
    }
    await receber(telefone, 'quero a segunda via do boleto');
    const depois = await respostas(telefone);
    assert.ok(depois.includes(LINHA_DIGITAVEL), 'the invoice still goes out');
  });

  it('never reads a row written before the column existed as one of its own', async () => {
    const telefone = ASSINANTE;
    const conversa = await fioVazio(telefone);
    // Three rows with no `source` given: the migration's default is what they
    // carry, and the panel cannot tell whose they were. Counting them as the
    // bot's would silence it over history it has no evidence about.
    await semear(conversa, null, WaBotService.TETO_POR_HORA);
    assert.deepEqual(
      await origens(telefone),
      Array(WaBotService.TETO_POR_HORA).fill('operator'),
      'the column is NOT NULL DEFAULT operator, so an old row reads as operator'
    );

    await receber(telefone, 'quero a segunda via do boleto');

    const depois = await respostas(telefone);
    assert.equal(depois.length, WaBotService.TETO_POR_HORA + 3);
    assert.ok(depois.at(-1).includes(LINHA_DIGITAVEL));
  });

  it('does not let an alert on the thread count against it either', async () => {
    const telefone = ASSINANTE;
    const conversa = await fioVazio(telefone);
    // An on-duty number is a subscriber too, and a busy night is three alerts.
    await semear(conversa, 'alert', WaBotService.TETO_POR_HORA);

    await receber(telefone, 'quero a segunda via do boleto');

    const depois = await respostas(telefone);
    assert.equal(depois.length, WaBotService.TETO_POR_HORA + 3);
    assert.ok(depois.at(-1).includes(LINHA_DIGITAVEL));
  });

  it('stays quiet while the provider answers from their own phone', async () => {
    const telefone = ASSINANTE;
    await limparFio(telefone);
    await receber(telefone, 'oi, tudo bem?');
    // The provider answers on the phone app, not in the panel. That echo comes
    // back `fromMe` with the server's id on it and no `sent_by` behind it —
    // which the ceiling used to catch by accident, three messages late, because
    // it counted every outbound row without a `sent_by` as automatic.
    await receber(telefone, 'oi João, já estou vendo', { fromMe: true });
    const antes = (await respostas(telefone)).length;

    await receber(telefone, 'quero a segunda via do boleto');

    const depois = await respostas(telefone);
    assert.equal(depois.length, antes, 'the bot must not talk over the phone in a hand');
    assert.ok(depois.every((body) => !String(body).includes(LINHA_DIGITAVEL)));
  });

  it('marks its own answer as the bot\'s and leaves the inbound message alone', async () => {
    const telefone = ASSINANTE;
    await limparFio(telefone);
    await receber(telefone, 'quero a segunda via do boleto');

    assert.deepEqual(await origens(telefone), ['bot', 'bot', 'bot']);
    const conversa = await conversaDe(telefone);
    const entrada = await getDb()('wa_messages')
      .where({ conversation_id: conversa.id, direction: 'in' })
      .first();
    // The panel composed none of an inbound message, and neither did any of its
    // automatic senders — 'operator' is the value that means "not one of them".
    assert.equal(entrada.source, 'operator');
  });
});

describe('a burst of messages from one contact', () => {
  /** A entrega crua: o que o Evolution vê, sem esperar a fila do bot. */
  async function entregaCrua(telefone, texto, externalId) {
    const response = await fetch(`${panelUrl}/api/whatsapp-webhook?t=${WEBHOOK_TOKEN}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'messages.upsert',
        instance: INSTANCE,
        data: {
          key: { remoteJid: `${telefone}@s.whatsapp.net`, fromMe: false, id: externalId },
          pushName: 'Cliente',
          message: { conversation: texto },
          messageType: 'conversation',
          messageTimestamp: 1739990000
        }
      })
    });
    return { status: response.status, body: await response.json() };
  }

  it('answers both messages, in order, when the second is stored before the first is answered', async () => {
    // "oi" e logo "2ª via do boleto": o webhook responde antes do bot, então a
    // segunda mensagem é gravada enquanto o bot ainda trabalha na primeira. A
    // resposta ao "oi" sai com id maior que o da segunda entrada — e a trava
    // antiga ("resposta do bot mais nova que esta entrada") calava o pedido de
    // verdade.
    await limparFio(ASSINANTE);
    let soltar;
    const primeiraPresa = new Promise((resolve) => { soltar = resolve; });
    const rotearOriginal = WaBotService.rotear;
    WaBotService.rotear = async function rotearComPausa(p) {
      if (p.body === 'oi') await primeiraPresa;
      return rotearOriginal.call(this, p);
    };
    try {
      const a = await entregaCrua(ASSINANTE, 'oi', 'BOT-RAJADA-1');
      const b = await entregaCrua(ASSINANTE, 'quero a segunda via do boleto', 'BOT-RAJADA-2');
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);
      assert.equal(a.body.conversationId, b.body.conversationId);
      soltar();
      await waInboundIdle();
    } finally {
      soltar();
      WaBotService.rotear = rotearOriginal;
    }

    const conversa = await conversaDe(ASSINANTE);
    const entradas = await getDb()('wa_messages')
      .where({ conversation_id: conversa.id, direction: 'in' })
      .orderBy('id')
      .select('id', 'external_id');
    assert.deepEqual(entradas.map((e) => e.external_id), ['BOT-RAJADA-1', 'BOT-RAJADA-2']);
    const [primeira, segunda] = entradas.map((e) => Number(e.id));

    const saidas = await getDb()('wa_messages')
      .where({ conversation_id: conversa.id, direction: 'out', source: 'bot' })
      .orderBy('id')
      .select('id', 'body', 'answers_message_id');
    const daPrimeira = saidas.filter((m) => Number(m.answers_message_id) === primeira);
    const daSegunda = saidas.filter((m) => Number(m.answers_message_id) === segunda);
    assert.ok(daPrimeira.length >= 1, 'the greeting got its answer');
    assert.ok(daSegunda.length >= 1, 'and so did the real request');
    assert.ok(daSegunda.some((m) => String(m.body).includes(LINHA_DIGITAVEL)), 'with the invoice');
    assert.ok(
      Math.max(...daPrimeira.map((m) => Number(m.id))) < Math.min(...daSegunda.map((m) => Number(m.id))),
      'the answers go out in the order the questions came in'
    );
    // As duas respostas existem, e ambas vieram depois da segunda entrada —
    // exatamente o caso que a trava antiga lia como "já respondida".
    assert.ok(daPrimeira.every((m) => Number(m.id) > segunda));
  });

  it('still refuses to answer the same inbound row twice', async () => {
    const conversa = await fioVazio(ASSINANTE);
    const entrada = await asTenant(() => insertReturningId('wa_messages', {
      conversation_id: conversa.id,
      direction: 'in',
      body: 'quero a segunda via do boleto',
      is_note: false,
      created_at: new Date(),
      updated_at: new Date()
    }));
    const pedido = { conversation: conversa, messageId: entrada, body: 'quero a segunda via do boleto', direction: 'in' };
    const primeira = await asTenant(() => WaBotService.responder(pedido));
    assert.equal(primeira.replied, true, primeira.reason ?? '');
    const segunda = await asTenant(() => WaBotService.responder(pedido));
    assert.deepEqual(segunda, { replied: false, reason: 'already_answered' });
  });
});

describe('the bot never breaks the webhook', () => {
  it('takes a message with no text at all without throwing', async () => {
    await limparFio(ASSINANTE);
    const { status, body } = await hook({
      event: 'messages.upsert',
      instance: INSTANCE,
      data: {
        key: { remoteJid: `${ASSINANTE}@s.whatsapp.net`, fromMe: false, id: 'BOT-VAZIA-1' },
        pushName: 'Cliente',
        message: {},
        messageTimestamp: 1739990000
      }
    });
    assert.equal(status, 200);
    assert.equal(body.handled, true);
    assert.deepEqual(await respostas(ASSINANTE), []);
  });

  it('degrades to silence, not to a 500, when the answer cannot be built', async () => {
    const telefone = ASSINANTE;
    await limparFio(telefone);
    // SGP pointed at a port nothing is listening on: `listInvoices` throws
    // inside the intent, which must reach the customer as a hand-off and the
    // webhook as a 200.
    await call(`${panelUrl}/api/sgp/config`, {
      method: 'PUT',
      headers: authHeaders(token),
      body: { baseUrl: 'http://127.0.0.1:1', app: APP, token: SGP_TOKEN }
    });
    try {
      const { status, body } = await hook({
        event: 'messages.upsert',
        instance: INSTANCE,
        data: {
          key: { remoteJid: `${telefone}@s.whatsapp.net`, fromMe: false, id: 'BOT-SGP-DOWN-1' },
          pushName: 'Cliente',
          message: { conversation: 'manda a segunda via do boleto' },
          messageTimestamp: 1739990000
        }
      });
      assert.equal(status, 200);
      assert.equal(body.handled, true);
      const saidas = await respostas(telefone);
      assert.equal(saidas.length, 1);
      assert.match(saidas[0], /atendente/i);
    } finally {
      await call(`${panelUrl}/api/sgp/config`, {
        method: 'PUT',
        headers: authHeaders(token),
        body: { baseUrl: sgpUrl, app: APP, token: SGP_TOKEN }
      });
    }
  });

  it('answers a garbled event with a 200 and no reply', async () => {
    const { status, body } = await hook({
      event: 'messages.upsert',
      instance: INSTANCE,
      data: { key: { remoteJid: 'nao-e-um-jid', fromMe: false, id: 'BOT-LIXO-1' } }
    });
    assert.equal(status, 200);
    assert.equal(body.handled, false);
  });
});

describe('the intent table on its own', () => {
  it('reads accents, case and punctuation as the same intent', async () => {
    const { classificarIntencao } = await import('../src/services/waBotService.js');
    assert.equal(classificarIntencao('SEGUNDA VIA!!!'), 'fatura');
    assert.equal(classificarIntencao('Qual é a senha do Wi-Fi?'), 'portal');
    assert.equal(classificarIntencao('estou sem internet'), 'sinal');
    assert.equal(classificarIntencao('bom dia'), 'menu');
    assert.equal(classificarIntencao(''), 'menu');
    assert.equal(classificarIntencao(null), 'menu');
    assert.equal(classificarIntencao('1'), 'fatura');
    assert.equal(classificarIntencao('2 - conexão'), 'sinal');
    assert.equal(classificarIntencao('Opção 3'), 'atendente');
    assert.equal(classificarIntencao('faz 3 dias que caiu a internet'), 'sinal', 'a number mid-sentence is not an option');
    assert.equal(classificarIntencao('1 senha do wifi'), 'portal', 'a secret request wins over the menu number');
  });

  it('does not read a term inside a longer word', async () => {
    const { classificarIntencao } = await import('../src/services/waBotService.js');
    // The lesson `waOptOutTexto.js` paid for: substring matching turns
    // "assinalar" into a signal complaint and "prepago" into a payment.
    assert.equal(classificarIntencao('preciso assinalar uma coisa'), 'menu');
    assert.equal(classificarIntencao('quero resenha do plano'), 'menu');
  });

  it('sends a message that asks for a secret to the portal even when it also complains', async () => {
    const { classificarIntencao } = await import('../src/services/waBotService.js');
    assert.equal(classificarIntencao('estou sem internet e esqueci a senha do wifi'), 'portal');
  });
});

describe('etapa 2: identificação pelo CPF/CNPJ', () => {
  const ultima = async (telefone) => (await respostas(telefone)).at(-1);
  const consultas = () => pedidosSgp.filter((p) => p.url.startsWith('/api/ura/consultacliente'));

  it('pede o CPF/CNPJ a um número que o cadastro não conhece', async () => {
    const texto = await unicaResposta(DESCONHECIDO, 'boa noite');
    assert.match(texto, /CPF ou CNPJ/);
  });

  it('um CPF inválido não chega ao SGP', async () => {
    await limparFio(DESCONHECIDO);
    const antes = consultas().length;
    await receber(DESCONHECIDO, '123.456.789-00');
    assert.match(await ultima(DESCONHECIDO), /não é válido/);
    assert.equal(consultas().length, antes, 'um documento inválido foi consultado no SGP');
  });

  it('com um contrato, liga a conversa e manda o menu; depois o 1 traz a fatura', async () => {
    await limparFio(DESCONHECIDO);
    await receber(DESCONHECIDO, `meu cpf é ${DOC_UM}`);
    const menu = await ultima(DESCONHECIDO);
    assert.match(menu, /1 — 2ª via/);
    assert.ok(!menu.includes('4 —'), 'a opção 4 apareceu com a liberação desligada');
    assert.equal((await conversaDe(DESCONHECIDO)).contract, '7001');

    // Quem só digitou o CPF não recebe código nem link (ver o bloco de segurança abaixo).
    await receber(DESCONHECIDO, '1');
    assert.ok(!(await ultima(DESCONHECIDO)).includes(LINHA_DIGITAVEL));

    // Confirmado por um atendente, o mesmo pedido traz a fatura inteira.
    await confirmarComoAtendente(DESCONHECIDO);
    await receber(DESCONHECIDO, '1');
    assert.ok((await ultima(DESCONHECIDO)).includes(LINHA_DIGITAVEL));

    // Só a conversa: o telefone não virou o do contrato.
    const gravados = await getDb()('sgp_links').where({ phone_e164: DESCONHECIDO }).orWhere({ phone_manual: DESCONHECIDO });
    assert.equal(gravados.length, 0);
    const passo = await conversaDe(DESCONHECIDO);
    assert.equal(passo.bot_step, null);
  });

  it('com vários contratos, lista e liga o escolhido — sem guardar o documento', async () => {
    await limparFio(DESCONHECIDO);
    await receber(DESCONHECIDO, DOC_DOIS);
    const lista = await ultima(DESCONHECIDO);
    assert.match(lista, /1 — Contrato 7101/);
    assert.match(lista, /2 — Contrato 7102/);
    const escolhendo = await conversaDe(DESCONHECIDO);
    assert.equal(escolhendo.bot_step, 'escolhendo_contrato');
    assert.ok(!String(escolhendo.bot_step_data).includes(DOC_DOIS), 'o documento foi guardado no passo');

    await receber(DESCONHECIDO, '2');
    assert.equal((await conversaDe(DESCONHECIDO)).contract, '7102');
    assert.match(await ultima(DESCONHECIDO), /1 — 2ª via/);
  });

  it('listar contratos de um CPF conta como tentativa: na terceira, passa para um atendente', async () => {
    await limparFio(DESCONHECIDO);
    await receber(DESCONHECIDO, DOC_DOIS);
    assert.equal((await conversaDe(DESCONHECIDO)).bot_doc_attempts, 1);
    // O cliente não escolhe e volta ao documento: cada nova lista é outra tentativa.
    await getDb()('wa_conversations').where({ wa_phone_e164: DESCONHECIDO }).update({ bot_step: 'aguardando_documento', bot_step_data: null });
    await receber(DESCONHECIDO, DOC_DOIS);
    assert.equal((await conversaDe(DESCONHECIDO)).bot_doc_attempts, 2);
    await getDb()('wa_conversations').where({ wa_phone_e164: DESCONHECIDO }).update({ bot_step: 'aguardando_documento', bot_step_data: null });
    await receber(DESCONHECIDO, DOC_DOIS);
    assert.match(await ultima(DESCONHECIDO), /atendente/);
    const conversa = await conversaDe(DESCONHECIDO);
    assert.ok(new Date(conversa.bot_paused_until).getTime() > Date.now(), 'o bot não pausou');
  });

  it('um documento sem cadastro é dito, e o passo continua esperando', async () => {
    await limparFio(DESCONHECIDO);
    await receber(DESCONHECIDO, DOC_NENHUM);
    assert.match(await ultima(DESCONHECIDO), /Não encontrei cadastro/);
    assert.equal((await conversaDe(DESCONHECIDO)).bot_step, 'aguardando_documento');
  });

  it('na terceira tentativa errada, passa para um atendente e pausa o bot', async () => {
    await limparFio(DESCONHECIDO);
    await receber(DESCONHECIDO, '11111111111');
    await receber(DESCONHECIDO, DOC_NENHUM);
    await receber(DESCONHECIDO, '22222222222');
    assert.match(await ultima(DESCONHECIDO), /atendente/);
    const conversa = await conversaDe(DESCONHECIDO);
    assert.ok(new Date(conversa.bot_paused_until).getTime() > Date.now(), 'o bot não pausou');

    // E pausado, fica quieto.
    const quantas = (await respostas(DESCONHECIDO)).length;
    await receber(DESCONHECIDO, DOC_UM);
    assert.equal((await respostas(DESCONHECIDO)).length, quantas);
  });

  it('um passo vencido volta ao pedido do documento', async () => {
    await limparFio(DESCONHECIDO);
    await receber(DESCONHECIDO, DOC_DOIS);
    const conversa = await conversaDe(DESCONHECIDO);
    await getDb()('wa_conversations').where({ id: conversa.id })
      .update({ bot_step_at: new Date(Date.now() - WaBotService.PASSO_VALIDADE_MS - 60_000) });
    await receber(DESCONHECIDO, '1');
    assert.match(await ultima(DESCONHECIDO), /CPF ou CNPJ/);
    assert.equal((await conversaDe(DESCONHECIDO)).contract, null);
  });
});

describe('etapa 2: liberação em confiança pelo bot', () => {
  const ultima = async (telefone) => (await respostas(telefone)).at(-1);
  const liberacoes = () => pedidosSgp.filter((p) => p.url.startsWith('/api/ura/liberacaopromessa'));
  const ligar = (valor) => asTenant(() => WhatsAppConfigService.saveConfig({ botUnlockEnabled: valor }));

  it('desligada, o "4" cai na fatura e nada é pedido ao SGP', async () => {
    await ligar(false);
    await limparFio(DESCONHECIDO);
    await receber(DESCONHECIDO, DOC_UM);
    await confirmarComoAtendente(DESCONHECIDO);
    const antes = liberacoes().length;
    await receber(DESCONHECIDO, '4');
    assert.ok((await ultima(DESCONHECIDO)).includes(LINHA_DIGITAVEL));
    assert.equal(liberacoes().length, antes);
  });

  it('ligada e com o contrato bloqueado, mostra a opção 4, libera e deixa na trilha', async () => {
    await ligar(true);
    try {
      await limparFio(DESCONHECIDO);
      await receber(DESCONHECIDO, DOC_UM);
      assert.ok(!(await ultima(DESCONHECIDO)).includes('4 —'), 'a opção 4 apareceu para quem só digitou o CPF');
      await confirmarComoAtendente(DESCONHECIDO);
      await receber(DESCONHECIDO, 'menu');
      assert.match(await ultima(DESCONHECIDO), /4 — Liberar em confiança/);

      const antes = liberacoes().length;
      await receber(DESCONHECIDO, '4');
      const texto = await ultima(DESCONHECIDO);
      assert.match(texto, /liberação em confiança/i);
      assert.match(texto, /3 dias/);
      assert.match(texto, /PROT-777/);
      assert.equal(liberacoes().length, antes + 1);
      assert.equal(liberacoes().at(-1).payload.contrato, '7001');

      const linha = await getDb()('audit_log')
        .where({ action: 'whatsapp.bot_trust_unlock', subject_id: '7001' })
        .orderBy('id', 'desc').first();
      assert.ok(linha, 'a liberação não foi para a trilha');
      assert.equal(linha.actor_kind, 'system');
    } finally {
      await ligar(false);
    }
  });

  it('ligada, mas com o contrato em dia, não oferece nem pede', async () => {
    await ligar(true);
    try {
      await limparFio(DESCONHECIDO);
      await receber(DESCONHECIDO, DOC_DOIS);
      await receber(DESCONHECIDO, '1');
      await confirmarComoAtendente(DESCONHECIDO);
      await receber(DESCONHECIDO, 'menu');
      assert.ok(!(await ultima(DESCONHECIDO)).includes('4 —'));
      const antes = liberacoes().length;
      await receber(DESCONHECIDO, 'quero liberar');
      assert.match(await ultima(DESCONHECIDO), /não está bloqueado/);
      assert.equal(liberacoes().length, antes);
    } finally {
      await ligar(false);
    }
  });

  it('uma recusa do SGP vira resposta, não silêncio', async () => {
    await ligar(true);
    liberacaoRecusada = true;
    try {
      await limparFio(DESCONHECIDO);
      await receber(DESCONHECIDO, DOC_UM);
      await confirmarComoAtendente(DESCONHECIDO);
      await receber(DESCONHECIDO, '4');
      assert.match(await ultima(DESCONHECIDO), /Não foi possível liberar/);
    } finally {
      liberacaoRecusada = false;
      await ligar(false);
    }
  });
});

describe('a aba Chatbot', () => {
  const ultima = async (telefone) => (await respostas(telefone)).at(-1);
  const aberto = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, closed: false, open: '00:00', close: '23:59' }));
  const fechado = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, closed: true, open: '08:00', close: '18:00' }));
  const restaurar = () => asTenant(() => WaBotConfigService.saveConfig({
    options: { invoice: true, signal: true, human: true, document: true },
    messages: { greeting: '', askDocument: '', handoffQueued: '', handoff: '', notRecognised: '', noOpenInvoice: '', outsideHours: '' },
    hours: { enabled: false, week: aberto }
  }));

  it('lê os padrões e grava pela rota, recusando horário inválido', async () => {
    const lido = await call(`${panelUrl}/api/whatsapp/bot-config`, { headers: authHeaders(token) });
    assert.equal(lido.status, 200, JSON.stringify(lido.body));
    assert.equal(lido.body.data.enabled, true);
    assert.equal(lido.body.data.options.invoice, true);
    assert.match(lido.body.data.defaults.greeting, /atendimento automático/);

    const ruim = await call(`${panelUrl}/api/whatsapp/bot-config`, {
      method: 'PUT',
      headers: authHeaders(token),
      body: { hours: { enabled: true, week: [{ day: 1, closed: false, open: '18:00', close: '08:00' }] } }
    });
    assert.equal(ruim.status, 400);

    const fuso = await call(`${panelUrl}/api/whatsapp/bot-config`, {
      method: 'PUT', headers: authHeaders(token), body: { hours: { timezone: 'Marte/Olimpo' } }
    });
    assert.equal(fuso.status, 400);

    const ok = await call(`${panelUrl}/api/whatsapp/bot-config`, {
      method: 'PUT', headers: authHeaders(token), body: { messages: { greeting: 'Oi! Aqui é a Tavares.' } }
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.messages.greeting, 'Oi! Aqui é a Tavares.');
    await restaurar();
  });

  it('a saudação personalizada abre o menu, e vazia volta à padrão', async () => {
    await asTenant(() => WaBotConfigService.saveConfig({ messages: { greeting: 'Oi! Aqui é a Tavares.' } }));
    try {
      const texto = await unicaResposta(ASSINANTE, 'oi');
      assert.match(texto, /^Oi! Aqui é a Tavares\./);
      assert.match(texto, /1 — 2ª via/);
    } finally {
      await restaurar();
    }
    assert.match(await unicaResposta(ASSINANTE, 'oi'), /^Olá! Sou o atendimento automático/);
  });

  it('uma opção desligada some do menu, e pedi-la traz o menu', async () => {
    await asTenant(() => WaBotConfigService.saveConfig({ options: { invoice: false } }));
    try {
      const menu = await unicaResposta(ASSINANTE, 'menu');
      assert.ok(!menu.includes('1 —'), 'a opção desligada apareceu no menu');
      assert.match(menu, /2 — Situação da conexão/);
      const pedido = await unicaResposta(ASSINANTE, 'segunda via do boleto');
      assert.ok(!pedido.includes(LINHA_DIGITAVEL), 'a fatura saiu com a opção desligada');
      assert.match(pedido, /2 — Situação da conexão/);
    } finally {
      await restaurar();
    }
  });

  it('sem a identificação por CPF, o número desconhecido volta ao aviso da etapa 1', async () => {
    await asTenant(() => WaBotConfigService.saveConfig({ options: { document: false } }));
    try {
      const texto = await unicaResposta(DESCONHECIDO, 'oi');
      assert.ok(!/CPF ou CNPJ/.test(texto), 'pediu o documento com a identificação desligada');
      assert.match(texto, /contrato para este número/);
    } finally {
      await restaurar();
    }
  });

  it('fora do horário, o pedido de atendente recebe o aviso de fora do expediente', async () => {
    await asTenant(() => WaBotConfigService.saveConfig({ hours: { enabled: true, week: fechado } }));
    try {
      const fora = await unicaResposta(ASSINANTE, 'quero falar com um atendente');
      assert.match(fora, /fora do horário/);
    } finally {
      await restaurar();
    }
    await asTenant(() => WaBotConfigService.saveConfig({ hours: { enabled: true, week: aberto } }));
    try {
      const dentro = await unicaResposta(ASSINANTE, 'quero falar com um atendente');
      assert.match(dentro, /Um atendente vai te responder/);
    } finally {
      await restaurar();
    }
  });

  it('o texto personalizado de fora do horário é o que sai', async () => {
    await asTenant(() => WaBotConfigService.saveConfig({
      hours: { enabled: true, week: fechado },
      messages: { outsideHours: 'Atendemos de seg a sex, 8h às 18h.' }
    }));
    try {
      assert.equal(await unicaResposta(ASSINANTE, 'atendente'), 'Atendemos de seg a sex, 8h às 18h.');
    } finally {
      await restaurar();
    }
  });
});

describe('o relatório do chatbot', () => {
  const relatorio = async (days = 7) => {
    const { status, body } = await call(`${panelUrl}/api/whatsapp/bot-report?days=${days}`, { headers: authHeaders(token) });
    assert.equal(status, 200, JSON.stringify(body));
    return body.data;
  };
  const ultimoEvento = async () => getDb()('wa_bot_events').orderBy('id', 'desc').first();

  it('cada resposta do bot deixa um evento com a intenção', async () => {
    await faturaEmMensagens(ASSINANTE, 'segunda via do boleto');
    assert.equal((await ultimoEvento()).intent, 'fatura');
    await unicaResposta(ASSINANTE, 'oi');
    assert.equal((await ultimoEvento()).intent, 'menu');
    await unicaResposta(DESCONHECIDO, 'boa noite');
    assert.equal((await ultimoEvento()).intent, 'askDocument');
  });

  it('conta as conversas, e só as sem humano depois como resolvidas pelo bot', async () => {
    await getDb()('wa_bot_events').del();
    await getDb()('audit_log').where({ action: 'whatsapp.bot_trust_unlock' }).del();
    await faturaEmMensagens(ASSINANTE, 'segunda via do boleto');
    await unicaResposta(DESCONHECIDO, 'boa noite');

    // Um operador responde a conversa do desconhecido depois do bot.
    const conversa = await conversaDe(DESCONHECIDO);
    const operador = await getDb()('users').orderBy('id').first();
    await insertReturningId('wa_messages', {
      conversation_id: conversa.id,
      direction: 'out',
      body: 'Oi, sou a Ana do suporte',
      is_note: false,
      delivery_status: 'sent',
      sent_by: operador.id,
      source: 'operator',
      created_at: new Date(Date.now() + 1000),
      updated_at: new Date(Date.now() + 1000)
    });

    const r = await relatorio();
    assert.equal(r.conversations, 2);
    assert.equal(r.resolvedWithoutHuman, 1);
    assert.equal(r.resolvedRate, 0.5);
    assert.equal(r.invoicesSent, 1);
    assert.equal(r.unlocks, 0);
    assert.equal(r.daily.length, 7);
    assert.equal(r.daily.at(-1).conversations, 2);
  });

  it('põe os pedidos de atendente na hora do fuso do provedor', async () => {
    await getDb()('wa_bot_events').del();
    const quando = new Date(Date.now() - 60 * 60 * 1000);
    await asTenant(() => tinsert('wa_bot_events', { conversation_id: null, intent: 'atendente', created_at: quando }));
    const esperada = Number(new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23'
    }).format(quando));
    const r = await relatorio();
    assert.equal(r.humanRequests, 1);
    assert.equal(r.humanRequestsByHour[esperada], 1);
  });

  it('fora do período não conta, e período desconhecido vira 7 dias', async () => {
    await getDb()('wa_bot_events').del();
    await asTenant(() => tinsert('wa_bot_events', {
      conversation_id: null, intent: 'fatura', created_at: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
    }));
    assert.equal((await relatorio(7)).invoicesSent, 0);
    assert.equal((await relatorio(30)).invoicesSent, 1);
    assert.equal((await relatorio(5)).days, 7);
  });
});

describe('o pedido de fatura só entrega a fatura dentro do prazo', () => {
  const pedir = async (texto) => {
    await limparFio(ASSINANTE);
    await receber(ASSINANTE, texto);
    return respostas(ASSINANTE);
  };
  const ultimoEvento = async () => getDb()('wa_bot_events').orderBy('id', 'desc').first();
  /** O que o cliente recebeu DEPOIS desta mensagem: o fio não é apagado, o passo mora nele. */
  const responder = async (texto) => {
    const antes = (await respostas(ASSINANTE)).length;
    await receber(ASSINANTE, texto);
    return (await respostas(ASSINANTE)).slice(antes);
  };
  const semCodigos = (saidas) => saidas.every((m) => !String(m).includes(LINHA_DIGITAVEL) && !String(m).includes(PIX));

  afterEach(async () => {
    vencimentoSgp = '10/10/2026';
    await asTenant(() => WaBotConfigService.saveConfig({ invoice: { leadDays: 5 } }));
  });

  it('manda a fatura que vence dentro do prazo', async () => {
    vencimentoSgp = emDias(3);
    const saidas = await pedir('segunda via do boleto');
    assert.equal(saidas.length, 3);
    assert.ok(saidas.includes(LINHA_DIGITAVEL));
  });

  it('fora do prazo só avisa a data e pergunta se quer agora, sem nenhum código', async () => {
    vencimentoSgp = emDias(10);
    const saidas = await pedir('segunda via do boleto');
    assert.equal(saidas.length, 1);
    assert.ok(semCodigos(saidas));
    assert.match(saidas[0], /não tem fatura em aberto agora/i);
    assert.ok(saidas[0].includes(vencimentoSgp), 'diz quando vence');
    assert.match(saidas[0], /Deseja receber a fatura agora\?/);
    assert.equal((await ultimoEvento()).intent, 'noOpenInvoice', 'o relatório não conta como 2ª via enviada');
  });

  it('com o "sim" logo depois, manda a fatura', async () => {
    vencimentoSgp = emDias(10);
    await pedir('segunda via do boleto');
    const saidas = await responder('sim');
    assert.equal(saidas.length, 3);
    assert.ok(saidas.includes(LINHA_DIGITAVEL));
    assert.equal((await ultimoEvento()).intent, 'fatura');
  });

  it('com "não", agradece e não manda nada; um novo "sim" já não vale', async () => {
    vencimentoSgp = emDias(10);
    await pedir('segunda via do boleto');
    const saidas = await responder('não, obrigado');
    assert.equal(saidas.length, 1);
    assert.ok(semCodigos(saidas));
    assert.ok(semCodigos(await responder('sim')), 'o passo acabou com o "não"');
  });

  it('o "sim" de uma conversa sem pergunta pendente não manda fatura', async () => {
    vencimentoSgp = emDias(10);
    const saidas = await pedir('sim');
    assert.ok(semCodigos(saidas));
  });

  it('o prazo configurado vale: 15 dias libera a de 10; 0 segura a de amanhã', async () => {
    vencimentoSgp = emDias(10);
    await asTenant(() => WaBotConfigService.saveConfig({ invoice: { leadDays: 15 } }));
    assert.equal((await pedir('segunda via do boleto')).length, 3);

    vencimentoSgp = emDias(1);
    await asTenant(() => WaBotConfigService.saveConfig({ invoice: { leadDays: 0 } }));
    assert.ok(semCodigos(await pedir('segunda via do boleto')));
  });

  it('a fatura vencida sai mesmo com prazo 0', async () => {
    await asTenant(() => WaBotConfigService.saveConfig({ invoice: { leadDays: 0 } }));
    assert.equal((await pedir('segunda via do boleto')).length, 3);
  });

  it('o prazo é validado pela rota', async () => {
    for (const leadDays of [-1, 31, 2.5, 'abc']) {
      const { status, body } = await call(`${panelUrl}/api/whatsapp/bot-config`, {
        method: 'PUT',
        headers: authHeaders(token),
        body: { invoice: { leadDays } }
      });
      assert.equal(status, 400, `leadDays ${leadDays}`);
      assert.equal(body.code, 'invalid_invoice_lead_days');
    }
    const ok = await call(`${panelUrl}/api/whatsapp/bot-config`, {
      method: 'PUT',
      headers: authHeaders(token),
      body: { invoice: { leadDays: 7 } }
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.invoice.leadDays, 7);
  });
});


describe('vários contratos no mesmo cadastro: o bot olha todos e pergunta qual', () => {
  const OUTRO = '4322';
  const DOC_ASSINANTE = '12345678909';
  const titulo = (valor, extra = {}) => ({
    numerodocumento: `T-${valor}`,
    valor,
    vencimento: emDias(2),
    status: 'Em aberto',
    linha_digitavel: LINHA_DIGITAVEL,
    pix: PIX,
    link: LINK_BOLETO,
    ...extra
  });
  const pedir = async (texto) => {
    await limparFio(ASSINANTE);
    await receber(ASSINANTE, texto);
    return respostas(ASSINANTE);
  };
  const responder = async (texto) => {
    const antes = (await respostas(ASSINANTE)).length;
    await receber(ASSINANTE, texto);
    return (await respostas(ASSINANTE)).slice(antes);
  };
  const ultimoEvento = async () => getDb()('wa_bot_events').orderBy('id', 'desc').first();
  let liberacoesAntes = 0;
  beforeEach(() => { liberacoesAntes = pedidosSgp.filter((p) => p.url.startsWith('/api/ura/liberacaopromessa')).length; });

  before(() => {
    CONTRATOS_SGP.push(
      { contratoId: CONTRACT, cpfcnpj: DOC_ASSINANTE, razaoSocial: 'João da Silva', contratoStatusDisplay: 'Ativo', bloqueado: false, endereco: 'Rua D, 1, Centro, Itaituba - PA' },
      { contratoId: OUTRO, cpfcnpj: DOC_ASSINANTE, razaoSocial: 'João da Silva', contratoStatusDisplay: 'Ativo', bloqueado: false, endereco: 'Rua E, 2, Centro, Santarém - PA' }
    );
  });
  // O telefone do assinante consta também no OUTRO contrato (e nos extras): é o
  // que dá a eles código e link (a restrição é por contrato).
  const telefoneNoContrato = async (...contratos) => {
    const tenantId = (await getDb()('tenants').first()).id;
    for (const contract of contratos) {
      // eslint-disable-next-line no-await-in-loop
      await getDb()('sgp_contacts').insert({ tenant_id: tenantId, contract, document: DOC_ASSINANTE, client_name: 'João da Silva', state: 'active', phone_e164: ASSINANTE });
    }
  };
  const semTelefoneNosContratos = () => getDb()('sgp_contacts').whereIn('contract', [OUTRO, '4323', '4324']).del();
  before(() => telefoneNoContrato(OUTRO, '4323', '4324'));
  after(semTelefoneNosContratos);
  after(() => {
    for (const id of [CONTRACT, OUTRO]) {
      const i = CONTRATOS_SGP.findIndex((c) => c.contratoId === id && c.cpfcnpj === DOC_ASSINANTE);
      if (i >= 0) CONTRATOS_SGP.splice(i, 1);
    }
    titulosPorContrato = null;
  });
  afterEach(() => { titulosPorContrato = null; titulosJaFalharam.clear(); });

  it('só o outro contrato do cadastro tem fatura: ela sai direto, sem perguntar', async () => {
    titulosPorContrato = { [CONTRACT]: [], [OUTRO]: [titulo('119,50')] };
    const saidas = await pedir('segunda via do boleto');
    assert.equal(saidas.length, 3, saidas.join(' | '));
    assert.ok(saidas[0].includes('119,50'));
    assert.ok(saidas[0].includes(`Contrato #${OUTRO}`), 'a fatura não diz de qual contrato é');
    assert.ok(saidas.includes(LINHA_DIGITAVEL));
    assert.equal((await ultimoEvento()).intent, 'fatura');
  });

  it('fatura em dois contratos: lista cada um (número, cidade, valor, vencimento) e não manda código', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    const saidas = await pedir('segunda via do boleto');
    assert.equal(saidas.length, 1, saidas.join(' | '));
    assert.ok(saidas[0].includes(`#${CONTRACT}`) && saidas[0].includes(`#${OUTRO}`));
    assert.ok(saidas[0].includes('129,90') && saidas[0].includes('119,50'));
    assert.ok(!saidas[0].includes(LINHA_DIGITAVEL) && !saidas[0].includes(PIX));
    assert.equal((await ultimoEvento()).intent, 'chooseInvoice');
  });

  it('responder com o número manda só a fatura daquele contrato', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    await pedir('segunda via do boleto');
    const saidas = await responder('2');
    assert.equal(saidas.length, 3, saidas.join(' | '));
    assert.ok(saidas[0].includes('119,50') && !saidas[0].includes('129,90'));
    assert.ok(saidas.includes(LINHA_DIGITAVEL));
  });

  it('"todos" manda a fatura de cada contrato, uma depois da outra', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    await pedir('segunda via do boleto');
    const saidas = await responder('todos');
    assert.equal(saidas.length, 8, saidas.join(' | '));
    assert.ok(saidas.some((m) => m.includes('129,90')) && saidas.some((m) => m.includes('119,50')));
  });

  it('outra coisa que não é número nem "todos" encerra a pergunta sem mandar código', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    await pedir('segunda via do boleto');
    const saidas = await responder('obrigado');
    assert.ok(saidas.every((m) => !m.includes(LINHA_DIGITAVEL) && !m.includes(PIX)), 'outro assunto não escolhe nada');
    const passo = await conversaDe(ASSINANTE);
    assert.equal(passo.bot_step, null, 'o passo acabou');
  });

  it('um número fora da lista repete a pergunta e mantém o passo, em vez de virar opção do menu', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    await pedir('segunda via do boleto');
    // "4" no menu é a liberação em confiança, e "3" o atendente com pausa de 4 h.
    // Duas repetições (`REPETICOES_DA_ESCOLHA`); a terceira já é o menu (teste abaixo).
    assert.equal(WaBotService.REPETICOES_DA_ESCOLHA, 2);
    for (const fora of ['4', '3']) {
      // eslint-disable-next-line no-await-in-loop
      const saidas = await responder(fora);
      assert.equal(saidas.length, 1, saidas.join(' | '));
      assert.ok(saidas[0].includes(`#${CONTRACT}`) && saidas[0].includes(`#${OUTRO}`), 'a pergunta de novo, com os contratos');
      assert.ok(!saidas[0].includes(LINHA_DIGITAVEL) && !saidas[0].includes(PIX));
      assert.match(saidas[0], /digite \*atendente\* para falar com uma pessoa/, 'a repetição diz a saída');
    }
    const conversa = await conversaDe(ASSINANTE);
    assert.equal(conversa.bot_step, WaBotService.PASSO_FATURA_CONTRATO, 'o passo continua');
    assert.equal(conversa.bot_paused_until, null, 'nenhuma pausa de atendente');
    assert.equal(pedidosSgp.filter((p) => p.url.startsWith('/api/ura/liberacaopromessa')).length, liberacoesAntes);
    // E a resposta certa, depois, ainda vale.
    const saidas = await responder('2');
    assert.ok(saidas[0].includes('119,50') && saidas.includes(LINHA_DIGITAVEL));
  });

  it('na terceira resposta fora da lista o passo acaba e sai o menu, sem liberar nem pausar', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    await pedir('segunda via do boleto');
    await responder('9');
    await responder('4');
    const saidas = await responder('4');
    assert.equal(saidas.length, 1, saidas.join(' | '));
    assert.match(saidas[0], /1 — /, 'o menu');
    assert.ok(!saidas[0].includes(`#${OUTRO}`), 'e não a mesma pergunta pela terceira vez');
    const conversa = await conversaDe(ASSINANTE);
    assert.equal(conversa.bot_step, null, 'o passo acabou');
    assert.equal(conversa.bot_paused_until, null);
    assert.equal(pedidosSgp.filter((p) => p.url.startsWith('/api/ura/liberacaopromessa')).length, liberacoesAntes, 'o "4" não virou liberação');
    assert.equal((await ultimoEvento()).intent, 'menu');
    // Fora do passo, o número volta a ser opção do menu.
    const depois = await responder('2');
    assert.ok(depois.every((m) => !m.includes(LINHA_DIGITAVEL)), 'o "2" já não escolhe contrato');
  });

  it('"atendente" no meio da pergunta passa para uma pessoa, como a repetição promete', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    await pedir('segunda via do boleto');
    await responder('9');
    const saidas = await responder('atendente');
    assert.equal(saidas.length, 1);
    const conversa = await conversaDe(ASSINANTE);
    assert.ok(conversa.bot_paused_until, 'a pausa de quem pediu um atendente');
    assert.equal((await ultimoEvento()).intent, 'atendente');
  });

  it('"tudo bem, obrigado" não é "tudo": nenhuma fatura sai', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    for (const frase of ['tudo bem, obrigado', 'todos os dias cai', 'ambos estão errados']) {
      // eslint-disable-next-line no-await-in-loop
      await pedir('segunda via do boleto');
      // eslint-disable-next-line no-await-in-loop
      const saidas = await responder(frase);
      assert.ok(saidas.length >= 1, `"${frase}" ficou sem resposta`);
      assert.ok(saidas.every((m) => !m.includes(LINHA_DIGITAVEL) && !m.includes(PIX)), `"${frase}" mandou fatura: ${saidas.join(' | ')}`);
    }
    // E a resposta inteira continua valendo, com pontuação e espaços.
    for (const frase of ['Todos!', ' as duas. ', 'AMBOS']) {
      // eslint-disable-next-line no-await-in-loop
      await pedir('segunda via do boleto');
      // eslint-disable-next-line no-await-in-loop
      const saidas = await responder(frase);
      assert.equal(saidas.length, 8, `"${frase}": ${saidas.join(' | ')}`);
    }
  });

  it('a mesma fatura não sai duas vezes em 5 minutos: o segundo pedido ouve que ela está logo acima', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    await pedir('segunda via do boleto');
    assert.equal((await responder('2')).length, 3);
    // De novo o mesmo contrato: a frase curta, e nenhum código.
    await responder('segunda via do boleto');
    let saidas = await responder('2');
    assert.equal(saidas.length, 1, saidas.join(' | '));
    assert.match(saidas[0], /Acabei de enviar/);
    assert.equal((await ultimoEvento()).intent, 'invoiceJustSent');
    assert.equal(INTENT_GROUP.invoiceJustSent, 'invoice');
    // "Todos" agora: a do contrato 2 acabou de sair e não se repete; a do 1, que
    // ainda não saiu, vai inteira (a linha do contrato, o resumo e os dois códigos).
    await responder('segunda via do boleto');
    saidas = await responder('todos');
    assert.equal(saidas.length, 4, saidas.join(' | '));
    assert.ok(saidas.some((m) => m.includes('129,90')) && saidas.every((m) => !m.includes('119,50')));
    assert.equal((await ultimoEvento()).intent, 'fatura');
  });

  it('pedir a mesma fatura de novo: uma frase curta; passados os 5 minutos, a fatura volta a sair', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [] };
    assert.equal((await pedir('segunda via do boleto')).length, 3);
    let saidas = await responder('me manda o pix');
    assert.equal(saidas.length, 1, saidas.join(' | '));
    assert.match(saidas[0], /Acabei de enviar/);
    assert.match(saidas[0], /atendente/, 'com a saída para uma pessoa');
    const conversa = await conversaDe(ASSINANTE);
    await getDb()('wa_messages').where({ conversation_id: conversa.id })
      .update({ created_at: new Date(Date.now() - WaBotService.FATURA_REPETIDA_MS - 60_000) });
    saidas = await responder('segunda via do boleto');
    assert.equal(saidas.length, 3, saidas.join(' | '));
    assert.ok(saidas.includes(LINHA_DIGITAVEL) && saidas.includes(PIX));
  });

  it('o envio que FALHOU de vez não conta como fatura enviada: o pedido seguinte a manda de novo', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [] };
    assert.equal((await pedir('segunda via do boleto')).length, 3);
    const conversa = await conversaDe(ASSINANTE);
    await getDb()('wa_messages').where({ conversation_id: conversa.id, direction: 'out' })
      .update({ delivery_status: 'failed', delivery_error: 'recusado pelo servidor' });
    const saidas = await responder('segunda via do boleto');
    assert.equal(saidas.length, 3, saidas.join(' | '));
    assert.ok(saidas.includes(PIX));
  });

  it('o envio SEM CONFIRMAÇÃO conta como fatura enviada: na fila com `echo_pending` e `failed` com `maybe_sent`', async () => {
    const estados = [
      // Texto do bot cuja tentativa pode ter saído: volta à fila e será repetido (regra do envio sem confirmação).
      { delivery_status: 'queued', delivery_error: `${RETRY_ECHO_MARK} | timed out` },
      { delivery_status: 'failed', delivery_error: `${UNCONFIRMED_MARK} | timed out` }
    ];
    for (const estado of estados) {
      titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [] };
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await pedir('segunda via do boleto')).length, 3, estado.delivery_error);
      // eslint-disable-next-line no-await-in-loop
      const fio = await conversaDe(ASSINANTE);
      // eslint-disable-next-line no-await-in-loop
      await getDb()('wa_messages').where({ conversation_id: fio.id, direction: 'out' }).update(estado);
      // eslint-disable-next-line no-await-in-loop
      const saidas = await responder('segunda via do boleto');
      assert.equal(saidas.length, 1, `${estado.delivery_error}: ${saidas.join(' | ')}`);
      assert.match(saidas[0], /Acabei de enviar/);
      assert.ok(saidas.every((m) => !m.includes(PIX) && !m.includes(LINHA_DIGITAVEL)), 'nenhum código de novo');
    }
  });

  it('a 1ª leitura do contrato vinculado falha e a repetição funciona: "sem fatura em aberto", e não um atendente', async () => {
    titulosPorContrato = { [CONTRACT]: 'erro-uma-vez', [OUTRO]: [] };
    const saidas = await pedir('segunda via do boleto');
    assert.equal(saidas.length, 1, saidas.join(' | '));
    assert.notEqual(saidas[0], 'Vou passar para um atendente.');
    assert.match(saidas[0], /não (encontrei|tem|há).*fatura|sem fatura|nenhuma fatura/i);
    assert.equal((await ultimoEvento()).intent, 'noOpenInvoice');
  });

  it('a repetição funciona, mas OUTRO contrato continua sem resposta: aí sim um atendente', async () => {
    titulosPorContrato = { [CONTRACT]: 'erro-uma-vez', [OUTRO]: 'erro' };
    const saidas = await pedir('segunda via do boleto');
    assert.deepEqual(saidas, ['Vou passar para um atendente.']);
  });

  it('a resposta atrasada (6 min depois) ainda escolhe o contrato: o passo vale 30 min', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    await pedir('segunda via do boleto');
    await getDb()('wa_conversations').where({ wa_phone_e164: ASSINANTE }).update({ bot_step_at: new Date(Date.now() - 6 * 60 * 1000) });
    const saidas = await responder('2');
    assert.equal(saidas.length, 3, saidas.join(' | '));
    assert.ok(saidas[0].includes('119,50'), 'a fatura do contrato 2, e não a opção 2 do menu (sinal)');
    assert.ok(WaBotService.PASSO_VALIDADE_MS >= 30 * 60 * 1000);
  });

  it('aceita o número real do contrato listado, não só o índice', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    await pedir('segunda via do boleto');
    const saidas = await responder(OUTRO);
    assert.equal(saidas.length, 3, saidas.join(' | '));
    assert.ok(saidas[0].includes('119,50') && !saidas[0].includes('129,90'));
    assert.ok(saidas[0].includes(`Contrato #${OUTRO}`));
  });

  it('no passo de escolha, o aviso de "fora do prazo" vai para o relatório como `noOpenInvoice`, e a pergunta ganha a etiqueta de financeiro', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    await pedir('segunda via do boleto');
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50', { vencimento: emDias(40) })] };
    const saidas = await responder('2');
    assert.match(saidas[0], /próxima fatura vence/);
    assert.equal((await ultimoEvento()).intent, 'noOpenInvoice', 'o mesmo mapeamento do caminho normal');
    assert.equal(INTENT_GROUP.chooseInvoice, 'invoice');
    assert.equal(INTENT_GROUP.chooseInvoice, INTENT_GROUP.noOpenInvoice);
  });

  describe('o telefone só consta num dos contratos do CPF: a restrição é por contrato', () => {
    const duas = () => ({ [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] });
    const comCodigo = (m) => m.includes(LINHA_DIGITAVEL) || m.includes(PIX) || TEM_LINK_BOLETO.test(m);
    before(semTelefoneNosContratos);
    after(() => telefoneNoContrato(OUTRO, '4323', '4324'));
    // Endereço em campos, para a lista ter cidade.
    const originais = new Map();
    before(async () => {
      for (const [id, cidade] of [[CONTRACT, 'Itaituba'], [OUTRO, 'Santarém']]) {
        const c = CONTRATOS_SGP.find((x) => x.contratoId === id && x.cpfcnpj === DOC_ASSINANTE);
        originais.set(c, c.endereco);
        c.endereco = { logradouro: 'Rua D', cidade };
      }
      await asTenant(() => WaSubscriberPanelService.forgetLookups());
    });
    after(async () => {
      for (const [c, endereco] of originais) c.endereco = endereco;
      await asTenant(() => WaSubscriberPanelService.forgetLookups());
    });

    it('"todos": o contrato do telefone sai completo; o irmão só com valor e vencimento', async () => {
      titulosPorContrato = duas();
      const pergunta = await pedir('segunda via do boleto');
      assert.ok(pergunta[0].includes('Itaituba'), pergunta[0]);
      assert.ok(!pergunta[0].includes('Santarém'), 'a cidade do contrato irmão não sai');
      const saidas = await responder('todos');
      assert.equal(saidas.length, 6, saidas.join(' | '));
      assert.equal(saidas.filter((m) => m === LINHA_DIGITAVEL).length, 1);
      assert.equal(saidas.filter((m) => m === PIX).length, 1);
      const doIrmao = saidas.at(-1);
      assert.ok(doIrmao.includes('119,50') && !comCodigo(doIrmao), doIrmao);
      assert.match(doIrmao, /telefone cadastrado no contrato/);
    });

    it('escolhendo o irmão, ou quando só ele tem fatura: só valor e vencimento', async () => {
      for (const titulos of [duas(), { [CONTRACT]: [], [OUTRO]: [titulo('119,50')] }]) {
        titulosPorContrato = titulos;
        // eslint-disable-next-line no-await-in-loop
        let saidas = await pedir('segunda via do boleto');
        // eslint-disable-next-line no-await-in-loop
        if (titulos[CONTRACT].length) saidas = await responder('2');
        assert.equal(saidas.length, 1, saidas.join(' | '));
        assert.ok(saidas[0].includes('119,50') && !comCodigo(saidas[0]), saidas[0]);
      }
    });

    it('conversa vinculada por um atendente (`operator`): os dois saem completos', async () => {
      titulosPorContrato = duas();
      const conversa = await fioVazio(ASSINANTE);
      await getDb()('wa_conversations').where({ id: conversa.id }).update({ contract: CONTRACT, bound_via: 'operator' });
      await receber(ASSINANTE, 'segunda via do boleto');
      const saidas = await responder('todos');
      assert.equal(saidas.filter((m) => m === LINHA_DIGITAVEL).length, 2, saidas.join(' | '));
    });
  });

  describe('com mais contratos no cadastro', () => {
    const EXTRAS = ['4323', '4324'];
    const esquecer = () => asTenant(() => WaSubscriberPanelService.forgetLookups());
    before(async () => {
      for (const id of EXTRAS) {
        CONTRATOS_SGP.push({ contratoId: id, cpfcnpj: DOC_ASSINANTE, razaoSocial: 'João da Silva', contratoStatusDisplay: 'Ativo', bloqueado: false, endereco: 'Rua F, 3' });
      }
      await esquecer();
    });
    after(async () => {
      for (const id of EXTRAS) {
        const i = CONTRATOS_SGP.findIndex((c) => c.contratoId === id);
        if (i >= 0) CONTRATOS_SGP.splice(i, 1);
      }
      await esquecer();
    });

    it('"todos" manda três e avisa quantos contratos ficaram de fora, e quais', async () => {
      titulosPorContrato = {
        [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')], 4323: [titulo('99,00')], 4324: [titulo('88,00')]
      };
      await pedir('segunda via do boleto');
      const saidas = await responder('todos');
      assert.equal(saidas.length, 13, saidas.join(' | '));
      assert.equal(saidas.filter((m) => m === LINHA_DIGITAVEL).length, 3, 'três faturas de uma vez');
      assert.match(saidas.at(-1), /mais 1 contrato/);
      assert.ok(saidas.at(-1).includes('#4324'), 'diz qual ficou de fora');
      assert.match(saidas.at(-1), /peça a fatura de novo/);
      assert.ok(saidas.every((m) => !m.includes('88,00')), 'a quarta fatura não saiu');
    });

    it('a leitura de um contrato falha e os outros não têm fatura: um atendente, e não "sem fatura em aberto"', async () => {
      titulosPorContrato = { [CONTRACT]: [], [OUTRO]: 'erro', 4323: [], 4324: [] };
      const saidas = await pedir('segunda via do boleto');
      assert.deepEqual(saidas, ['Vou passar para um atendente.']);
      assert.equal((await ultimoEvento()).intent, 'handoff');
    });

    it('a fatura de um contrato sai e a leitura de outro falha: a fatura, e um aviso curto do que ficou sem consultar', async () => {
      titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: 'erro', 4323: [], 4324: [] };
      const saidas = await pedir('segunda via do boleto');
      assert.equal(saidas.length, 4, saidas.join(' | '));
      assert.ok(saidas[0].includes('129,90') && saidas.includes(LINHA_DIGITAVEL));
      assert.match(saidas.at(-1), /Não consegui consultar/);
      assert.ok(saidas.at(-1).includes(`#${OUTRO}`));
      assert.equal((await ultimoEvento()).intent, 'fatura');
    });
  });

  it('o contrato escolhido com fatura ainda fora do prazo recebe o aviso dele, não "sem fatura"', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50')] };
    await pedir('segunda via do boleto');
    // Entre a pergunta e a resposta, a fatura do segundo contrato passou a vencer só daqui a 40 dias.
    titulosPorContrato = { [CONTRACT]: [titulo('129,90')], [OUTRO]: [titulo('119,50', { vencimento: emDias(40) })] };
    const saidas = await responder('2');
    assert.equal(saidas.length, 1, saidas.join(' | '));
    assert.match(saidas[0], /próxima fatura vence/);
    assert.ok(saidas[0].includes(`Contrato #${OUTRO}`));
    assert.ok(!saidas[0].includes(LINHA_DIGITAVEL) && !saidas[0].includes(PIX));
  });

  it('nenhuma fatura no prazo: o aviso do contrato vinculado diz qual é, com a oferta, sem reconsultar o SGP', async () => {
    titulosPorContrato = { [CONTRACT]: [titulo('129,90', { vencimento: emDias(40) })], [OUTRO]: [] };
    const antes = pedidosSgp.filter((p) => p.url.startsWith('/api/ura/titulos')).length;
    const saidas = await pedir('segunda via do boleto');
    const consultasDeTitulos = pedidosSgp.filter((p) => p.url.startsWith('/api/ura/titulos')).length - antes;
    assert.equal(saidas.length, 1, saidas.join(' | '));
    assert.match(saidas[0], /próxima fatura vence/);
    assert.ok(saidas[0].includes(`Contrato #${CONTRACT}`));
    assert.match(saidas[0], /Deseja receber a fatura agora/);
    assert.equal(consultasDeTitulos, 2, 'uma consulta por contrato, e nenhuma repetida');
  });
});

describe('quem só digitou o CPF de outra pessoa não recebe código, link nem libera', () => {
  const ultima = async (telefone) => (await respostas(telefone)).at(-1);
  const liberacoes = () => pedidosSgp.filter((p) => p.url.startsWith('/api/ura/liberacaopromessa'));
  const ligar = (valor) => asTenant(() => WhatsAppConfigService.saveConfig({ botUnlockEnabled: valor }));
  const semCodigos = (texto) => {
    for (const segredo of [LINHA_DIGITAVEL, PIX, LINK_BOLETO]) {
      assert.ok(!String(texto).includes(segredo), `vazou ${segredo.slice(0, 12)}…`);
    }
  };
  const todasAsSaidas = async (telefone) => (await respostas(telefone)).join('\n---\n');
  const ligadaPorCpf = async () => {
    await limparFio(DESCONHECIDO);
    await receber(DESCONHECIDO, `meu cpf é ${DOC_UM}`);
    const conversa = await conversaDe(DESCONHECIDO);
    assert.equal(conversa.contract, '7001');
    assert.equal(conversa.bound_via, 'document');
    return conversa;
  };

  it('menu: o 1 traz valor e vencimento e o motivo, sem PIX, linha nem link', async () => {
    await ligadaPorCpf();
    await receber(DESCONHECIDO, '1');
    const texto = await ultima(DESCONHECIDO);
    assert.ok(texto.includes('129,90'));
    assert.match(texto, /telefone cadastrado/);
    assert.match(texto, /atendente/);
    semCodigos(await todasAsSaidas(DESCONHECIDO));
    assert.equal((await ultimoEventoDe(DESCONHECIDO)).intent, 'fatura');
  });

  it('o aviso já vem junto com o menu da identificação', async () => {
    await ligadaPorCpf();
    assert.match(await ultima(DESCONHECIDO), /este número não é o cadastrado no contrato/);
  });

  it('texto livre: "segunda via", "pix" e "linha digitável" dão o mesmo', async () => {
    await ligadaPorCpf();
    for (const pedido of ['segunda via do boleto', 'manda o pix', 'me passa a linha digitável']) {
      // eslint-disable-next-line no-await-in-loop
      await receber(DESCONHECIDO, pedido);
    }
    semCodigos(await todasAsSaidas(DESCONHECIDO));
  });

  it('a liberação em confiança não é pedida ao SGP, nem pelo menu nem por texto', async () => {
    await ligar(true);
    try {
      await ligadaPorCpf();
      assert.ok(!(await ultima(DESCONHECIDO)).includes('4 —'), 'ofereceu a liberação');
      const antes = liberacoes().length;
      await receber(DESCONHECIDO, '4');
      await receber(DESCONHECIDO, 'quero liberar meu contrato');
      assert.match(await ultima(DESCONHECIDO), /telefone cadastrado/);
      assert.equal(liberacoes().length, antes, 'o desbloqueio foi pedido ao SGP');
      const trilha = await getDb()('audit_log').where({ action: 'whatsapp.bot_trust_unlock', subject_id: '7001' }).first();
      assert.ok(!trilha, 'a trilha registrou um desbloqueio');
    } finally {
      await ligar(false);
    }
  });

  it('com a liberação desligada, o "4" também não cai na fatura completa', async () => {
    await ligar(false);
    await ligadaPorCpf();
    await receber(DESCONHECIDO, '4');
    semCodigos(await todasAsSaidas(DESCONHECIDO));
  });

  it('a passagem para um atendente continua disponível', async () => {
    await ligadaPorCpf();
    await receber(DESCONHECIDO, 'atendente');
    const conversa = await conversaDe(DESCONHECIDO);
    assert.ok(new Date(conversa.bot_paused_until).getTime() > Date.now(), 'o bot não pausou');
  });

  it('o vínculo confirmado por um atendente volta a valer como o do telefone cadastrado', async () => {
    await ligadaPorCpf();
    await confirmarComoAtendente(DESCONHECIDO);
    await receber(DESCONHECIDO, '1');
    const saidas = await respostas(DESCONHECIDO);
    assert.ok(saidas.includes(LINHA_DIGITAVEL) && saidas.includes(PIX));
  });

  it('o telefone cadastrado do contrato, com ou sem o nono dígito, não é restringido', async () => {
    const { default: WaConversationService } = await import('../src/services/waConversationService.js');
    const conversa = await ligadaPorCpf();
    const como = async (telefone, contrato, via) => {
      await getDb()('wa_conversations').where({ id: conversa.id }).update({ wa_phone_e164: telefone, contract: contrato, bound_via: via });
      return asTenant(() => WaConversationService.isUntrustedDocumentBinding({ id: conversa.id }));
    };
    try {
      assert.equal(await como(DESCONHECIDO, CONTRACT, 'document'), true, 'outro número, só o CPF');
      assert.equal(await como(ASSINANTE, CONTRACT, 'document'), false, 'o número cadastrado');
      assert.equal(await como('559381110001', CONTRACT, 'document'), false, 'o cadastrado, sem o nono dígito');
      assert.equal(await como(ASSINANTE, '7001', 'document'), true, 'o número é de outro contrato');
      assert.equal(await como(DESCONHECIDO, CONTRACT, 'operator'), false, 'confirmado por atendente');
      assert.equal(await como(DESCONHECIDO, CONTRACT, null), false, 'ligado pelo telefone (não por CPF)');
    } finally {
      await getDb()('wa_conversations').where({ id: conversa.id }).update({ wa_phone_e164: DESCONHECIDO });
    }
  });

  describe('o modelo não consegue contornar', () => {
    const executar = async (name, args = {}, linkDoModelo = null) => {
      const { default: WaAiService } = await import('../src/services/waAiService.js');
      const conversation = await conversaDe(DESCONHECIDO);
      // O `link` chega da conversa, mas aqui é entregue já "sem restrição": a ferramenta tem de reler do banco.
      const link = linkDoModelo || { contract: conversation.contract, device_id: null, restrito: false };
      return asTenant(() => WaAiService.executar({ name, arguments: args }, { conversation, link }));
    };

    it('consultar_fatura anexa só o aviso, e diz ao modelo que nada de código sai', async () => {
      await ligadaPorCpf();
      for (const args of [{}, { todos: true }, { contrato: '7001' }]) {
        // eslint-disable-next-line no-await-in-loop
        const saida = await executar('consultar_fatura', args);
        semCodigos(JSON.stringify(saida));
        assert.ok(saida.anexo?.join(' ').includes('129,90'));
        assert.match(saida.paraModelo, /NENHUM código/);
      }
    });

    it('liberar_em_confianca não grava passo nem pede ao SGP, nem com o "sim" do cliente', async () => {
      await ligar(true);
      try {
        await ligadaPorCpf();
        const antes = liberacoes().length;
        const primeira = await executar('liberar_em_confianca');
        assert.match(primeira.paraModelo, /não é possível liberar/);
        await receber(DESCONHECIDO, 'sim');
        await executar('liberar_em_confianca');
        assert.equal((await conversaDe(DESCONHECIDO)).bot_step, null, 'gravou o passo de confirmação');
        assert.equal(liberacoes().length, antes);
      } finally {
        await ligar(false);
      }
    });

    it('identificar_cliente liga por documento, avisa o modelo e já devolve o link restrito', async () => {
      await limparFio(DESCONHECIDO);
      await receber(DESCONHECIDO, 'oi, preciso de ajuda com meu boleto');
      await receber(DESCONHECIDO, `meu cpf é ${DOC_UM}`);
      await getDb()('wa_conversations').where({ wa_phone_e164: DESCONHECIDO }).update({ contract: null, device_id: null, bound_via: null });
      const saida = await executar('identificar_cliente', { documento: DOC_UM }, { contract: null });
      assert.equal(saida.link.contract, '7001');
      assert.equal(saida.link.restrito, true);
      assert.match(saida.paraModelo, /NÃO envia códigos/);
    });
  });

  describe('queda, manutenção e cidade: quem só sabe o CPF não ganha nem marca nada', () => {
    const NOME_DO_NO = 'NO-SEGREDO-77';
    const PREVISAO = 'previsão-secreta-18h';
    let marcadas;
    let originais;
    const executar = async (name, args = {}, link = null) => {
      const { default: WaAiService } = await import('../src/services/waAiService.js');
      const conversation = await conversaDe(DESCONHECIDO);
      return asTenant(() => WaAiService.executar({ name, arguments: args }, { conversation, link: link || { contract: conversation.contract, device_id: 'ont-x', restrito: false } }));
    };
    const vazou = (texto) => /NO-SEGREDO|previsão-secreta/.test(String(texto));

    beforeEach(async () => {
      const { default: OutageIncidentService } = await import('../src/services/outageIncidentService.js');
      const { default: MaintenanceService } = await import('../src/services/maintenanceService.js');
      originais = {
        OutageIncidentService, MaintenanceService,
        o: [OutageIncidentService.openForDevice, OutageIncidentService.markAsked],
        m: [MaintenanceService.activeForDevice, MaintenanceService.markAsked, MaintenanceService.textos]
      };
      marcadas = [];
      OutageIncidentService.openForDevice = async () => ({ affected_id: 11, node_name: NOME_DO_NO, node_id: 1, eta_text: PREVISAO });
      OutageIncidentService.markAsked = async (id, fone) => { marcadas.push(['queda', id, fone]); };
      MaintenanceService.activeForDevice = async () => ({ affected_id: 22 });
      MaintenanceService.markAsked = async (id, fone) => { marcadas.push(['manutencao', id, fone]); };
      MaintenanceService.textos = async () => ({ bot: `manutenção ${NOME_DO_NO} ${PREVISAO}` });
    });
    afterEach(() => {
      const { OutageIncidentService, MaintenanceService, o, m } = originais;
      [OutageIncidentService.openForDevice, OutageIncidentService.markAsked] = o;
      [MaintenanceService.activeForDevice, MaintenanceService.markAsked, MaintenanceService.textos] = m;
    });

    it('menu "2" restrito: recusa genérica, sem markAsked, sem nó nem previsão', async () => {
      const conversa = await ligadaPorCpf();
      await getDb()('wa_conversations').where({ id: conversa.id }).update({ device_id: 'ont-x' });
      await receber(DESCONHECIDO, '2');
      const texto = await ultima(DESCONHECIDO);
      assert.match(texto, /telefone cadastrado/);
      assert.ok(!vazou(await todasAsSaidas(DESCONHECIDO)));
      assert.deepEqual(marcadas, []);
    });

    it('texto livre restrito ("estou sem internet"): idem', async () => {
      const conversa = await ligadaPorCpf();
      await getDb()('wa_conversations').where({ id: conversa.id }).update({ device_id: 'ont-x' });
      await receber(DESCONHECIDO, 'estou sem internet, o sinal caiu');
      assert.ok(!vazou(await todasAsSaidas(DESCONHECIDO)));
      assert.deepEqual(marcadas, []);
    });

    it('ferramenta consultar_conexao restrita: nada marcado, nada revelado', async () => {
      await ligadaPorCpf();
      const saida = await executar('consultar_conexao');
      assert.ok(!vazou(saida.paraModelo));
      assert.match(saida.paraModelo, /atendente/);
      assert.deepEqual(marcadas, []);
    });

    it('o titular (vínculo de atendente) continua recebendo a queda e marcando', async () => {
      const conversa = await ligadaPorCpf();
      await getDb()('wa_conversations').where({ id: conversa.id }).update({ device_id: 'ont-x', bound_via: 'operator' });
      const saida = await executar('consultar_conexao');
      assert.ok(vazou(saida.paraModelo), 'o titular deixou de ver a manutenção');
      assert.ok(marcadas.length >= 1);
    });

    it('a lista de contratos da IA não leva a cidade quando restrito, e leva quando confiável', async () => {
      const { default: WaAiService } = await import('../src/services/waAiService.js');
      const { default: WaBotService } = await import('../src/services/waBotService.js');
      const original = WaBotService.pedidoDeFaturaDoCadastro;
      const opcoes = [{ contract: '8001', city: 'Cidade-Secreta', amount: 10, dueDate: '2030-01-01' }];
      WaBotService.pedidoDeFaturaDoCadastro = async () => ({ intent: 'chooseInvoice', opcoes, partes: [] });
      try {
        const conversa = await ligadaPorCpf();
        const restrito = await executar('consultar_fatura');
        assert.ok(!restrito.paraModelo.includes('Cidade-Secreta'));
        assert.ok(restrito.paraModelo.includes('8001'));
        await getDb()('wa_conversations').where({ id: conversa.id }).update({ bound_via: 'operator' });
        const confiavel = await executar('consultar_fatura');
        assert.ok(confiavel.paraModelo.includes('Cidade-Secreta'));
      } finally {
        WaBotService.pedidoDeFaturaDoCadastro = original;
      }
      assert.ok(WaAiService);
    });

    it('escolha de contrato pelo documento: contrato e situação, sem endereço', async () => {
      await limparFio(DESCONHECIDO);
      await receber(DESCONHECIDO, DOC_DOIS);
      const texto = await ultima(DESCONHECIDO);
      assert.ok(texto.includes('7101') && texto.includes('7102'));
      assert.ok(!/Rua [BC]/.test(texto), texto);
    });
  });

  describe('o teto por documento: limpeza e corrida', () => {
    const chaveDe = async () => getDb()('app_state').where('key', 'like', 'wa_doc_cap:%');
    const conv = (id, extra = {}) => ({ id, wa_phone_e164: `55930000${String(id).padStart(5, '0')}`, ...extra });

    it('apaga linhas mais velhas que a janela', async () => {
      await getDb()('app_state').where('key', 'like', 'wa_doc_cap:%').del();
      await asTenant(() => tinsert('app_state', { key: 'wa_doc_cap:velha:1', value: 'x', updated_at: new Date(Date.now() - 2 * 24 * 3600 * 1000) }));
      await asTenant(() => WaBotService.documentoEsgotado(conv(9001), '52998224725'));
      const chaves = (await chaveDe()).map((l) => l.key);
      assert.ok(!chaves.includes('wa_doc_cap:velha:1'), 'a linha velha ficou');
      assert.equal(chaves.length, 1);
    });

    // A falha da limpeza é provocada com um gatilho na sintaxe do SQLite; a regra testada não depende do banco.
    it('com a limpeza falhando, a vaga vencida volta a valer', { skip: (process.env.TEST_DB_CLIENT || 'sqlite3') !== 'sqlite3' }, async () => {
      await getDb()('app_state').where('key', 'like', 'wa_doc_cap:%').del();
      for (const id of [9301, 9302, 9303]) {
        // eslint-disable-next-line no-await-in-loop
        await asTenant(() => WaBotService.documentoEsgotado(conv(id), '52998224725'));
      }
      const vencida = new Date(Date.now() - 2 * 24 * 3600 * 1000);
      await getDb()('app_state').where('key', 'like', 'wa_doc_cap:%').update({ updated_at: vencida });
      // Uma linha que o banco se recusa a apagar derruba a limpeza em bloco inteira.
      await asTenant(() => tinsert('app_state', { key: 'wa_doc_cap:presa:1', value: 'x', updated_at: vencida }));
      await getDb().raw(`CREATE TRIGGER wa_cap_presa BEFORE DELETE ON app_state
        WHEN OLD.key = 'wa_doc_cap:presa:1' BEGIN SELECT RAISE(ABORT, 'limpeza falhou'); END`);
      try {
        for (const id of [9304, 9305, 9306]) {
          // eslint-disable-next-line no-await-in-loop
          assert.equal(await asTenant(() => WaBotService.documentoEsgotado(conv(id), '52998224725')), false, String(id));
        }
        // E o teto continua valendo.
        assert.equal(await asTenant(() => WaBotService.documentoEsgotado(conv(9307), '52998224725')), true);
      } finally {
        await getDb().raw('DROP TRIGGER wa_cap_presa');
        await getDb()('app_state').where('key', 'like', 'wa_doc_cap:%').del();
      }
    });

    it('conversas simultâneas no mesmo documento: nunca passa de MAX, e as demais são barradas', async () => {
      await getDb()('app_state').where('key', 'like', 'wa_doc_cap:%').del();
      const ids = [9101, 9102, 9103, 9104, 9105, 9106];
      const resultados = await Promise.all(ids.map((id) => asTenant(() => WaBotService.documentoEsgotado(conv(id), '11144477735'))));
      assert.equal(resultados.filter((r) => r === false).length, WaBotService.MAX_CONVERSAS_POR_DOCUMENTO);
      assert.equal((await chaveDe()).length, WaBotService.MAX_CONVERSAS_POR_DOCUMENTO);
      // Quem já está dentro continua passando.
      const dentro = ids.find((id, i) => resultados[i] === false);
      assert.equal(await asTenant(() => WaBotService.documentoEsgotado(conv(dentro), '11144477735')), false);
    });

    it('intercalação ruim: quem chega depois com chave "menor" nunca faz passar o MAX+1º', async () => {
      // O MySQL grava `updated_at` em segundos, então as conversas que chegam juntas
      // empatam nele; com ordem só por (updated_at, chave), uma conversa que grava
      // DEPOIS mas tem chave menor passava a ficar entre as MAX primeiras sem tirar
      // quem já tinha passado: 4 passavam. Aqui a intercalação é forçada (todas
      // conferem o teto vazio, depois gravam uma de cada vez, da maior chave à menor)
      // com o instante fixo, para valer em qualquer banco.
      await getDb()('app_state').where('key', 'like', 'wa_doc_cap:%').del();
      const { default: AS } = await import('../src/models/AppState.js');
      const original = AS.insertIfMissing;
      const ordem = [9206, 9205, 9204, 9203]; // da chave maior para a menor
      const fixo = new Date(Math.floor(Date.now() / 1000) * 1000);
      const terminou = new Map(ordem.map((id) => [id, Promise.withResolvers()]));
      const jaGravou = new Set();
      let chegaram = 0;
      let liberar;
      const todasChegaram = new Promise((resolve) => { liberar = resolve; setTimeout(resolve, 200); });
      AS.insertIfMissing = async function intercalado(key, value) {
        if (String(key).startsWith('wa_doc_cap:')) {
          const id = Number(String(key).split(':').pop());
          const dono = Number(value) || id;
          if (!jaGravou.has(dono)) {
            jaGravou.add(dono);
            chegaram += 1;
            if (chegaram === ordem.length) liberar();
            await todasChegaram;
            const anterior = ordem[ordem.indexOf(dono) - 1];
            if (anterior) await terminou.get(anterior).promise;
          }
        }
        if ((await AS.get(key)) !== null) return false;
        await tinsert('app_state', { key, value, updated_at: fixo });
        return true;
      };
      try {
        const resultados = await Promise.all(ordem.map(async (id) => {
          try { return await asTenant(() => WaBotService.documentoEsgotado(conv(id), '11144477735')); } finally { terminou.get(id).resolve(); }
        }));
        assert.equal(resultados.filter((r) => r === false).length, WaBotService.MAX_CONVERSAS_POR_DOCUMENTO, JSON.stringify(resultados));
        assert.equal((await chaveDe()).length, WaBotService.MAX_CONVERSAS_POR_DOCUMENTO);
      } finally {
        AS.insertIfMissing = original;
      }
    });

    it('quem escreve do telefone do contrato nunca é barrado, mesmo com o teto cheio', async () => {
      await getDb()('app_state').where('key', 'like', 'wa_doc_cap:%').del();
      for (const id of [9201, 9202, 9203]) {
        // eslint-disable-next-line no-await-in-loop
        await asTenant(() => WaBotService.documentoEsgotado(conv(id), '52998224725'));
      }
      assert.equal(await asTenant(() => WaBotService.documentoEsgotado(conv(9204), '52998224725')), true);
      const titular = await getDb()('wa_conversations').where({ wa_phone_e164: ASSINANTE }).first()
        || { id: 9205, wa_phone_e164: ASSINANTE };
      assert.equal(await asTenant(() => WaBotService.documentoEsgotado({ ...titular, unlinked_at: null }, '52998224725')), false);
    });
  });

  describe('o teto por documento, entre conversas', () => {
    const consultas = () => pedidosSgp.filter((p) => p.url.startsWith('/api/ura/consultacliente'));
    const tels = ['5593981118801', '5593981118802', '5593981118803'];

    it('a 4ª conversa diferente no mesmo CPF vai para um atendente, sem consulta ao SGP', async () => {
      await limparFio(DESCONHECIDO);
      for (const tel of tels) {
        // eslint-disable-next-line no-await-in-loop
        await limparFio(tel, { manterTeto: true });
        // eslint-disable-next-line no-await-in-loop
        await receber(tel, DOC_UM);
        // eslint-disable-next-line no-await-in-loop
        assert.equal((await conversaDe(tel)).contract, '7001');
      }
      const antes = consultas().length;
      await receber(DESCONHECIDO, DOC_UM);
      assert.match(await ultima(DESCONHECIDO), /consultado por conversas demais/);
      assert.equal(consultas().length, antes, 'o 4º número chegou ao SGP');
      const conversa = await conversaDe(DESCONHECIDO);
      assert.equal(conversa.contract, null);
      assert.ok(new Date(conversa.bot_paused_until).getTime() > Date.now());
      for (const tel of tels) {
        // eslint-disable-next-line no-await-in-loop
        await limparFio(tel, { manterTeto: true });
      }
    });

    it('a mesma conversa repetindo o documento conta uma vez só, e o teto é por documento', async () => {
      await limparFio(DESCONHECIDO);
      await receber(DESCONHECIDO, DOC_DOIS);
      await getDb()('wa_conversations').where({ wa_phone_e164: DESCONHECIDO }).update({ bot_step: 'aguardando_documento', bot_step_data: null });
      await receber(DESCONHECIDO, DOC_DOIS);
      const chaves = await getDb()('app_state').where('key', 'like', 'wa_doc_cap:%');
      assert.equal(chaves.length, 1);
      assert.ok(!chaves[0].key.includes(DOC_DOIS) && !chaves[0].value.includes(DOC_DOIS), 'o documento foi guardado');
      // Uma linha por (documento, conversa): `wa_doc_cap:<hmac>:<id da conversa>`.
      assert.match(chaves[0].key, /^wa_doc_cap:[0-9a-f]{48}:\d+$/);
    });
  });

  describe('o contador de tentativas é atômico', () => {
    it('três tentativas simultâneas contam três, e a janela vencida recomeça em 1', async () => {
      const { default: WaConversation } = await import('../src/models/WaConversation.js');
      await limparFio(DESCONHECIDO);
      await receber(DESCONHECIDO, 'oi');
      const conversa = await conversaDe(DESCONHECIDO);
      await Promise.all([1, 2, 3].map(() => asTenant(() => WaConversation.countDocumentAttempt(conversa.id, { windowMs: WaBotService.JANELA_TENTATIVAS_MS }))));
      assert.equal((await conversaDe(DESCONHECIDO)).bot_doc_attempts, 3);
      await getDb()('wa_conversations').where({ id: conversa.id })
        .update({ bot_doc_window_at: new Date(Date.now() - WaBotService.JANELA_TENTATIVAS_MS - 60_000) });
      const { attempts } = await asTenant(() => WaConversation.countDocumentAttempt(conversa.id, { windowMs: WaBotService.JANELA_TENTATIVAS_MS }));
      assert.equal(attempts, 1);
    });
  });
});

describe('o cadastro é o do link, nunca o da conversa ligada a outro contrato', () => {
  const TERCEIRO = '7101';
  const DEVICE_TERCEIRO = 'bot-device-terceiro';
  const esquecer = () => asTenant(() => WaSubscriberPanelService.forgetLookups());

  before(async () => {
    // O contrato do terceiro tem ONT no painel: é por ela que a busca antiga chegava ao CPF dele.
    await insertReturningId('sgp_links', {
      device_id: DEVICE_TERCEIRO,
      contract: TERCEIRO,
      client_name: 'Pedro Lima',
      document: DOC_DOIS,
      login: 'pedro@provedor',
      state: 'active',
      link_mode: 'manual',
      phone_e164: '5593981117777'
    });
    await esquecer();
  });
  after(async () => {
    await getDb()('sgp_links').where({ device_id: DEVICE_TERCEIRO }).del();
    await limparFio(ASSINANTE);
    await esquecer();
  });

  it('conversa ligada por CPF digitado ao contrato de outro titular: nenhum código nem link dos contratos dele sai pelo telefone do assinante', async () => {
    const conversa = await fioVazio(ASSINANTE);
    // O telefone é do contrato 4321; a conversa ficou ligada, por um CPF digitado, ao 7101 (de outro titular).
    await getDb()('wa_conversations').where({ id: conversa.id }).update({ contract: TERCEIRO, device_id: null, bound_via: 'document' });

    await receber(ASSINANTE, 'segunda via do boleto');
    let saidas = await respostas(ASSINANTE);
    assert.ok(saidas.length >= 1, 'o bot respondeu');
    const semCodigo = (lista) => lista.every((m) => !m.includes(LINHA_DIGITAVEL) && !m.includes(PIX) && !TEM_LINK_BOLETO.test(m));
    assert.ok(semCodigo(saidas), saidas.join(' | '));
    assert.ok(saidas.every((m) => !m.includes('Rua B') && !m.includes('Rua C')), 'nem o endereço do terceiro');

    // Mesmo escolhendo um contrato da lista, ou pedindo todos: só valor e vencimento, como para quem só digitou o CPF.
    await receber(ASSINANTE, '1');
    await receber(ASSINANTE, 'todos');
    saidas = await respostas(ASSINANTE);
    assert.ok(semCodigo(saidas), saidas.join(' | '));
  });

  describe('vínculo sem marca (`bound_via` nulo: anterior à 0125, ou telefone corrigido depois) num contrato que não é o do telefone', () => {
    const semCodigo = (lista) => lista.every((m) => !m.includes(LINHA_DIGITAVEL) && !m.includes(PIX) && !TEM_LINK_BOLETO.test(m));
    const liberacoes = () => pedidosSgp.filter((p) => p.url.startsWith('/api/ura/liberacaopromessa')).length;
    const ligarLiberacao = (valor) => asTenant(() => WhatsAppConfigService.saveConfig({ botUnlockEnabled: valor }));
    const ligadaAoTerceiro = async (via) => {
      const conversa = await fioVazio(ASSINANTE);
      await getDb()('wa_conversations').where({ id: conversa.id }).update({ contract: TERCEIRO, device_id: null, bound_via: via });
      return conversa;
    };

    it('nenhum código de pagamento nem link do terceiro sai: nem no pedido, nem escolhendo, nem com "todos"', async () => {
      await ligadaAoTerceiro(null);
      await receber(ASSINANTE, 'segunda via do boleto');
      await receber(ASSINANTE, '1');
      await receber(ASSINANTE, 'todos');
      await receber(ASSINANTE, 'me manda o pix');
      const saidas = await respostas(ASSINANTE);
      assert.ok(saidas.length >= 4, 'o bot respondeu a cada pedido');
      assert.ok(semCodigo(saidas), saidas.join(' | '));
      assert.ok(saidas.every((m) => !m.includes('Rua B') && !m.includes('Rua C')), 'nem o endereço do terceiro');
    });

    it('sinal e liberação em confiança também não: a recusa de quem não é o número do contrato', async () => {
      await ligarLiberacao(true);
      try {
        await ligadaAoTerceiro(null);
        const antes = liberacoes();
        await receber(ASSINANTE, 'estou sem internet');
        await receber(ASSINANTE, 'quero liberar em confiança');
        await receber(ASSINANTE, '4');
        const saidas = await respostas(ASSINANTE);
        assert.equal(saidas.length, 3, saidas.join(' | '));
        for (const m of saidas) assert.match(m, /telefone cadastrado|atendente/i, m);
        assert.ok(saidas.every((m) => !/dBm|online|conex[aã]o est[aá]/i.test(m)), 'nada do equipamento');
        assert.equal(liberacoes(), antes, 'nada foi pedido ao SGP');
      } finally {
        await ligarLiberacao(false);
      }
    });

    it('`isUntrustedBinding`: só o atendente ou o telefone no cadastro do contrato dão confiança', async () => {
      const { default: WaConversationService } = await import('../src/services/waConversationService.js');
      const conversa = await ligadaAoTerceiro(null);
      const como = async (telefone, contrato, via) => {
        await getDb()('wa_conversations').where({ id: conversa.id }).update({ wa_phone_e164: telefone, contract: contrato, bound_via: via });
        return asTenant(() => WaConversationService.isUntrustedBinding({ id: conversa.id }));
      };
      try {
        assert.equal(await como(ASSINANTE, TERCEIRO, null), true, 'o telefone é de outro contrato');
        assert.equal(await como(ASSINANTE, TERCEIRO, 'document'), true);
        assert.equal(await como(ASSINANTE, TERCEIRO, 'operator'), false, 'o atendente conferiu');
        assert.equal(await como(ASSINANTE, CONTRACT, null), false, 'o próprio contrato do telefone');
        assert.equal(await como('5593981117777', TERCEIRO, null), false, 'o telefone do próprio terceiro');
        assert.equal(await como(DESCONHECIDO, TERCEIRO, null), false, 'número que o cadastro não conhece: como era');
        assert.equal(await como(DESCONHECIDO, TERCEIRO, 'document'), true);
      } finally {
        await getDb()('wa_conversations').where({ id: conversa.id }).update({ wa_phone_e164: ASSINANTE });
      }
    });

    it('o vínculo feito por um atendente (`operator`) continua entregando a fatura do contrato da conversa', async () => {
      await ligadaAoTerceiro('operator');
      // O cadastro do terceiro tem dois contratos: o bot pergunta qual, e o "1" traz a fatura com os códigos.
      await receber(ASSINANTE, 'segunda via do boleto');
      await receber(ASSINANTE, '1');
      const saidas = await respostas(ASSINANTE);
      assert.ok(saidas.includes(LINHA_DIGITAVEL) && saidas.includes(PIX), saidas.join(' | '));
    });

    it('o telefone que consta no cadastro do contrato da conversa continua recebendo, mesmo resolvendo para outro', async () => {
      // O mesmo número na ficha (sem ONT) do contrato do terceiro: é um telefone dele também.
      const tenantId = (await getDb()('tenants').first()).id;
      await getDb()('sgp_contacts').insert({
        tenant_id: tenantId, contract: TERCEIRO, document: DOC_DOIS, client_name: 'Pedro Lima', state: 'active', phone_e164: ASSINANTE
      });
      try {
        await ligadaAoTerceiro(null);
        await receber(ASSINANTE, 'segunda via do boleto');
        await receber(ASSINANTE, '1');
        const saidas = await respostas(ASSINANTE);
        assert.ok(saidas.includes(LINHA_DIGITAVEL) && saidas.includes(PIX), saidas.join(' | '));
      } finally {
        await getDb()('sgp_contacts').where({ contract: TERCEIRO }).del();
      }
    });
  });

  it('sem conversa ligada a outro contrato, o assinante segue recebendo a fatura do contrato do telefone', async () => {
    const saidas = await faturaEmMensagens(ASSINANTE, 'segunda via do boleto');
    assert.ok(saidas.includes(LINHA_DIGITAVEL));
  });
});

describe('o prazo da fatura (`invoice.leadDays`) conta o dia no fuso do provedor', () => {
  it('às 22 h de Brasília ainda é o dia anterior: a fatura não sai um dia antes do `liberaEm` informado', () => {
    const aberta = { id: 'f', dueDate: '2026-12-07', paid: false };
    // 01:00 UTC do dia 2 = 22:00 do dia 1 em São Paulo.
    const noite = faturaParaPedido([aberta], new Date('2026-12-02T01:00:00Z'), 5);
    assert.equal(noite.fatura, null, 'no dia 1 (Brasília) ainda faltam 6 dias');
    assert.equal(noite.liberaEm, '2026-12-02');
    // Às 03:00 UTC do dia 2 já é dia 2 em São Paulo (00:00): agora sai.
    const liberada = faturaParaPedido([aberta], new Date('2026-12-02T03:00:00Z'), 5);
    assert.equal(liberada.fatura?.dueDate, '2026-12-07');
    // E a que vence "hoje" em Brasília conta como vencida mesmo com o dia UTC já virado.
    const hoje = faturaParaPedido([{ id: 'g', dueDate: '2026-12-01', paid: false }], new Date('2026-12-02T01:00:00Z'), 0);
    assert.equal(hoje.fatura?.dueDate, '2026-12-01');
  });
});

describe('o prazo da fatura usa o fuso CONFIGURADO do provedor (`hours.timezone`), não só o de São Paulo', () => {
  after(async () => {
    vencimentoSgp = '10/10/2026';
    await asTenant(() => WaBotConfigService.saveConfig({ hours: { timezone: 'America/Sao_Paulo' }, invoice: { leadDays: 5 } }));
  });

  it('00:30 em Brasília ainda é 23:30 da véspera em Manaus: lá a fatura só sai no dia seguinte', async (t) => {
    // Amanhã, 03:30 UTC: dia D em São Paulo (00:30), dia D-1 em Manaus (23:30).
    const amanha = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const instante = Date.UTC(amanha.getUTCFullYear(), amanha.getUTCMonth(), amanha.getUTCDate(), 3, 30, 0);
    const d = new Date(instante);
    const venc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 5));
    const dd = (n) => String(n).padStart(2, '0');
    vencimentoSgp = `${dd(venc.getUTCDate())}/${dd(venc.getUTCMonth() + 1)}/${venc.getUTCFullYear()}`;
    const diaD = d.toISOString().slice(0, 10);
    await asTenant(() => WaBotConfigService.saveConfig({ invoice: { leadDays: 5 } }));

    t.mock.timers.enable({ apis: ['Date'], now: instante });
    try {
      await asTenant(() => WaBotConfigService.saveConfig({ hours: { timezone: 'America/Manaus' } }));
      const emManaus = await asTenant(() => WaBotService.pedidoDeFatura({ contract: CONTRACT, device_id: DEVICE_ID }));
      assert.equal(emManaus.intent, 'invoiceNotYet', 'em Manaus ainda faltam 6 dias');
      assert.equal(emManaus.proxima.liberaEm, diaD, 'e o dia informado é o dia D');
      assert.ok(emManaus.partes.every((m) => !m.includes(PIX) && !m.includes(LINHA_DIGITAVEL)));

      await asTenant(() => WaBotConfigService.saveConfig({ hours: { timezone: 'America/Sao_Paulo' } }));
      const emSaoPaulo = await asTenant(() => WaBotService.pedidoDeFatura({ contract: CONTRACT, device_id: DEVICE_ID }));
      assert.equal(emSaoPaulo.intent, 'fatura', 'em São Paulo já é o dia D: faltam 5');
      assert.ok(emSaoPaulo.partes.includes(PIX));

      // Uma hora depois (04:30 UTC) já é o dia D em Manaus também.
      t.mock.timers.setTime(instante + 60 * 60 * 1000);
      await asTenant(() => WaBotConfigService.saveConfig({ hours: { timezone: 'America/Manaus' } }));
      const depois = await asTenant(() => WaBotService.pedidoDeFatura({ contract: CONTRACT, device_id: DEVICE_ID }));
      assert.equal(depois.intent, 'fatura');
    } finally {
      t.mock.timers.reset();
    }
  });
});

async function ultimoEventoDe(telefone) {
  const conversa = await conversaDe(telefone);
  return getDb()('wa_bot_events').where({ conversation_id: conversa.id }).orderBy('id', 'desc').first();
}

describe('o mesmo LID passa a chegar com outro telefone', () => {
  const LID = '140076734400001';
  const porLid = async (texto, telefone = null) => {
    contadorDeIds += 1;
    await hook({
      event: 'messages.upsert',
      instance: INSTANCE,
      data: {
        key: {
          remoteJid: `${LID}@lid`,
          fromMe: false,
          id: `LID-${contadorDeIds}`,
          ...(telefone ? { senderPn: `${telefone}@s.whatsapp.net` } : {})
        },
        pushName: 'Cliente',
        message: { conversation: texto },
        messageType: 'conversation',
        messageTimestamp: 1739990000
      }
    });
    await waInboundIdle();
  };
  const doLid = () => getDb()('wa_conversations').where((q) => q.where({ wa_lid: LID })
    .orWhere('external_thread_id', `${LID}@lid`).orWhere({ wa_phone_e164: ASSINANTE })).orderBy('id');
  const saidasDe = (id) => getDb()('wa_messages').where({ conversation_id: id, direction: 'out' }).orderBy('id').pluck('body');
  const limpar = async () => {
    await limparFio(ASSINANTE);
    await limparFio(DESCONHECIDO);
    for (const c of await getDb()('wa_conversations').where({ wa_lid: LID })) {
      await getDb()('wa_messages').where({ conversation_id: c.id }).del();
      await getDb()('wa_conversations').where({ id: c.id }).del();
    }
  };
  beforeEach(limpar);
  after(limpar);

  it('a resposta vai para o número que escreveu, numa conversa nova e sem os dados do antigo', async () => {
    await porLid('segunda via do boleto', ASSINANTE);
    const [antiga] = await doLid();
    assert.equal(antiga.contract, CONTRACT);
    const antes = await saidasDe(antiga.id);
    assert.ok(antes.includes(PIX));

    await porLid('segunda via do boleto', DESCONHECIDO);
    const nova = await conversaDe(DESCONHECIDO);
    assert.ok(nova && nova.id !== antiga.id, 'sem conversa para o número novo');
    assert.equal(nova.contract, null);
    assert.equal(nova.wa_lid, LID);
    const novas = await saidasDe(nova.id);
    assert.ok(novas.length >= 1, 'quem escreveu ficou sem resposta');
    assert.ok(novas.every((m) => !m.includes(PIX) && !m.includes(LINHA_DIGITAVEL) && !TEM_LINK_BOLETO.test(m)), novas.join(' | '));
    assert.deepEqual(await saidasDe(antiga.id), antes, 'algo mais saiu para o número antigo');
    const velha = await getDb()('wa_conversations').where({ id: antiga.id }).first();
    assert.equal(velha.wa_phone_e164, ASSINANTE);
    assert.equal(velha.contract, CONTRACT);
    assert.equal(velha.wa_lid, null);

    // Depois disso, o evento só com o LID é do número novo.
    await porLid('oi');
    assert.ok((await saidasDe(antiga.id)).length === antes.length);
    assert.equal(Number((await getDb()('wa_messages').where({ direction: 'in', body: 'oi' }).orderBy('id', 'desc').first()).conversation_id), Number(nova.id));
  });

  it('a variante do nono dígito e o evento sem telefone continuam na mesma conversa', async () => {
    await porLid('oi', ASSINANTE);
    const [conversa] = await doLid();
    await porLid('oi', ASSINANTE.replace(/^(55\d\d)9/, '$1'));
    await porLid('oi');
    const todas = await doLid();
    assert.deepEqual(todas.map((c) => c.id), [conversa.id]);
    assert.equal(todas[0].wa_phone_e164, ASSINANTE);
    assert.equal(todas[0].wa_lid, LID);
  });
});
