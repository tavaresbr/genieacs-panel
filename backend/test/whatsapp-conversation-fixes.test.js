import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';
import { rotearBase } from './helpers/evolutionRoute.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation, NAO_SAIU } = await import('../src/models/WaConversation.js');
const { default: WaOptOut } = await import('../src/models/WaOptOut.js');
const { default: WaBotConfigService } = await import('../src/services/waBotConfigService.js');
const { default: WaAssignmentService } = await import('../src/services/waAssignmentService.js');
const { default: WaConversationService } = await import('../src/services/waConversationService.js');
const { default: WaResponseTimeService } = await import('../src/services/waResponseTimeService.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');
const {
  pedirAoServidor, setMediaFetcher, FALLBACK_MAX_RESPONSE_BYTES, FALLBACK_TIMEOUT_MS
} = await import('../src/services/waMediaService.js');
const { default: WaMessage } = await import('../src/models/WaMessage.js');
const { reiniciarIndice } = await import('../src/utils/wa/waWebhookBodyGate.js');
const { default: migrations } = await import('../src/config/migrations.js');
const { runUnscoped } = await import('../src/config/tenantContext.js');

/**
 * As correções do grupo "Conversas e entrada" do módulo de chat
 * (`docs/whatsapp-api-contract.md`, seção de mesmo nome): uma por item.
 * Cada teste falha no código de antes.
 */

const A = 'painel-fixes-a';
const B = 'painel-fixes-b';
const TOKEN_A = 'segredo-webhook-fixes-a';
const TOKEN_B = 'segredo-webhook-fixes-b';
const TOKEN_INSTANCIA_B = 'token-instancia-fixes-b';
const SENHA = 'senha-das-correcoes-1';
const GRUPO = '120363049999999999-1600000000@g.us';
const EVO_BASE = 'https://evo.fixes.test';

let panelUrl;
let contaA;
let contaB;
let evoServer;
let desfazerRota;
const tokens = {};
const ids = {};
let seq = 0;

const hook = (body, token = TOKEN_A) => call(`${panelUrl}/api/whatsapp-webhook?t=${token}`, { method: 'POST', body });
const api = (rota, { token = tokens.dona, ...options } = {}) => call(`${panelUrl}/api${rota}`, { headers: authHeaders(token), ...options });
const post = (rota, body, token = tokens.dona) => api(rota, { method: 'POST', body, token });
const mensagem = (externalId) => getDb()('wa_messages').where({ external_id: externalId });
const conversasDe = (phone) => getDb()('wa_conversations').where({ wa_phone_e164: phone });
const conversaPorId = (id) => getDb()('wa_conversations').where({ id }).first();
const auditoria = (action, subjectId) => getDb()('audit_log').where({ action, subject_id: String(subjectId) });
const jid = (phone) => `${phone}@s.whatsapp.net`;

function evento({ id, jid: remoteJid, fromMe = false, key = {}, message = { conversation: 'oi' }, instance = A, pushName = 'Cliente', timestamp = 1739990000 }) {
  seq += 1;
  return {
    event: 'messages.upsert',
    instance,
    data: {
      key: { remoteJid, fromMe, id: id ?? `FIX-${seq}`, ...key },
      pushName,
      message,
      messageType: 'conversation',
      messageTimestamp: timestamp
    }
  };
}

/** A edição no formato do Baileys: `editedMessage.message.protocolMessage`. */
const edicao = (idOriginal, texto, { timestampMs, embrulhada = true } = {}) => {
  const protocolMessage = {
    key: { id: idOriginal },
    type: 'MESSAGE_EDIT',
    ...(texto === null ? {} : { editedMessage: { conversation: texto } }),
    ...(timestampMs === undefined ? {} : { timestampMs })
  };
  return embrulhada ? { editedMessage: { message: { protocolMessage } } } : { protocolMessage: { ...protocolMessage, type: 14 } };
};

/** Uma conversa com uma mensagem do cliente, pelo webhook. */
async function conversaCom(phone, { instance = A, token = TOKEN_A, pushName = 'Cliente', texto = 'oi' } = {}) {
  const r = await hook(evento({ jid: jid(phone), instance, pushName, message: { conversation: texto } }), token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const conta = instance === A ? contaA : contaB;
  const linha = await getDb()('wa_conversations').where({ wa_phone_e164: phone, account_id: conta.id }).first();
  assert.ok(linha, 'a conversa existe');
  return linha;
}

async function criar(username, role) {
  const { status, body } = await post('/users', { username, password: SENHA, role, email: `${username}@exemplo.test` });
  assert.equal(status, 201, JSON.stringify(body));
  ids[username] = body.data.user.id;
  const entrou = await call(`${panelUrl}/api/auth/login`, { method: 'POST', body: { username, password: SENHA } });
  assert.equal(entrou.status, 200, JSON.stringify(entrou.body));
  tokens[username] = entrou.body.data.token;
}

const distribuicao = (enabled) => asTenant(() => WaBotConfigService.saveConfig({ distribution: { enabled } }));

/** Uma saída gravada direto, com o estado e a idade pedidos. */
async function saida(conversation, { status = 'sent', haMs = 0, source = 'operator' } = {}) {
  seq += 1;
  const quando = new Date(Math.floor((Date.now() - haMs) / 1000) * 1000);
  await getDb()('wa_messages').insert({
    tenant_id: conversation.tenant_id,
    conversation_id: conversation.id,
    direction: 'out',
    external_id: `FIX-OUT-${seq}`,
    body: 'resposta',
    is_note: false,
    source,
    delivery_status: status,
    created_at: quando,
    updated_at: quando
  });
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'dona', password: SENHA, email: 'dona@exemplo.test' }
  });
  tokens.dona = setup.body.data.token;
  ids.dona = setup.body.data.user.id;
  await criar('ana', 'tech');
  await criar('bruno', 'tech');
  await criar('carla', 'tech');
  await criar('davi', 'tech');

  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true,
    webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook',
    rateLimitPerMin: 60,
    botEnabled: false,
    showGroups: true
  }));
  const conta = (name, purpose, instancia, webhook, extra = {}) => asTenant(() => WhatsAppAccount.create({
    name,
    purpose,
    flavor: 'v2',
    base_url: EVO_BASE,
    status: 'connected',
    ...extra,
    ...WhatsAppConfigService.encryptInstanceToken(instancia),
    ...WhatsAppConfigService.encryptWebhookToken(webhook)
  }));
  contaA = await conta(A, 'support', 'token-instancia-fixes-a', TOKEN_A, { is_default: true });
  contaB = await conta(B, 'billing', TOKEN_INSTANCIA_B, TOKEN_B);
  await distribuicao(false);
  reiniciarIndice();
});

