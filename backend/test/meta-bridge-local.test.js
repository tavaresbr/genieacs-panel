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
const fs = await import('node:fs');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const path = await import('node:path');
const { PNG } = await import('./helpers/attachmentSamples.js');
const { DATA_DIR } = await import('../src/config/paths.js');
const { setMetaMediaDownloader, urlDaMidiaDaMeta } = await import('../src/services/metaMediaService.js');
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

async function seedAccount({ tenantId = null, name, phone, waba, base, embedded = true, bridge = true, integration = 'cloud' }) {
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
    assert.deepEqual(res.body.local, [{ field: 'smb_message_echoes', stored: 1, adopted: 0, duplicate: 0, skipped: {}, media: {} }]);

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

  it('o número do cadastro MANUAL não entra na ponte: nem é resolvido, e nada é tratado localmente', async () => {
    const res = await post(echoDelivery('200000000000009', '109876543210009', echo({ id: 'wamid.ECO-MANUAL' })));
    assert.equal(res.status, 200);
    assert.equal(res.body.skipped, 'unknown_account');
    assert.equal(res.body.local, undefined);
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


describe('mídia do eco (B3): baixada pela Graph com o token do número', () => {
  const MEDIA_ID = '777000111222333';
  const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  const downloads = [];
  let bytes = PNG;

  const imageEcho = (id) => echo({
    id, type: 'image', text: undefined, image: { id: MEDIA_ID, mime_type: 'image/png', caption: 'segue a foto' }
  });
  const lookup = (over = {}) => {
    graph.body = { id: MEDIA_ID, url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1', mime_type: 'image/png', sha256: sha(PNG), file_size: PNG.length, ...over };
  };

  beforeEach(() => {
    downloads.length = 0;
    bytes = PNG;
    lookup();
    setMetaMediaDownloader(async (url, token) => { downloads.push({ url: String(url), token }); return bytes; });
  });
  after(() => setMetaMediaDownloader(null));

  it('guarda o arquivo como anexo da bolha de saída; o token vai só no cabeçalho, nunca na URL', async () => {
    const res = await post(echoDelivery(WABA_A, PHONE_A, imageEcho('wamid.MIDIA-1')));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.local[0].media, { downloaded: 1 });

    const row = await messageByExternalId('wamid.MIDIA-1');
    assert.equal(row.direction, 'out');
    assert.equal(row.body, 'segue a foto');
    assert.equal(row.attachment_type, 'image/png');
    assert.equal(fs.readFileSync(path.join(DATA_DIR, row.attachment_path)).length, PNG.length);

    assert.equal(graphCalls.length, 1);
    assert.match(graphCalls[0].url, new RegExp(`/${MEDIA_ID}$`));
    assert.equal(graphCalls[0].url.includes(META_TOKEN), false);
    assert.equal(graphCalls[0].init.headers.Authorization, `Bearer ${META_TOKEN}`);
    assert.deepEqual(downloads.map((d) => d.token), [META_TOKEN]);
  });

  it('a reentrega não baixa de novo', async () => {
    const body = echoDelivery(WABA_A, PHONE_A, imageEcho('wamid.MIDIA-2'));
    await post(body);
    const again = await post(body);
    assert.equal(again.body.local[0].duplicate, 1);
    assert.equal(downloads.length, 1);
    assert.equal(graphCalls.length, 1);
  });

  it('host que não é da Meta: nem chama o download (o token não sai), a mensagem entra sem anexo', async () => {
    for (const url of ['https://evil.example/x', 'http://lookaside.fbsbx.com/x', 'https://lookaside.fbsbx.com.evil.example/x', 'https://evilfbsbx.com/x', 'https://u:p@lookaside.fbsbx.com/x', 'https://lookaside.fbsbx.com:8443/x']) {
      downloads.length = 0;
      lookup({ url });
      const id = `wamid.MIDIA-HOST-${Math.random().toString(36).slice(2, 8)}`;
      const res = await post(echoDelivery(WABA_A, PHONE_A, imageEcho(id)));
      assert.deepEqual(res.body.local[0].media, { media_untrusted_host: 1 }, url);
      assert.equal(downloads.length, 0, url);
      const row = await messageByExternalId(id);
      assert.ok(row, 'a mensagem entra');
      assert.equal(row.attachment_path ?? null, null);
    }
  });

  it('SHA-256 que não bate: sem anexo, mensagem mantida', async () => {
    bytes = Buffer.concat([PNG, Buffer.from('lixo')]);
    const res = await post(echoDelivery(WABA_A, PHONE_A, imageEcho('wamid.MIDIA-SHA')));
    assert.deepEqual(res.body.local[0].media, { media_hash_mismatch: 1 });
    const row = await messageByExternalId('wamid.MIDIA-SHA');
    assert.equal(row.attachment_path ?? null, null);
    assert.equal(row.body, 'segue a foto');
  });

  it('a Graph recusa a consulta, arquivo grande demais ou download vazio: mensagem entra sem anexo, entrega 200', async () => {
    graph.status = 400; graph.body = { error: { code: 100, message: 'nope' } };
    let res = await post(echoDelivery(WABA_A, PHONE_A, imageEcho('wamid.MIDIA-G1')));
    assert.deepEqual(res.body.local[0].media, { media_lookup_failed: 1 });
    assert.equal(res.status, 200);

    graph.status = 200; lookup({ file_size: 26 * 1024 * 1024 });
    res = await post(echoDelivery(WABA_A, PHONE_A, imageEcho('wamid.MIDIA-G2')));
    assert.deepEqual(res.body.local[0].media, { media_too_large: 1 });

    lookup(); bytes = Buffer.alloc(0);
    res = await post(echoDelivery(WABA_A, PHONE_A, imageEcho('wamid.MIDIA-G3')));
    assert.deepEqual(res.body.local[0].media, { media_download_failed: 1 });
    for (const id of ['wamid.MIDIA-G1', 'wamid.MIDIA-G2', 'wamid.MIDIA-G3']) assert.ok(await messageByExternalId(id));
  });

  it('id de mídia que não é numérico nunca vira caminho na Graph', async () => {
    const res = await post(echoDelivery(WABA_A, PHONE_A, echo({
      id: 'wamid.MIDIA-ID', type: 'image', text: undefined, image: { id: '../../me/accounts', caption: 'x' }
    })));
    assert.deepEqual(res.body.local[0].media, { media_invalid_id: 1 });
    assert.equal(graphCalls.length, 0);
  });

  it('urlDaMidiaDaMeta aceita só https de host da Meta, sem credencial nem porta', () => {
    assert.ok(urlDaMidiaDaMeta('https://lookaside.fbsbx.com/a?b=1'));
    assert.ok(urlDaMidiaDaMeta('https://scontent.xx.fbcdn.net/a'));
    for (const bad of ['', 'nao-e-url', 'ftp://lookaside.fbsbx.com/a', 'https://fbsbx.com.evil.example/a', 'https://127.0.0.1/a']) {
      assert.equal(urlDaMidiaDaMeta(bad), null, bad);
    }
  });
});

describe('histórico (B4): importado sem reabrir nada', () => {
  const BUSINESS = '551199999999';
  const CLIENT = '5511966665555';
  const CLIENT2 = '5511955554444';
  const T0 = 1_700_000_000;

  const msg = (id, ts, from, extra = {}) => ({
    from, id, timestamp: String(ts), type: 'text', text: { body: `texto ${id}` }, history_context: { status: 'READ' }, ...extra
  });
  const thread = (phone, messages) => ({ id: phone, context: { wa_id: phone, user_id: `BR.${phone}` }, messages });
  const historyDelivery = (...threads) => delivery([WABA_A, [['history', PHONE_A, {
    metadata: { display_phone_number: BUSINESS, phone_number_id: PHONE_A },
    history: [{ metadata: { phase: 0, chunk_order: 1, progress: 55 }, threads }]
  }]]]);

  const rowsOf = (phone) => getDb()('wa_messages').where({ tenant_id: 1 }).whereIn('conversation_id',
    getDb()('wa_conversations').where({ wa_phone_e164: phone }).select('id')).orderBy('created_at').orderBy('id');
  const conversationOf = (phone) => getDb()('wa_conversations').where({ wa_phone_e164: phone }).first();
  const tenantOfA = async () => (await asTenant(() => WhatsAppAccount.getById(ids.a))).tenant_id;

  it('importa as duas pontas com o carimbo ORIGINAL; a conversa só do histórico entra encerrada, sem não lida e sem abrir a janela de 24 h', async () => {
    const res = await post(historyDelivery(thread(CLIENT, [
      msg('wamid.H-1', T0, BUSINESS, { history_context: { status: 'DELIVERED' } }),
      msg('wamid.H-2', T0 + 60, CLIENT),
      msg('wamid.H-3', T0 + 120, BUSINESS, { history_context: { status: 'ERROR' } })
    ])));
    assert.equal(res.status, 200);
    assert.equal(res.body.local[0].stored, 3);
    assert.equal(res.body.local[0].progress, 55);

    const rows = await rowsOf(CLIENT);
    assert.deepEqual(rows.map((r) => [r.external_id, r.direction, r.delivery_status]), [
      ['wamid.H-1', 'out', 'delivered'], ['wamid.H-2', 'in', null], ['wamid.H-3', 'out', null]
    ]);
    assert.equal(new Date(rows[0].created_at).getTime(), T0 * 1000);
    const conversation = await conversationOf(CLIENT);
    assert.ok(conversation.closed_at, 'encerrada: não lota "Abertas"');
    assert.ok(conversation.engaged_at, 'atendida: não lota "Sem resposta"');
    assert.equal(conversation.unread_count, 0);
    assert.equal(conversation.last_inbound_at, null);
    assert.equal(new Date(conversation.last_message_at).getTime(), (T0 + 120) * 1000);
  });

  it('a reentrega não duplica (e custa só a consulta dos ids)', async () => {
    const body = historyDelivery(thread(CLIENT2, [msg('wamid.R-1', T0, BUSINESS), msg('wamid.R-2', T0 + 5, CLIENT2)]));
    await post(body);
    const again = await post(body);
    assert.equal(again.status, 200);
    assert.equal(again.body.local[0].stored, 0);
    assert.equal(again.body.local[0].duplicate, 2);
    assert.equal((await rowsOf(CLIENT2)).length, 2);
  });

  it('conversa que já tinha mensagem ao vivo: histórico antigo NÃO a move para trás nem a fecha', async () => {
    const phone = '5511944443333';
    await post(echoDelivery(WABA_A, PHONE_A, echo({ id: 'wamid.VIVO-1', to: phone })));
    const before = await conversationOf(phone);
    await post(historyDelivery(thread(phone, [msg('wamid.H-OLD', T0, phone)])));
    const after = await conversationOf(phone);
    assert.equal(new Date(after.last_message_at).getTime(), new Date(before.last_message_at).getTime());
    assert.equal(after.closed_at ?? null, before.closed_at ?? null);
    assert.equal(after.last_inbound_at ?? null, null);
    assert.equal((await rowsOf(phone)).length, 2);
  });

  it('mídia: o marcador entra como texto; o arquivo que vem depois é anexado à mesma linha, uma vez só', async () => {
    const phone = '5511933332222';
    const mediaId = '888000111222333';
    await post(historyDelivery(thread(phone, [msg('wamid.M-1', T0, phone, { type: 'media_placeholder', text: undefined })])));
    let row = (await rowsOf(phone))[0];
    assert.match(row.body, /Mídia anterior/);
    assert.equal(row.attachment_path ?? null, null);

    const png = (await import('./helpers/attachmentSamples.js')).PNG;
    const { setMetaMediaDownloader } = await import('../src/services/metaMediaService.js');
    graph.body = { id: mediaId, url: 'https://lookaside.fbsbx.com/x', mime_type: 'image/png', sha256: crypto.createHash('sha256').update(png).digest('hex'), file_size: png.length };
    setMetaMediaDownloader(async () => png);
    try {
      const follow = delivery([WABA_A, [['history', PHONE_A, {
        messages: [{ from: phone, from_user_id: `BR.${phone}`, id: 'wamid.M-1', timestamp: String(T0), type: 'image', image: { id: mediaId, mime_type: 'image/png', caption: 'foto do modem' } }]
      }]]]);
      const first = await post(follow);
      assert.deepEqual(first.body.local[0].media, { attached: 1 });
      row = (await rowsOf(phone))[0];
      assert.equal(row.attachment_type, 'image/png');
      assert.equal(row.body, 'foto do modem');
      assert.equal(fs.readFileSync(path.join(DATA_DIR, row.attachment_path)).length, png.length);

      const second = await post(follow);
      assert.deepEqual(second.body.local[0].media, { already_attached: 1 });
      const orphan = await post(delivery([WABA_A, [['history', PHONE_A, {
        messages: [{ from: phone, id: 'wamid.NAO-EXISTE', timestamp: String(T0), type: 'image', image: { id: mediaId } }]
      }]]]));
      assert.deepEqual(orphan.body.local[0].media, { no_message: 1 });
    } finally {
      setMetaMediaDownloader(null);
    }
  });

  it('pula com motivo: sem telefone, remetente desconhecido, carimbo ruim, sem id', async () => {
    const res = await post(historyDelivery(
      { id: undefined, context: { user_id: 'BR.so-id' }, messages: [msg('wamid.S-1', T0, 'x'), msg('wamid.S-2', T0, 'y')] },
      thread('5511922221111', [
        msg('wamid.S-3', T0, '5599000000000'),
        msg('wamid.S-4', 'abc', BUSINESS),
        msg('', T0, BUSINESS)
      ])
    ));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.local[0].skipped, { no_phone: 2, unknown_sender: 1, bad_timestamp: 1, no_message_id: 1 });
    assert.equal((await rowsOf('5511922221111')).length, 0);
  });

  it('o provedor recusou compartilhar o histórico (2593109): fica registrado na conta, sem importar nada', async () => {
    const res = await post(delivery([WABA_A, [['history', PHONE_A, {
      history: [{ errors: [{ code: 2593109, title: 'History sync is turned off by the business from the WhatsApp Business App' }] }]
    }]]]));
    assert.equal(res.status, 200);
    assert.equal(res.body.local[0].declined, true);
    assert.equal((await statusOf(ids.a)).meta_sync_error, 'history_declined');
  });

  it('estourou o prazo: 500 para a Meta reenviar, e a reentrega completa o que faltou sem duplicar', async () => {
    const phone = '5511911110000';
    const body = historyDelivery(thread(phone, [msg('wamid.B-1', T0, BUSINESS), msg('wamid.B-2', T0 + 1, phone)]));
    const original = console.error;
    console.error = () => {};
    process.env.META_WA_HISTORY_BUDGET_MS = '0';
    try {
      const late = await post(body);
      assert.equal(late.status, 500);
    } finally {
      delete process.env.META_WA_HISTORY_BUDGET_MS;
      console.error = original;
    }
    const ok = await post(body);
    assert.equal(ok.status, 200);
    assert.equal((await rowsOf(phone)).length, 2);
  });

  it('o histórico do número do beta fica na conversa do beta', async () => {
    const phone = '5511900009999';
    await post(delivery([WABA_BETA, [['history', PHONE_BETA, {
      metadata: { display_phone_number: BUSINESS }, history: [{ threads: [thread(phone, [msg('wamid.BETA-H', T0, phone)])] }]
    }]]]));
    const tenant = await tenantOfA();
    assert.equal(await getDb()('wa_messages').where({ external_id: 'wamid.BETA-H', tenant_id: tenant }).first(), undefined);
    assert.ok(await getDb()('wa_messages').where({ external_id: 'wamid.BETA-H', tenant_id: ids.betaTenant }).first());
  });
});

describe('contatos da agenda (B5): guardados e usados só para dar nome', () => {
  const contact = (phone, extra = {}) => ({
    type: 'contact', action: 'add', metadata: { timestamp: '1739321024' },
    contact: { full_name: 'Pablo Morales', first_name: 'Pablo', phone_number: phone, user_id: `BR.${phone}` }, ...extra
  });
  const syncDelivery = (...items) => delivery([WABA_A, [['smb_app_state_sync', PHONE_A, { state_sync: items }]]]);
  const seed = (phone, pushName = '', { accountId = ids.a, tenantId = null } = {}) => {
    const make = () => WaConversation.ensure({ accountId, externalThreadId: `${phone}@s.whatsapp.net`, waPhone: phone, waLid: '', pushName });
    return tenantId ? runInTenant(tenantId, make) : asTenant(make);
  };
  const nameOf = (phone) => getDb()('wa_conversations').where({ wa_phone_e164: phone, account_id: ids.a }).first();

  it('dá o nome da agenda à conversa que ainda não tem nome', async () => {
    await seed('5511988880001');
    const res = await post(syncDelivery(contact('5511988880001')));
    assert.equal(res.status, 200);
    assert.equal(res.body.local[0].named, 1);
    assert.equal((await nameOf('5511988880001')).push_name, 'Pablo Morales');
  });

  it('nunca troca o nome que já está lá (o do operador ou o do cliente)', async () => {
    await seed('5511988880002', 'Nome que o operador corrigiu');
    const res = await post(syncDelivery(contact('5511988880002')));
    assert.equal(res.body.local[0].has_name, 1);
    assert.equal((await nameOf('5511988880002')).push_name, 'Nome que o operador corrigiu');
  });

  const saved = (phone, accountId = ids.a) => getDb()('wa_meta_contacts').where({ phone_e164: phone, account_id: accountId }).first();

  it('contato sem conversa NÃO cria conversa, mas fica guardado na agenda', async () => {
    const before = await getDb()('wa_conversations').count({ n: '*' }).first();
    const res = await post(syncDelivery(contact('5511988880003')));
    assert.equal(res.body.local[0].no_conversation, 1);
    assert.equal(res.body.local[0].saved, 1);
    const after = await getDb()('wa_conversations').count({ n: '*' }).first();
    assert.equal(Number(after.n), Number(before.n));
    assert.equal(await nameOf('5511988880003'), undefined);
    const row = await saved('5511988880003');
    assert.equal(row.name, 'Pablo Morales');
    assert.ok(row.tenant_id && row.tenant_id !== ids.betaTenant);
  });

  it('a conversa que nasce DEPOIS da sincronização já ganha o nome da agenda', async () => {
    await post(syncDelivery(contact('5511988880010')));
    // A grafia sem o 9 também acha o contato (a mesma regra das conversas).
    const created = await seed('5511988880010');
    assert.equal(created.push_name, 'Pablo Morales');
    const other = await seed('551188880011');
    assert.equal(other.push_name ?? null, null, 'só quem está na agenda ganha nome');
    await post(syncDelivery(contact('5511988880012')));
    const spelled = await seed('551188880012');
    assert.equal(spelled.push_name, 'Pablo Morales');
  });

  it('o nome que chega no próprio evento vence o da agenda', async () => {
    await post(syncDelivery(contact('5511988880013')));
    const created = await seed('5511988880013', 'Nome do WhatsApp');
    assert.equal(created.push_name, 'Nome do WhatsApp');
  });

  it('reentrega e nome novo atualizam a mesma linha', async () => {
    await post(syncDelivery(contact('5511988880014')));
    await post(syncDelivery(contact('5511988880014')));
    await post(syncDelivery(contact('5511988880014', { contact: { full_name: 'Pablo M.', phone_number: '5511988880014' } })));
    const rows = await getDb()('wa_meta_contacts').where({ phone_e164: '5511988880014', account_id: ids.a });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'Pablo M.');
  });

  it('remover da agenda apaga o contato guardado, mas não o nome já posto na conversa', async () => {
    await seed('5511988880015');
    await post(syncDelivery(contact('5511988880015')));
    assert.equal((await nameOf('5511988880015')).push_name, 'Pablo Morales');
    const res = await post(syncDelivery(contact('5511988880015', { action: 'remove' })));
    assert.equal(res.body.local[0].removed, 1);
    assert.equal(await saved('5511988880015'), undefined);
    assert.equal((await nameOf('5511988880015')).push_name, 'Pablo Morales');
    const again = await post(syncDelivery(contact('5511988880015', { action: 'remove' })));
    assert.deepEqual(again.body.local[0].skipped, { not_saved: 1 });
  });

  it('sem telefone, sem nome, nome que é o próprio número e ação desconhecida são pulados', async () => {
    await seed('5511988880004');
    const res = await post(syncDelivery(
      contact(undefined),
      contact('5511988880004', { contact: { phone_number: '5511988880004' } }),
      contact('5511988880004', { contact: { full_name: '5511988880004', phone_number: '5511988880004' } }),
      contact('5511988880004', { action: 'merge' }),
      { type: 'other' }
    ));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.local[0].skipped, { no_phone: 1, no_name: 2, unknown_action: 1, not_contact: 1 });
    assert.equal((await nameOf('5511988880004')).push_name ?? null, null);
    assert.equal(await saved('5511988880004'), undefined);
  });

  it('o nome é texto de exibição: controle e espaços são limpos, e o comprimento é limitado', async () => {
    await seed('5511988880005');
    await post(syncDelivery(contact('5511988880005', { contact: { full_name: `  Ana\u0000\n  ${'x'.repeat(300)}`, phone_number: '5511988880005' } })));
    const name = (await nameOf('5511988880005')).push_name;
    assert.ok(name.startsWith('Ana '));
    assert.ok(name.length <= 120);
    assert.equal(/[\u0000-\u001f]/.test(name), false);
  });

  it('a mesma pessoa em outro provedor não ganha o nome: cada um tem a própria agenda', async () => {
    await seed('5511988880006');
    await seed('5511988880006', '', { accountId: ids.beta, tenantId: ids.betaTenant });
    await post(syncDelivery(contact('5511988880006')));
    assert.equal((await nameOf('5511988880006')).push_name, 'Pablo Morales');
    const betaRow = await getDb()('wa_conversations').where({ wa_phone_e164: '5511988880006', account_id: ids.beta }).first();
    assert.equal(betaRow.push_name ?? null, null);
    assert.equal(await saved('5511988880006', ids.beta), undefined, 'a agenda de um provedor não vai para o outro');
  });

  it('estourou o prazo: 500 para a Meta reenviar; a reentrega completa', async () => {
    await seed('5511988880007');
    const body = syncDelivery(contact('5511988880007'));
    const original = console.error;
    console.error = () => {};
    process.env.META_WA_HISTORY_BUDGET_MS = '0';
    try {
      assert.equal((await post(body)).status, 500);
    } finally {
      delete process.env.META_WA_HISTORY_BUDGET_MS;
      console.error = original;
    }
    assert.equal((await post(body)).status, 200);
    assert.equal((await nameOf('5511988880007')).push_name, 'Pablo Morales');
  });
});
