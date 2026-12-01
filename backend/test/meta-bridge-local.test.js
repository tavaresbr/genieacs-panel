/**
 * A ponte da Meta, fase B2: o painel trata o que o Evolution ignora.
 *
 * O que esta suíte prende: o eco do celular (`smb_message_echoes`) vira mensagem
 * de SAÍDA pelo caminho do `fromMe` (sem bot, sem opt-out, sem mexer na janela de
 * 24 h do cliente); a reentrega e o eco de algo que o painel enviou não duplicam;
 * o que não se reconhece é pulado com motivo, nunca gravado como telefone;
 * `account_update` desconecta e reconecta o número certo (e só ele); o
 * encaminhamento ao Evolution continua igual ao da B1; e um provedor nunca
 * enxerga a conversa do outro.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const SECRET = 'segredo-do-app-da-plataforma-meta-bridge';
const VERIFY = 'verifica-da-ponte';
process.env.META_WA_BRIDGE = '1';
process.env.META_APP_SECRET = SECRET;
process.env.META_WA_VERIFY_TOKEN = VERIFY;
process.env.PUBLIC_BASE_URL = 'https://painel.provedor.test';
process.env.META_WA_BRIDGE_FORWARD_TIMEOUT_MS = '400';

const {
  asTenant, authHeaders, call, getDb, insertReturningId, runInTenant, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { rotearEvolution } = await import('./helpers/evolutionRoute.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { resetPurgeThrottle } = await import('../src/services/metaBridgeService.js');
const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { setMetaGraphFetcher } = await import('../src/services/metaGraphClient.js');
const { whatsappSignupLimiter } = await import('../src/middleware/rateLimit.js');

const EVO_A = 'https://evo-a.provedor.test';
const EVO_B = 'https://evo-b.provedor.test';
const EVO_DEAD = 'https://evo-morto.provedor.test';
const PHONE_A = '109876543210001';
const PHONE_B = '109876543210002';
const PHONE_BETA = '109876543210003';
const WABA_A = '200000000000001';
const WABA_B = '200000000000002';
const WABA_BETA = '200000000000003';
const META_TOKEN = 'EAAGm0PX4ZCpsBAEmbeddedSignupBusinessToken1234567';
const CLOUD_VERIFY = 'verifica-meta-do-evolution';

let panelUrl;
let userToken;
let userId;
let desfazer;
const stubs = {};
const graphCalls = [];
const graph = { status: 200, body: { success: true } };
const ids = {};

/** Um Evolution de mentira: guarda o que recebe e responde como mandado. */
function startStub(name) {
  const received = [];
  const behavior = { status: 200, delayMs: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      setTimeout(() => {
        res.writeHead(behavior.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'success' }));
      }, behavior.delayMs);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      stubs[name] = { server, received, behavior, url: `http://127.0.0.1:${server.address().port}` };
      resolve();
    });
  });
}

const sign = (raw) => `sha256=${crypto.createHmac('sha256', SECRET).update(raw).digest('hex')}`;

/** Um corpo de entrega da Meta com as mudanças dadas: `[wabaId, field, phoneNumberId?, value?]`. */
function delivery(...entries) {
  return {
    object: 'whatsapp_business_account',
    entry: entries.map(([waba, changes]) => ({
      id: waba,
      time: 1_700_000_000,
      changes: changes.map(([field, phone, extra = {}]) => ({
        field,
        value: { messaging_product: 'whatsapp', ...(phone ? { metadata: { display_phone_number: '551199999999', phone_number_id: phone } } : {}), ...extra }
      }))
    }))
  };
}

const textMessage = { messages: [{ from: '5511988887777', id: 'wamid.SEGREDO-DO-TEXTO', type: 'text', text: { body: 'texto do cliente que não pode ser guardado' } }] };