after(async () => {
  setMediaFetcher(null);
  desfazerRota?.();
  if (evoServer) await new Promise((resolve) => { evoServer.close(resolve); });
  await stopTestServers();
});

describe('1. uma pessoa, uma conversa', () => {
  it('o evento que chega por LID cai na conversa do telefone e grava o LID', async () => {
    const phone = '5593900001001';
    const primeira = await conversaCom(phone);
    const r = await hook(evento({
      jid: '150000000001001@lid',
      key: { senderPn: jid(phone) },
      message: { conversation: 'agora por lid' }
    }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.conversationId, primeira.id);
    const todas = await conversasDe(phone);
    assert.equal(todas.length, 1, 'não abriu a segunda conversa');
    assert.equal(todas[0].wa_lid, '150000000001001');
    assert.equal((await getDb()('wa_conversations').where({ wa_lid: '150000000001001' })).length, 1);
  });

  it('o LID sozinho acha a conversa que já o tem', async () => {
    const r = await hook(evento({ jid: '150000000001001@lid', message: { conversation: 'só lid' } }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await conversasDe('5593900001001')).length, 1);
    assert.equal(r.body.conversationId, (await conversasDe('5593900001001'))[0].id);
  });

  it('a outra grafia do nono dígito é a mesma pessoa', async () => {
    const com9 = '5593991001002';
    const sem9 = '559391001002';
    const primeira = await conversaCom(com9);
    const achada = await asTenant(() => WaConversation.getByIdentity(contaA.id, { waPhone: sem9 }));
    assert.equal(achada?.id, primeira.id);
  });

  it('outro número do provedor e grupo nunca são reaproveitados', async () => {
    const phone = '5593900001003';
    const naA = await conversaCom(phone);
    const naB = await conversaCom(phone, { instance: B, token: TOKEN_B });
    assert.notEqual(naA.id, naB.id, 'a mesma pessoa em outro número é outra conversa');
    assert.equal(await asTenant(() => WaConversation.find({
      accountId: contaA.id, externalThreadId: GRUPO, waPhone: phone, isGroup: true
    })), null, 'grupo não é achado pela identidade de uma pessoa');
  });

  it('`find` não cria nada', async () => {
    const antes = Number((await getDb()('wa_conversations').count({ n: '*' }).first()).n);
    const nada = await asTenant(() => WaConversation.find({
      accountId: contaA.id, externalThreadId: jid('5593900001999'), waPhone: '5593900001999'
    }));
    assert.equal(nada, null);
    assert.equal(Number((await getDb()('wa_conversations').count({ n: '*' }).first()).n), antes);
  });
});

describe('2. o atendente que saiu solta as conversas', () => {
  it('remover o membro solta as abertas, mantém as encerradas e apaga a linha em wa_agents', async () => {
    const aberta = await conversaCom('5593900002001');
    const encerrada = await conversaCom('5593900002002');
    await asTenant(() => WaAssignmentService.assign(aberta.id, ids.carla));
    await asTenant(() => WaAssignmentService.assign(encerrada.id, ids.carla));
    await getDb()('wa_conversations').where({ id: encerrada.id }).update({ closed_at: new Date() });
    assert.equal((await post('/whatsapp/agents/me', { available: true }, tokens.carla)).status, 200);
    assert.equal((await getDb()('wa_agents').where({ user_id: ids.carla })).length, 1);

    const r = await api(`/users/${ids.carla}`, { method: 'DELETE' });
    assert.equal(r.status, 200, JSON.stringify(r.body));

    assert.equal((await conversaPorId(aberta.id)).assigned_user_id, null);
    assert.equal((await conversaPorId(aberta.id)).assigned_at, null);
    assert.equal(Number((await conversaPorId(encerrada.id)).assigned_user_id), ids.carla, 'a encerrada é histórico');
    assert.equal((await getDb()('wa_agents').where({ user_id: ids.carla })).length, 0);
  });

  it('trocar para um papel sem whatsapp.send também solta', async () => {
    const aberta = await conversaCom('5593900002003');
    await asTenant(() => WaAssignmentService.assign(aberta.id, ids.davi));
    const r = await api(`/users/${ids.davi}`, { method: 'PATCH', body: { role: 'viewer' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await conversaPorId(aberta.id)).assigned_user_id, null);
  });

  it('com a distribuição ligada a conversa solta entra na fila e é entregue a quem está disponível', async () => {
    await distribuicao(true);
    try {
      const aberta = await conversaCom('5593900002004');
      await asTenant(() => WaAssignmentService.assign(aberta.id, ids.bruno));
      await getDb()('wa_agents').del();
      const soltas = await asTenant(() => WaAssignmentService.releaseAgent(ids.bruno));
      assert.ok(soltas >= 1);
      const semDono = await conversaPorId(aberta.id);
      assert.equal(semDono.assigned_user_id, null);
      assert.ok(semDono.waiting_since, 'entrou na fila');

      const outra = await conversaCom('5593900002005');
      await asTenant(() => WaAssignmentService.assign(outra.id, ids.bruno));
      assert.equal((await post('/whatsapp/agents/me', { available: true }, tokens.ana)).status, 200);
      await asTenant(() => WaAssignmentService.releaseAgent(ids.bruno));
      assert.equal(Number((await conversaPorId(outra.id)).assigned_user_id), ids.ana, 'a fila foi entregue na hora');
    } finally {
      await getDb()('wa_agents').del();
      await distribuicao(false);
    }
  });

  it('dono que não atende mais vale como "sem dono" na entrada seguinte, mesmo com a distribuição desligada', async () => {
    const phone = '5593900002006';
    const conversa = await conversaCom(phone);
    // Um dono que não é da equipe (o resto de uma remoção antiga).
    await getDb()('wa_conversations').where({ id: conversa.id }).update({ assigned_user_id: ids.davi, assigned_at: new Date() });
    await hook(evento({ jid: jid(phone), message: { conversation: 'alguém aí?' } }));
    assert.equal((await conversaPorId(conversa.id)).assigned_user_id, null);
  });
});

describe('3. resposta que falhou não responde', () => {
  const esperando = async (conversa) => (await asTenant(() => WaConversationService.awaitingSince([conversa.id]))).has(Number(conversa.id));
  const naoLida = async (conversa) => (await asTenant(() => WaConversation.awaitingOperatorIds())).map(Number).includes(Number(conversa.id));

  it('NAO_SAIU são os três estados em que a saída não saiu', () => {
    assert.deepEqual([...NAO_SAIU].sort(), ['failed', 'queued', 'sending']);
  });

  it('a saída recusada deixa o cliente esperando', async () => {
    const conversa = await conversaCom('5593900003001');
    await saida(conversa, { status: 'failed' });
    assert.equal(await esperando(conversa), true);
    assert.equal(await naoLida(conversa), true);
  });

  it('na fila há pouco ainda conta; parada há mais de 2 min, não', async () => {
    const recente = await conversaCom('5593900003002');
    await saida(recente, { status: 'queued', haMs: 0 });
    assert.equal(await esperando(recente), false, 'dentro da carência a resposta conta');

    const parada = await conversaCom('5593900003003');
    await getDb()('wa_messages').where({ conversation_id: parada.id }).update({ created_at: new Date(Date.now() - 20 * 60_000) });
    await saida(parada, { status: 'queued', haMs: 10 * 60_000 });
    await saida(parada, { status: 'sending', haMs: 9 * 60_000 });
    assert.equal(await esperando(parada), true, 'fila parada não respondeu ninguém');
    assert.equal(await naoLida(parada), true);
  });

  it('a enviada e o eco do celular (estado nulo) respondem', async () => {
    const enviada = await conversaCom('5593900003004');
    await saida(enviada, { status: 'sent' });
    assert.equal(await esperando(enviada), false);
    const eco = await conversaCom('5593900003005');
    await saida(eco, { status: null });
    assert.equal(await esperando(eco), false);
    assert.equal(await naoLida(eco), false);
  });

  it('o tempo de resposta e "cliente esperando" ignoram a saída que não saiu', async () => {
    const conversa = await conversaCom('5593900003006');
    await getDb()('wa_messages').where({ conversation_id: conversa.id }).update({ created_at: new Date(Date.now() - 30 * 60_000) });
    await getDb()('wa_conversations').where({ id: conversa.id }).update({ last_inbound_at: new Date(Date.now() - 30 * 60_000) });
    await saida(conversa, { status: 'failed', haMs: 20 * 60_000 });
    const lista = await asTenant(() => WaResponseTimeService.computeWaitingNow({ now: new Date(), minMinutes: 5, urgentMinMinutes: 2 }));
    assert.ok(lista.some((item) => Number(item.conversationId ?? item.id) === Number(conversa.id)), JSON.stringify(lista.slice(0, 3)));
  });
});

describe('4. reabrir à mão libera o contato', () => {
  it('a conversa "encerrada sem enviar nada" reaberta perde a marca e o bloqueio daquele encerramento', async () => {
    const phone = '5593900004001';
    const conversa = await conversaCom(phone);
    const fechou = await post(`/whatsapp/conversations/${conversa.id}/status`, { status: 'closed', noContact: true, reason: 'Encerrada pelo teste das correções.' });
    assert.equal(fechou.status, 200, JSON.stringify(fechou.body));
    assert.ok((await conversaPorId(conversa.id)).no_contact_at);
    assert.ok(await asTenant(() => WaOptOut.findActive({ waPhone: phone, waLid: null })), 'o bloqueio existe');

    const abriu = await post(`/whatsapp/conversations/${conversa.id}/status`, { status: 'open' });
    assert.equal(abriu.status, 200, JSON.stringify(abriu.body));
    assert.equal((await conversaPorId(conversa.id)).no_contact_at, null);
    assert.equal(await asTenant(() => WaOptOut.findActive({ waPhone: phone, waLid: null })), null, 'o bloqueio saiu');
  });

  it('o pedido do próprio cliente (SAIR) não é revogado por reabrir', async () => {
    const phone = '5593900004002';
    const conversa = await conversaCom(phone);
    await asTenant(() => WaOptOut.record({ waPhone: phone, waLid: null, conversationId: conversa.id, origin: 'customer', reasonText: 'sair' }));
    await post(`/whatsapp/conversations/${conversa.id}/status`, { status: 'closed', survey: false, reason: 'Encerrada pelo teste das correções.' });
    await getDb()('wa_conversations').where({ id: conversa.id }).update({ no_contact_at: new Date() });
    await post(`/whatsapp/conversations/${conversa.id}/status`, { status: 'open' });
    assert.ok(await asTenant(() => WaOptOut.findActive({ waPhone: phone, waLid: null })), 'o SAIR do cliente continua valendo');
  });
});

describe('5. grupo fica fora de "cliente esperando"', () => {
  it('a mensagem num grupo não entra na lista nem no relatório', async () => {
    const r = await hook(evento({ jid: GRUPO, key: { participant: jid('5593900005001') }, message: { conversation: 'bom dia, grupo' } }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const grupo = await getDb()('wa_conversations').where({ external_thread_id: GRUPO }).first();
    assert.ok(grupo?.is_group, 'o grupo foi gravado');
    const meiaHora = new Date(Date.now() - 30 * 60_000);
    await getDb()('wa_messages').where({ conversation_id: grupo.id }).update({ created_at: meiaHora });
    await getDb()('wa_conversations').where({ id: grupo.id }).update({ last_inbound_at: meiaHora });

    const lista = await asTenant(() => WaResponseTimeService.computeWaitingNow({ now: new Date(), minMinutes: 5, urgentMinMinutes: 2 }));
    assert.ok(!lista.some((item) => Number(item.conversationId ?? item.id) === Number(grupo.id)));

    const { status, body } = await api('/whatsapp/waiting');
    assert.equal(status, 200, JSON.stringify(body));
    assert.ok(!JSON.stringify(body.data.items).includes(`"conversationId":${grupo.id},`));
  });
});

describe('6. mensagem editada', () => {
  const PHONE = '5593900006001';
  const T0 = 1739990000;

  it('troca o corpo da original, sem balão novo, e guarda o texto de antes', async () => {
    await hook(evento({ id: 'FIX-ED-1', jid: jid(PHONE), message: { conversation: 'texto orignal' }, timestamp: T0 }));
    const r = await hook(evento({ id: 'FIX-ED-1-E1', jid: jid(PHONE), message: edicao('FIX-ED-1', 'texto original', { timestampMs: (T0 + 60) * 1000 }) }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.handled, true);
    assert.equal(r.body.edited, true);
    const [linha] = await mensagem('FIX-ED-1');
    assert.equal(linha.body, 'texto original');
    assert.equal(linha.original_body, 'texto orignal');
    assert.equal(new Date(linha.edited_at).getTime(), (T0 + 60) * 1000);
    assert.equal((await mensagem('FIX-ED-1-E1')).length, 0, 'a edição não vira balão');
  });

  it('a segunda edição troca o corpo e mantém o texto de antes da PRIMEIRA', async () => {
    const r = await hook(evento({ id: 'FIX-ED-1-E2', jid: jid(PHONE), message: edicao('FIX-ED-1', 'terceira versão', { timestampMs: (T0 + 120) * 1000, embrulhada: false }) }));
    assert.equal(r.body.edited, true, JSON.stringify(r.body));
    const [linha] = await mensagem('FIX-ED-1');
    assert.equal(linha.body, 'terceira versão');
    assert.equal(linha.original_body, 'texto orignal');
    assert.equal(new Date(linha.edited_at).getTime(), (T0 + 120) * 1000);
  });

  it('uma edição mais antiga reentregue depois não desfaz a mais nova', async () => {
    const r = await hook(evento({ id: 'FIX-ED-1-E3', jid: jid(PHONE), message: edicao('FIX-ED-1', 'versão velha', { timestampMs: (T0 + 90) * 1000 }) }));
    assert.equal(r.status, 200);
    assert.equal(r.body.handled, true);
    assert.equal(r.body.edited, false);
    assert.equal(r.body.stale, true);
    assert.equal((await mensagem('FIX-ED-1'))[0].body, 'terceira versão');
    // A mesma edição, de novo: também não é mais nova.
    const de_novo = await hook(evento({ id: 'FIX-ED-1-E4', jid: jid(PHONE), message: edicao('FIX-ED-1', 'outra', { timestampMs: (T0 + 120) * 1000 }) }));
    assert.equal(de_novo.body.stale, true);
  });

  it('sem carimbo no protocolMessage vale o messageTimestamp; fora da faixa, a hora da chegada', async () => {
    await hook(evento({ id: 'FIX-ED-2', jid: jid(PHONE), message: { conversation: 'a' }, timestamp: T0 }));
    await hook(evento({ id: 'FIX-ED-2-E1', jid: jid(PHONE), message: edicao('FIX-ED-2', 'b'), timestamp: T0 + 30 }));
    assert.equal(new Date((await mensagem('FIX-ED-2'))[0].edited_at).getTime(), (T0 + 30) * 1000);

    await hook(evento({ id: 'FIX-ED-3', jid: jid(PHONE), message: { conversation: 'a' } }));
    const antes = Math.floor(Date.now() / 1000) * 1000;
    // 2099: um relógio absurdo não pode travar as edições seguintes para sempre.
    await hook(evento({ id: 'FIX-ED-3-E1', jid: jid(PHONE), message: edicao('FIX-ED-3', 'b', { timestampMs: 4070908800000 }), timestamp: 0 }));
    const quando = new Date((await mensagem('FIX-ED-3'))[0].edited_at).getTime();
    assert.ok(quando >= antes && quando <= Date.now() + 1000, `hora da chegada, veio ${quando}`);
    assert.equal(quando % 1000, 0, 'segundo inteiro');
  });

  it('a edição vinda de OUTRA conversa não troca nada (edit_mismatch)', async () => {
    const r = await hook(evento({ id: 'FIX-ED-X1', jid: jid('5593900006002'), message: edicao('FIX-ED-1', 'invadido', { timestampMs: (T0 + 500) * 1000 }) }));
    assert.equal(r.status, 200);
    assert.equal(r.body.handled, false);
    assert.equal(r.body.skipped, 'edit_mismatch');
    assert.equal((await mensagem('FIX-ED-1'))[0].body, 'terceira versão');
    assert.equal((await conversasDe('5593900006002')).length, 0, 'a edição recusada não abre conversa');
  });

  it('a edição de uma mensagem que existe só na outra direção é recusada', async () => {
    // O cliente "editando" uma mensagem que o provedor mandou.
    const conversa = (await conversasDe(PHONE))[0];
    await getDb()('wa_messages').insert({
      tenant_id: conversa.tenant_id, conversation_id: conversa.id, direction: 'out', external_id: 'FIX-ED-SAIDA',
      body: 'sua fatura vence dia 10', is_note: false, source: 'operator', delivery_status: 'sent'
    });
    const r = await hook(evento({ id: 'FIX-ED-X2', jid: jid(PHONE), message: edicao('FIX-ED-SAIDA', 'sua fatura está paga', { timestampMs: (T0 + 500) * 1000 }) }));
    assert.equal(r.body.skipped, 'edit_mismatch', JSON.stringify(r.body));
    assert.equal((await mensagem('FIX-ED-SAIDA'))[0].body, 'sua fatura vence dia 10');
    assert.equal((await mensagem('FIX-ED-X2')).length, 0);
  });

  it('o provedor editando pelo celular a própria mensagem vale', async () => {
    const r = await hook(evento({ id: 'FIX-ED-X3', jid: jid(PHONE), fromMe: true, message: edicao('FIX-ED-SAIDA', 'sua fatura vence dia 12', { timestampMs: (T0 + 600) * 1000 }) }));
    assert.equal(r.body.edited, true, JSON.stringify(r.body));
    assert.equal((await mensagem('FIX-ED-SAIDA'))[0].body, 'sua fatura vence dia 12');
  });

  it('em grupo só edita o participante que escreveu; quem chega só por LID não edita', async () => {
    const autor = '5593900006010';
    await hook(evento({ id: 'FIX-ED-G1', jid: GRUPO, key: { participant: jid(autor) }, message: { conversation: 'reunião às 10' } }));
    assert.equal((await mensagem('FIX-ED-G1'))[0].sender_phone, autor);

    const outro = await hook(evento({ id: 'FIX-ED-G1-E1', jid: GRUPO, key: { participant: jid('5593900006011') }, message: edicao('FIX-ED-G1', 'reunião cancelada', { timestampMs: (T0 + 60) * 1000 }) }));
    assert.equal(outro.body.skipped, 'edit_mismatch', JSON.stringify(outro.body));
    const soLid = await hook(evento({ id: 'FIX-ED-G1-E2', jid: GRUPO, key: { participant: '150000000006010@lid' }, message: edicao('FIX-ED-G1', 'reunião cancelada', { timestampMs: (T0 + 60) * 1000 }) }));
    assert.equal(soLid.body.skipped, 'edit_mismatch', JSON.stringify(soLid.body));
    assert.equal((await mensagem('FIX-ED-G1'))[0].body, 'reunião às 10');

    const dele = await hook(evento({ id: 'FIX-ED-G1-E3', jid: GRUPO, key: { participant: jid(autor) }, message: edicao('FIX-ED-G1', 'reunião às 11', { timestampMs: (T0 + 60) * 1000 }) }));
    assert.equal(dele.body.edited, true, JSON.stringify(dele.body));
    assert.equal((await mensagem('FIX-ED-G1'))[0].body, 'reunião às 11');
  });

  it('sem a original no provedor, o texto novo entra como mensagem comum', async () => {
    const phone = '5593900006020';
    const r = await hook(evento({ id: 'FIX-ED-NOVA', jid: jid(phone), message: edicao('ID-QUE-NUNCA-CHEGOU', 'texto já editado') }));
    assert.equal(r.body.handled, true, JSON.stringify(r.body));
    assert.equal(r.body.edited, undefined);
    const [linha] = await mensagem('FIX-ED-NOVA');
    assert.equal(linha.body, 'texto já editado');
    assert.equal(linha.edited_at, null);
    // E sem texto novo não há o que mostrar.
    const vazio = await hook(evento({ id: 'FIX-ED-VAZIA', jid: jid(phone), message: edicao('OUTRO-ID-QUE-NUNCA-CHEGOU', null) }));
    assert.equal(vazio.body.skipped, 'protocol_message');
  });

  it('os outros avisos de protocolo e o evento sem mensagem não viram balão', async () => {
    const phone = '5593900006030';
    const aviso = await hook(evento({ id: 'FIX-PROTO-1', jid: jid(phone), message: { protocolMessage: { type: 'EPHEMERAL_SETTING', ephemeralExpiration: 86400 } } }));
    assert.equal(aviso.status, 200);
    assert.equal(aviso.body.skipped, 'protocol_message');
    const semMensagem = await hook(evento({ id: 'FIX-PROTO-2', jid: jid(phone), message: null }));
    assert.equal(semMensagem.status, 200);
    assert.equal(semMensagem.body.skipped, 'no_message');
    assert.equal((await mensagem('FIX-PROTO-1')).length + (await mensagem('FIX-PROTO-2')).length, 0);
    assert.equal((await conversasDe(phone)).length, 0);
  });

  it('`applyEdit` é condicional no banco: só a edição estritamente mais nova entra', async () => {
    await hook(evento({ id: 'FIX-ED-5', jid: jid(PHONE), message: { conversation: 'v0' } }));
    const [linha] = await mensagem('FIX-ED-5');
    const em = (s) => new Date((T0 + s) * 1000);
    assert.equal(await asTenant(() => WaMessage.applyEdit(linha.id, { body: 'v2', editedAt: em(20) })), true);
    assert.equal(await asTenant(() => WaMessage.applyEdit(linha.id, { body: 'v1', editedAt: em(10) })), false);
    assert.equal(await asTenant(() => WaMessage.applyEdit(linha.id, { body: 'v2-bis', editedAt: em(20) })), false);
    assert.equal(await asTenant(() => WaMessage.applyEdit(linha.id, { body: 'v3', editedAt: em(30) })), true);
    const [final] = await mensagem('FIX-ED-5');
    assert.equal(final.body, 'v3');
    assert.equal(final.original_body, 'v0');
  });
});

describe('7. reação e "apagou a mensagem" não são o cliente falando', () => {
  it('viram balão, mas não reabrem, não somam não lida e não liberam o "sem enviar nada"', async () => {
    const phone = '5593900007001';
    const conversa = await conversaCom(phone);
    const marco = new Date('2025-01-02T03:04:05Z');
    await getDb()('wa_conversations').where({ id: conversa.id }).update({
      closed_at: marco, unread_count: 0, last_inbound_at: marco, no_contact_at: marco, engaged_at: null
    });

    const reacao = await hook(evento({ id: 'FIX-REACT-1', jid: jid(phone), message: { reactionMessage: { key: { id: 'QUALQUER' }, text: '👍' } } }));
    assert.equal(reacao.body.handled, true, JSON.stringify(reacao.body));
    const apagou = await hook(evento({ id: 'FIX-REVOKE-1', jid: jid(phone), message: { protocolMessage: { key: { id: 'QUALQUER' }, type: 'REVOKE' } } }));
    assert.equal(apagou.body.handled, true, JSON.stringify(apagou.body));

    assert.match((await mensagem('FIX-REACT-1'))[0].body, /Reagiu com 👍/);
    assert.match((await mensagem('FIX-REVOKE-1'))[0].body, /Apagou uma mensagem/);
    const depois = await conversaPorId(conversa.id);
    assert.ok(depois.closed_at, 'continua encerrada');
    assert.equal(Number(depois.unread_count), 0);
    assert.equal(new Date(depois.last_inbound_at).getTime(), marco.getTime());
    assert.ok(depois.no_contact_at, 'o "sem enviar nada" continua');
    assert.equal(depois.engaged_at, null);
  });

  it('a mensagem de verdade continua reabrindo', async () => {
    const phone = '5593900007001';
    await hook(evento({ id: 'FIX-REACT-2', jid: jid(phone), message: { conversation: 'voltei' } }));
    const depois = (await conversasDe(phone))[0];
    assert.equal(depois.closed_at, null);
    assert.equal(Number(depois.unread_count), 1);
    assert.equal(depois.no_contact_at, null);
  });
});

describe('7b. a deduplicação leva a direção', () => {
  const FONE_A = '5593900008001';
  const FONE_B = '5593900008002';

  it('a mensagem de um número do provedor para o outro é gravada nas duas pontas', async () => {
    // O eco na conta A (saída) e a entrada na conta B têm o MESMO id.
    const eco = await hook(evento({ id: 'FIX-ID-DUPLO', jid: jid(FONE_B), fromMe: true, message: { conversation: 'de A para B' } }));
    assert.equal(eco.body.handled, true, JSON.stringify(eco.body));
    const entrada = await hook(evento({ id: 'FIX-ID-DUPLO', jid: jid(FONE_A), instance: B, message: { conversation: 'de A para B' } }), TOKEN_B);
    assert.equal(entrada.status, 200);
    assert.equal(entrada.body.handled, true, JSON.stringify(entrada.body));
    assert.notEqual(entrada.body.duplicate, true);
    const linhas = await mensagem('FIX-ID-DUPLO').orderBy('id', 'asc');
    assert.deepEqual(linhas.map((l) => l.direction), ['out', 'in']);
    assert.notEqual(linhas[0].conversation_id, linhas[1].conversation_id);
  });

  it('a reentrega continua sendo duplicata, em cada ponta', async () => {
    const eco = await hook(evento({ id: 'FIX-ID-DUPLO', jid: jid(FONE_B), fromMe: true, message: { conversation: 'de A para B' } }));
    assert.equal(eco.body.duplicate, true, JSON.stringify(eco.body));
    const entrada = await hook(evento({ id: 'FIX-ID-DUPLO', jid: jid(FONE_A), instance: B, message: { conversation: 'de A para B' } }), TOKEN_B);
    assert.equal(entrada.body.duplicate, true, JSON.stringify(entrada.body));
    assert.equal((await mensagem('FIX-ID-DUPLO')).length, 2);
  });

  it('o mesmo id e a mesma direção em outro número do provedor é ignorado, sem criar conversa', async () => {
    await hook(evento({ id: 'FIX-ID-GRUPO', jid: jid('5593900008003') }));
    const r = await hook(evento({ id: 'FIX-ID-GRUPO', jid: jid('5593900008003'), instance: B }), TOKEN_B);
    assert.equal(r.status, 200);
    assert.equal(r.body.handled, false);
    assert.equal(r.body.skipped, 'external_id_in_other_account');
    assert.equal((await mensagem('FIX-ID-GRUPO')).length, 1);
    assert.equal((await getDb()('wa_conversations').where({ wa_phone_e164: '5593900008003', account_id: contaB.id })).length, 0);
  });

  it('`getByExternalId` responde por direção e por conta', async () => {
    const porDirecao = async (direction) => (await asTenant(() => WaMessage.getByExternalId('FIX-ID-DUPLO', { direction })))?.direction;
    assert.equal(await porDirecao('out'), 'out');
    assert.equal(await porDirecao('in'), 'in');
    const naA = await asTenant(() => WaMessage.getByExternalId('FIX-ID-DUPLO', { accountId: contaA.id }));
    const naB = await asTenant(() => WaMessage.getByExternalId('FIX-ID-DUPLO', { accountId: contaB.id }));
    assert.equal(naA.direction, 'out');
    assert.equal(naB.direction, 'in');
    assert.equal(await asTenant(() => WaMessage.getByExternalId('FIX-ID-GRUPO', { accountId: contaB.id })), null);
    assert.equal(await asTenant(() => WaMessage.getByExternalId('NAO-EXISTE', { direction: 'in' })), null);
  });

  it('a reentrega com a primeira ainda em curso espera e não baixa a mídia de novo', async () => {
    const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    let baixadas = 0;
    let soltar;
    const portao = new Promise((resolve) => { soltar = resolve; });
    setMediaFetcher(async () => {
      baixadas += 1;
      await portao;
      return { base64: PNG.toString('base64'), mimetype: 'image/png' };
    });
    try {
      const corpo = evento({ id: 'FIX-EM-CURSO', jid: jid('5593900008010'), message: { imageMessage: { mimetype: 'image/png' } } });
      const primeira = hook(corpo);
      // A segunda só é mandada com a primeira já parada no download.
      for (let i = 0; i < 200 && baixadas === 0; i += 1) await new Promise((resolve) => { setTimeout(resolve, 10); });
      assert.equal(baixadas, 1, 'a primeira chegou ao download');
      const segunda = hook(corpo);
      await new Promise((resolve) => { setTimeout(resolve, 150); });
      soltar();
      const [a, b] = await Promise.all([primeira, segunda]);
      assert.equal(a.status, 200);
      assert.equal(a.body.handled, true, JSON.stringify(a.body));
      assert.equal(b.status, 200);
      assert.deepEqual(
        { handled: b.body.handled, duplicate: b.body.duplicate, inProgress: b.body.inProgress },
        { handled: true, duplicate: true, inProgress: true }
      );
      assert.equal(baixadas, 1, 'a reentrega não baixou de novo');
      assert.equal((await mensagem('FIX-EM-CURSO')).length, 1);
    } finally {
      soltar();
      setMediaFetcher(null);
    }
  });

  it('a migração 0176 é idempotente e deixa só o índice novo', async () => {
    const m = migrations.find((x) => x.id === '0176_wa_message_direction_dedupe');
    assert.ok(m);
    const rodar = (fn) => runUnscoped('teste da migração 0176', fn);
    assert.equal(await rodar(() => m.isApplied(getDb())), true);
    await rodar(() => m.up(getDb()));
    assert.equal(await rodar(() => m.isApplied(getDb())), true);
  });
});

describe('8. busca pelo nome do assinante', () => {
  it('casa por subconsulta a partir de 2 caracteres, e não com 1', async () => {
    const conversa = await conversaCom('5593900009001', { pushName: 'Zz' });
    const tenant = await getDb()('tenants').orderBy('id', 'asc').first();
    await getDb()('wa_conversations').where({ id: conversa.id }).update({ contract: 'FIX-9001' });
    await getDb()('sgp_links').insert({
      tenant_id: tenant.id, device_id: 'FIX-ONT-9001', contract: 'FIX-9001', client_name: 'Quitéria Xavier Fixes'
    });
    const busca = async (search) => (await asTenant(() => WaConversationService.list({ search, status: 'all' }))).map((c) => Number(c.id));
    assert.ok((await busca('quitéria xavier')).includes(Number(conversa.id)), 'acha pelo nome do assinante');
    assert.ok((await busca('Qu')).includes(Number(conversa.id)), 'com 2 caracteres já procura');
    assert.ok(!(await busca('Q')).includes(Number(conversa.id)), 'com 1 caractere o nome do assinante não entra');

    assert.deepEqual(await asTenant(() => WaConversationService.contractsMatchingClientName('q')), []);
    assert.deepEqual(await asTenant(() => WaConversationService.contractsMatchingClientName('quitéria')), ['FIX-9001']);

    const { status, body } = await api(`/whatsapp/conversations?status=all&search=${encodeURIComponent('Xavier Fixes')}`);
    assert.equal(status, 200, JSON.stringify(body));
    assert.ok(body.data.some((c) => Number(c.id) === Number(conversa.id)));
  });
});

describe('9. ordenação da lista', () => {
  it('a conversa sem mensagem entra pela data de criação, e o id desempata', async () => {
    const quando = new Date('2031-05-06T07:08:09Z');
    const criar = (n) => asTenant(() => WaConversation.ensure({
      accountId: contaA.id, externalThreadId: jid(`55939000100${n}`), waPhone: `55939000100${n}`, waLid: null, pushName: `Ordem ${n}`
    }));
    const [um, dois, tres] = [await criar(1), await criar(2), await criar(3)];
    // Mesma hora nas três: duas pela última mensagem, uma (sem mensagem) pela criação.
    await getDb()('wa_conversations').whereIn('id', [um.id, tres.id]).update({ last_message_at: quando });
    await getDb()('wa_conversations').where({ id: dois.id }).update({ last_message_at: null, created_at: quando });
    const lista = (await asTenant(() => WaConversation.listRecent({ status: 'all', limit: 3 }))).map((c) => Number(c.id));
    assert.deepEqual(lista, [Number(tres.id), Number(dois.id), Number(um.id)]);
  });
});

describe('10. assumir é uma gravação condicional', () => {
  const assumir = (conversa, quem, extra = {}) => post(`/whatsapp/conversations/${conversa.id}/assign`, { userId: ids[quem], ...extra }, tokens[quem]);

  it('quem perde a corrida recebe 409 e não toma a conversa', async () => {
    const conversa = await conversaCom('5593900011001');
    // As duas telas mostravam "sem atendente".
    const ana = await assumir(conversa, 'ana', { expectedOwnerId: null });
    assert.equal(ana.status, 200, JSON.stringify(ana.body));
    const bruno = await assumir(conversa, 'bruno', { expectedOwnerId: null });
    assert.equal(bruno.status, 409, JSON.stringify(bruno.body));
    assert.equal(bruno.body.code, 'conversation_already_assigned');
    assert.equal(Number((await conversaPorId(conversa.id)).assigned_user_id), ids.ana);

    const trilha = await auditoria(AuditLog.ACTIONS.WHATSAPP_CONVERSATION_CLAIMED, conversa.id);
    assert.equal(trilha.length, 1, 'só quem assumiu de fato entra na trilha');
    assert.deepEqual(JSON.parse(trilha[0].detail), { from: null, to: ids.ana });
  });

  it('as duas chamadas ao mesmo tempo: uma assume, a outra recebe 409', async () => {
    const conversa = await conversaCom('5593900011002');
    const [a, b] = await Promise.all([
      assumir(conversa, 'ana', { expectedOwnerId: null }),
      assumir(conversa, 'bruno', { expectedOwnerId: null })
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  });

  it('a conversa que ficou SEM dono é assumida, mesmo com a tela mostrando o dono antigo', async () => {
    const conversa = await conversaCom('5593900011003');
    await asTenant(() => WaAssignmentService.assign(conversa.id, ids.ana));
    // A tela do Bruno mostrava a Ana; a Ana soltou nesse meio-tempo.
    await asTenant(() => WaAssignmentService.assign(conversa.id, null));
    const r = await assumir(conversa, 'bruno', { expectedOwnerId: ids.ana });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(Number((await conversaPorId(conversa.id)).assigned_user_id), ids.bruno);
  });

  it('assumir de quem a tela mostrava vale; sem o campo, vale o dono lido no começo', async () => {
    const conversa = await conversaCom('5593900011004');
    await asTenant(() => WaAssignmentService.assign(conversa.id, ids.ana));
    const comCampo = await assumir(conversa, 'bruno', { expectedOwnerId: ids.ana });
    assert.equal(comCampo.status, 200, JSON.stringify(comCampo.body));
    const semCampo = await assumir(conversa, 'ana');
    assert.equal(semCampo.status, 200, JSON.stringify(semCampo.body));
    assert.equal(Number((await conversaPorId(conversa.id)).assigned_user_id), ids.ana);
    // A tela desatualizada (mostrava "ninguém") com outro dono no lugar: 409.
    const velha = await assumir(conversa, 'bruno', { expectedOwnerId: null });
    assert.equal(velha.status, 409);
  });

  it('transferir e soltar seguem sem condição, e entram na trilha com { from, to }', async () => {
    const conversa = await conversaCom('5593900011005');
    await asTenant(() => WaAssignmentService.assign(conversa.id, ids.ana));
    const transferiu = await post(`/whatsapp/conversations/${conversa.id}/assign`, { userId: ids.bruno, expectedOwnerId: null });
    assert.equal(transferiu.status, 200, JSON.stringify(transferiu.body));
    assert.equal(Number((await conversaPorId(conversa.id)).assigned_user_id), ids.bruno);
    const soltou = await post(`/whatsapp/conversations/${conversa.id}/assign`, { userId: null });
    assert.equal(soltou.status, 200, JSON.stringify(soltou.body));
    assert.equal((await conversaPorId(conversa.id)).assigned_user_id, null);

    const t = await auditoria(AuditLog.ACTIONS.WHATSAPP_CONVERSATION_TRANSFERRED, conversa.id);
    assert.equal(t.length, 1);
    assert.deepEqual(JSON.parse(t[0].detail), { from: ids.ana, to: ids.bruno });
    const s = await auditoria(AuditLog.ACTIONS.WHATSAPP_CONVERSATION_RELEASED, conversa.id);
    assert.equal(s.length, 1);
    assert.deepEqual(JSON.parse(s[0].detail), { from: ids.bruno, to: null });
    // Soltar o que já está solto não é notícia.
    await post(`/whatsapp/conversations/${conversa.id}/assign`, { userId: null });
    assert.equal((await auditoria(AuditLog.ACTIONS.WHATSAPP_CONVERSATION_RELEASED, conversa.id)).length, 1);
  });

  it('encerrar e reabrir entram na trilha só quando o estado mudou', async () => {
    const conversa = await conversaCom('5593900011006');
    const status = (valor) => post(`/whatsapp/conversations/${conversa.id}/status`, { status: valor, survey: false, reason: 'Encerrada pelo teste das correções.' });
    assert.equal((await status('closed')).status, 200);
    assert.equal((await status('closed')).status, 200);
    assert.equal((await auditoria(AuditLog.ACTIONS.WHATSAPP_CONVERSATION_CLOSED, conversa.id)).length, 1);
    assert.equal((await status('open')).status, 200);
    assert.equal((await status('open')).status, 200);
    assert.equal((await auditoria(AuditLog.ACTIONS.WHATSAPP_CONVERSATION_REOPENED, conversa.id)).length, 1);
  });
});

describe('11. entrada de mídia grande', () => {
  it('o último recurso lê uma resposta acima de 1 MiB, com teto de 36 MiB e prazo de 25 s', async () => {
    assert.equal(FALLBACK_MAX_RESPONSE_BYTES, 36 * 1024 * 1024);
    assert.equal(FALLBACK_TIMEOUT_MS, 25_000);

    // ~1,5 MiB de mídia = ~2 MiB de base64: o teto padrão do cliente (1 MiB) cortava.
    const bytes = Buffer.alloc(1536 * 1024, 7);
    let pedidos = 0;
    evoServer = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        pedidos += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ base64: bytes.toString('base64'), mimetype: 'video/mp4' }));
      });
    });
    const local = await new Promise((resolve) => {
      evoServer.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${evoServer.address().port}`));
    });
    desfazerRota = rotearBase(EVO_BASE, local);

    const lida = await asTenant(() => pedirAoServidor(contaA, { id: 'FIX-MIDIA-GRANDE', remoteJid: jid('5593900012001') }));
    assert.equal(pedidos, 1);
    assert.ok(lida, 'a resposta grande foi lida');
    assert.equal(Buffer.from(lida.base64, 'base64').length, bytes.length);
  });

  const grande = (instance) => ({ instance, event: 'connection.update', data: { pad: 'a'.repeat(2 * 1024 * 1024) } });
  const peloCabecalho = (apikey, rota = '/api/whatsapp-webhook') => call(`${panelUrl}${rota}`, { method: 'POST', headers: { apikey }, body: grande(B) });

  it('o webhook aceita corpo acima de 1 MB da instância que autentica pelo cabeçalho apikey', async () => {
    reiniciarIndice();
    const r = await peloCabecalho(TOKEN_INSTANCIA_B);
    assert.notEqual(r.status, 413);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  it('cabeçalho desconhecido continua no limite de 1 MB, e o token de webhook não vale como apikey', async () => {
    assert.equal((await peloCabecalho('nao-e-token-de-ninguem')).status, 413);
    assert.equal((await peloCabecalho(TOKEN_B)).status, 413);
    assert.equal((await peloCabecalho('x'.repeat(300))).status, 413);
  });

  it('havendo ?t=, só ele vale: um token de URL errado não é salvo pelo cabeçalho certo', async () => {
    assert.equal((await peloCabecalho(TOKEN_INSTANCIA_B, '/api/whatsapp-webhook?t=token-errado')).status, 413);
    assert.equal((await peloCabecalho('qualquer', `/api/whatsapp-webhook?t=${TOKEN_B}`)).status, 200);
  });
});

describe('12. as colunas da edição (0177)', () => {
  it('a migração é idempotente e repõe as colunas em quem não tem', async () => {
    const m = migrations.find((x) => x.id === '0177_wa_message_edit_trail');
    assert.ok(m);
    // Não precisa ser a última (outras migrações chegam depois), só não pode ficar fora de ordem.
    assert.ok(migrations.slice(migrations.indexOf(m) + 1).every((x) => x.id > m.id), 'as seguintes têm id maior');
    const db = getDb();
    const rodar = (fn) => runUnscoped('teste da migração 0177', fn);
    assert.equal(await rodar(() => m.isApplied(db)), true, 'o esquema novo já nasce com elas');
    await rodar(() => m.up(db));
    assert.equal(await rodar(() => m.isApplied(db)), true);

    await rodar(() => db.schema.alterTable('wa_messages', (t) => { t.dropColumn('original_body'); }));
    assert.equal(await rodar(() => m.isApplied(db)), false);
    await rodar(() => m.up(db));
    assert.equal(await rodar(() => m.isApplied(db)), true);
    assert.equal(await db.schema.hasColumn('wa_messages', 'edited_at'), true);
    assert.equal(await db.schema.hasColumn('wa_messages', 'original_body'), true);
  });
});