async function post(rawOrObject, { signature, headers = {} } = {}) {
  const raw = Buffer.isBuffer(rawOrObject) ? rawOrObject : Buffer.from(JSON.stringify(rawOrObject), 'utf8');
  const res = await fetch(`${panelUrl}/api/meta-webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature ?? sign(raw), ...headers },
    body: raw
  });
  return { status: res.status, body: await res.json().catch(() => null), raw };
}

const events = () => getDb()('wa_meta_events').orderBy('id');

async function seedAccount({ tenantId = null, name, phone, waba, base, embedded = true, bridge = false, integration = 'cloud' }) {
  const create = () => WhatsAppAccount.create({
    name,
    purpose: 'support',
    flavor: 'v2',
    integration,
    meta_phone_number_id: integration === 'cloud' ? phone : null,
    meta_waba_id: integration === 'cloud' ? waba : null,
    meta_onboarding: embedded ? 'embedded' : 'manual',
    meta_bridge: bridge,
    base_url: base,
    status: 'connected',
    is_default: false,
    ...WhatsAppConfigService.encryptInstanceToken(META_TOKEN),
    ...WhatsAppConfigService.encryptWebhookToken(`webhook-${name}`)
  });
  return tenantId ? runInTenant(tenantId, create) : asTenant(create);
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  await Promise.all(['a', 'b'].map(startStub));
  desfazer = rotearEvolution((url) => {
    const target = { [new URL(EVO_A).origin]: 'a', [new URL(EVO_B).origin]: 'b' }[url.origin];
    return target ? `${stubs[target].url}${url.pathname}${url.search}` : null;
  });
  setMetaGraphFetcher(async (url, init) => {
    graphCalls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify(graph.body), { status: graph.status, headers: { 'Content-Type': 'application/json' } });
  });

  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  userToken = setup.body.data.token;
  userId = setup.body.data.user.id;

  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true,
    webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook',
    rateLimitPerMin: 60,
    cloudVerifyToken: CLOUD_VERIFY
  }));

  ids.a = (await seedAccount({ name: 'skygp_bridge_a', phone: PHONE_A, waba: WABA_A, base: EVO_A })).id;
  ids.b = (await seedAccount({ name: 'skygp_bridge_b', phone: PHONE_B, waba: WABA_B, base: EVO_B })).id;
  ids.manual = (await seedAccount({ name: 'skygp_bridge_manual', phone: '109876543210009', waba: '200000000000009', base: EVO_A, embedded: false })).id;
  ids.qr = (await seedAccount({ name: 'skygp_bridge_qr', base: EVO_A, integration: 'baileys' })).id;

  const beta = await insertReturningId('tenants', { slug: 'beta-bridge', name: 'Provedor Beta', status: 'active' });
  ids.betaTenant = beta;
  ids.beta = (await seedAccount({ tenantId: beta, name: 'skygp_bridge_beta', phone: PHONE_BETA, waba: WABA_BETA, base: EVO_A })).id;
});

beforeEach(async () => {
  for (const stub of Object.values(stubs)) {
    stub.received.length = 0;
    stub.behavior.status = 200;
    stub.behavior.delayMs = 0;
  }
  graphCalls.length = 0;
  graph.status = 200;
  graph.body = { success: true };
  process.env.META_WA_BRIDGE = '1';
  whatsappSignupLimiter.resetKey(`user:${userId}`);
  await getDb()('wa_meta_events').del();
});

after(async () => {
  setMetaGraphFetcher(null);
  desfazer?.();
  for (const stub of Object.values(stubs)) await new Promise((resolve) => stub.server.close(resolve));
  await stopTestServers();
});


const PHONE_CLIENT = '5511977776666';

const echo = (over = {}) => ({
  from: '551199999999',
  to: PHONE_CLIENT,
  to_user_id: 'BR.1234567890',
  id: 'wamid.ECO-1',
  timestamp: '1739321024',
  type: 'text',
  text: { body: 'respondi pelo celular' },
  ...over
});

const echoDelivery = (waba, phone, ...echoes) => delivery([waba, [['smb_message_echoes', phone, { message_echoes: echoes }]]]);

/** A linha do provedor `tenantId` (padrão: o principal). O `getDb()` cru não filtra: o `where` é o isolamento sob teste. */
const messageByExternalId = async (externalId, tenantId = null) => {
  const tenant = tenantId ?? (await asTenant(() => WhatsAppAccount.getById(ids.a))).tenant_id;
  return getDb()('wa_messages').where({ external_id: externalId, tenant_id: tenant }).first();
};

describe('eco do celular → mensagem de saída', () => {
  it('um texto vira bolha de SAÍDA na conversa do cliente, enviada, sem mexer na janela de 24 h', async () => {
    const res = await post(echoDelivery(WABA_A, PHONE_A, echo()));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.local, [{ field: 'smb_message_echoes', stored: 1, adopted: 0, duplicate: 0, skipped: {} }]);

    const row = await messageByExternalId('wamid.ECO-1');
    assert.equal(row.direction, 'out');
    assert.equal(row.body, 'respondi pelo celular');
    assert.equal(row.delivery_status, 'sent');
    const conversation = await asTenant(() => getDb()('wa_conversations').where({ id: row.conversation_id }).first());
    assert.equal(conversation.wa_phone_e164, PHONE_CLIENT);
    assert.equal(conversation.last_inbound_at, null, 'o eco não é mensagem do cliente: a janela de 24 h não anda');
  });

  it('o número do cliente com "+" é o mesmo cliente', async () => {
    await post(echoDelivery(WABA_A, PHONE_A, echo({ id: 'wamid.ECO-MAIS', to: `+${PHONE_CLIENT}` })));
    const row = await messageByExternalId('wamid.ECO-MAIS');
    const conversation = await asTenant(() => getDb()('wa_conversations').where({ id: row.conversation_id }).first());
    assert.equal(conversation.wa_phone_e164, PHONE_CLIENT);
  });

  it('a mesma entrega duas vezes (a Meta reenviou) não duplica a mensagem', async () => {
    const body = echoDelivery(WABA_A, PHONE_A, echo({ id: 'wamid.ECO-DUP' }));
    await post(body);
    const second = await post(body);
    assert.equal(second.status, 200);
    assert.equal(second.body.local[0].duplicate, 1);
    const rows = await asTenant(() => getDb()('wa_messages').where({ external_id: 'wamid.ECO-DUP' }));
    assert.equal(rows.length, 1);
  });

  it('o eco de algo que o PAINEL enviou adota a linha que já existe, sem criar bolha nova', async () => {
    const first = await post(echoDelivery(WABA_A, PHONE_A, echo({ id: 'wamid.ECO-SEED', text: { body: 'primeira' } })));
    assert.equal(first.status, 200);
    const seeded = await messageByExternalId('wamid.ECO-SEED');
    // O painel enviou "pelo painel": linha de saída ainda sem o id da Meta.
    const insert = () => getDb()('wa_messages').insert({
      conversation_id: seeded.conversation_id, direction: 'out', body: 'enviada pelo painel', external_id: null,
      is_note: false, delivery_status: 'sent', tenant_id: seeded.tenant_id, created_at: new Date(), updated_at: new Date()
    });
    await asTenant(insert);
    const res = await post(echoDelivery(WABA_A, PHONE_A, echo({ id: 'wamid.ECO-PAINEL', text: { body: 'enviada pelo painel' } })));
    assert.equal(res.body.local[0].adopted, 1);
    const rows = await asTenant(() => getDb()('wa_messages').where({ conversation_id: seeded.conversation_id, body: 'enviada pelo painel' }));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].external_id, 'wamid.ECO-PAINEL');
  });

  it('mídia entra sem anexo, com o resumo do tipo (os bytes são da B3)', async () => {
    const res = await post(echoDelivery(WABA_A, PHONE_A, echo({
      id: 'wamid.ECO-IMG', type: 'image', text: undefined, image: { mime_type: 'image/jpeg', caption: 'segue a foto' }
    })));
    assert.equal(res.status, 200);
    const row = await messageByExternalId('wamid.ECO-IMG');
    assert.equal(row.direction, 'out');
    assert.equal(row.attachment_path ?? null, null);
    assert.ok(row.body, 'o balão diz o que foi');
  });

  it('pula com motivo, sem gravar nada: sem telefone, telefone inválido, apagar, editar, tipo desconhecido, sem id', async () => {
    const res = await post(echoDelivery(
      WABA_A, PHONE_A,
      echo({ id: 'wamid.P-1', to: undefined }),
      echo({ id: 'wamid.P-2', to: 'US.123abc' }),
      echo({ id: 'wamid.P-3', type: 'revoke', text: undefined, revoke: { original_message_id: 'wamid.X' } }),
      echo({ id: 'wamid.P-4', type: 'edit', text: undefined, edit: { original_message_id: 'wamid.X' } }),
      echo({ id: 'wamid.P-5', type: 'reaction', text: undefined }),
      echo({ id: '' })
    ));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.local[0].skipped, {
      no_phone: 1, invalid_phone: 1, echo_revoke: 1, echo_edit: 1, unsupported_type: 1, no_message_id: 1
    });
    for (const id of ['wamid.P-1', 'wamid.P-2', 'wamid.P-3', 'wamid.P-4', 'wamid.P-5']) {
      assert.equal(await messageByExternalId(id), undefined);
    }
  });

  it('o eco continua indo ao Evolution, byte a byte, como na B1 (a duplicata é absorvida pelo external_id)', async () => {
    const res = await post(echoDelivery(WABA_A, PHONE_A, echo({ id: 'wamid.ECO-FWD' })));
    assert.equal(res.status, 200);
    assert.equal(stubs.a.received.length, 1);
    assert.equal(stubs.a.received[0].body.equals(res.raw), true);
  });

  it('o número do cadastro MANUAL não entra na ponte: nada é tratado localmente', async () => {
    const res = await post(echoDelivery('200000000000009', '109876543210009', echo({ id: 'wamid.ECO-MANUAL' })));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.local, [{ field: 'smb_message_echoes', skipped: 'not_embedded' }]);
    assert.equal(await messageByExternalId('wamid.ECO-MANUAL'), undefined);
  });

  it('cada provedor grava na conversa do PRÓPRIO: o eco do número do beta não aparece no alfa', async () => {
    await post(echoDelivery(WABA_BETA, PHONE_BETA, echo({ id: 'wamid.ECO-BETA', text: { body: 'só do beta' } })));
    assert.equal(await messageByExternalId('wamid.ECO-BETA'), undefined, 'o provedor principal não vê');
    const row = await messageByExternalId('wamid.ECO-BETA', ids.betaTenant);
    assert.equal(row.body, 'só do beta');
  });

  it('uma falha ao tratar vira 500, para a Meta reenviar', async () => {
    const original = console.error;
    console.error = () => {};
    const { default: WaInboundService } = await import('../src/services/waInboundService.js');
    const handle = WaInboundService.handle;
    WaInboundService.handle = async () => { throw new Error('banco fora'); };
    try {
      const res = await post(echoDelivery(WABA_A, PHONE_A, echo({ id: 'wamid.ECO-FALHA' })));
      assert.equal(res.status, 500);
      assert.equal(res.body.failed, 1);
    } finally {
      WaInboundService.handle = handle;
      console.error = original;
    }
  });
});

const accountUpdate = (waba, value) => delivery([waba, [['account_update', null, value]]]);
const statusOf = (id, tenantId = null) => {
  const read = () => getDb()('whatsapp_accounts').where({ id }).first();
  return tenantId ? runInTenant(tenantId, read) : asTenant(read);
};

describe('account_update', () => {
  it('ACCOUNT_OFFBOARDED desconecta o número e diz por quê; ACCOUNT_RECONNECTED o reconecta', async () => {
    await asTenant(() => WhatsAppAccount.update(ids.a, { status: 'connected', last_error: null }));
    const off = await post(accountUpdate(WABA_A, { event: 'ACCOUNT_OFFBOARDED' }));
    assert.equal(off.status, 200);
    let row = await statusOf(ids.a);
    assert.equal(row.status, 'disconnected');
    assert.equal(row.last_error, 'meta_offboarded');

    await post(accountUpdate(WABA_A, { event: 'ACCOUNT_RECONNECTED' }));
    row = await statusOf(ids.a);
    assert.equal(row.status, 'connected');
    assert.equal(row.last_error, null);
  });

  it('PARTNER_REMOVED guarda o motivo que a Meta deu, só se for um código conhecido em forma', async () => {
    await post(accountUpdate(WABA_B, { event: 'PARTNER_REMOVED', disconnection_info: { reason: 'PRIMARY_INACTIVITY', initiated_by: 'SYSTEM' } }));
    assert.equal((await statusOf(ids.b)).last_error, 'meta_primary_inactivity');
    await asTenant(() => WhatsAppAccount.update(ids.b, { status: 'connected', last_error: null }));
    await post(accountUpdate(WABA_B, { event: 'PARTNER_REMOVED', disconnection_info: { reason: '<script>alert(1)</script>' } }));
    assert.equal((await statusOf(ids.b)).last_error, 'meta_partner_removed');
  });

  it('só muda o número que o evento cita, quando a WABA tem mais de um', async () => {
    const other = await seedAccount({ name: 'skygp_bridge_a2', phone: '109876543210077', waba: WABA_A, base: EVO_A });
    await asTenant(() => WhatsAppAccount.update(ids.a, { phone_e164: '551111112222', status: 'connected' }));
    await asTenant(() => WhatsAppAccount.update(other.id, { phone_e164: '551133334444', status: 'connected' }));
    await post(accountUpdate(WABA_A, { event: 'ACCOUNT_OFFBOARDED', phone_number: '+55 11 3333-4444' }));
    assert.equal((await statusOf(other.id)).status, 'disconnected');
    assert.equal((await statusOf(ids.a)).status, 'connected');
  });

  it('um evento que o painel não trata (violação, preço, qualidade) só é encaminhado', async () => {
    await asTenant(() => WhatsAppAccount.update(ids.a, { status: 'connected', last_error: null }));
    const res = await post(accountUpdate(WABA_A, { event: 'ACCOUNT_VIOLATION', violation_info: { violation_type: 'ADULT' } }));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.local, [{ field: 'account_update', skipped: 'not_handled' }]);
    assert.equal((await statusOf(ids.a)).status, 'connected');
  });

  it('o evento de uma WABA não toca o número de outro provedor', async () => {
    await runInTenant(ids.betaTenant, () => WhatsAppAccount.update(ids.beta, { status: 'connected', last_error: null }));
    await post(accountUpdate(WABA_A, { event: 'ACCOUNT_OFFBOARDED' }));
    assert.equal((await statusOf(ids.beta, ids.betaTenant)).status, 'connected');
  });
});
