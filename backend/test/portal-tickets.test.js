import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';

// O limitador de mutações do portal (o mesmo das redes Wi-Fi) é por conta e baixo: sobe o teto só aqui,
// porque o teste abre dezenas de chamados em poucas contas.
process.env.RATE_LIMIT_SCALE = '20';

const { asTenant, authHeaders, call, defaultTenantId, getDb, runInTenant, startTestServers, stopTestServers } = await import('./helpers/harness.js');
const { default: CustomerPortalPasswordService } = await import('../src/services/customerPortalPasswordService.js');
const { default: DeviceService } = await import('../src/services/deviceService.js');
const { default: SgpService } = await import('../src/services/sgpService.js');
const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaOptOut } = await import('../src/models/WaOptOut.js');
const { default: User } = await import('../src/models/User.js');
const { default: TenantUser } = await import('../src/models/TenantUser.js');
const { default: Setting } = await import('../src/models/Setting.js');

/**
 * Os chamados do portal: o assinante abre pela sessão da ONT dele, o painel
 * lista e resolve. O contrato vem da sessão (nunca do corpo), o estado da ONT é
 * medido no servidor, e o que o cliente escreve não vai para a trilha.
 */
const { tinsertReturningId } = await import('../src/config/database.js');

let portalUrl;
let panelUrl;
let tenantId;
let adminToken;
let viewerToken;
let supportAccountId;
const sessions = {};
const semear = (tabela, linha) => runInTenant(tenantId, () => tinsertReturningId(tabela, linha));
const original = {};
let ontStatus = 'online';
let sgpOpened = [];
let sgpFails = false;

const FONE = { ana: '5593981130001', bia: '5593981130002', cadu: '5593981130003' };

async function entrar(db, chave, n, contract, phone) {
  const created = await CustomerPortalPasswordService.createRecord();
  const customerId = `CSG-TKT${chave.toUpperCase().padEnd(4, 'X')}-${String(n).repeat(6)}`;
  await db('customer_accounts').insert({
    tenant_id: tenantId, customer_id: customerId, device_id: `tkt-dev-${chave}`, identity_hash: String(n).padEnd(64, '0'),
    software_id: 'V1', pppoe_username: `tkt${n}@isp`, active: true, ...created.record
  });
  await db('sgp_links').insert({
    tenant_id: tenantId, device_id: `tkt-dev-${chave}`, contract, client_name: `Cliente ${chave}`, phone_e164: phone, state: 'active'
  });
  const login = await call(`${portalUrl}/api/customer/login`, { method: 'POST', body: { customerId, password: created.password } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  sessions[chave] = login.response.headers.getSetCookie().find((e) => e.startsWith('skygp_portal_session=')).split(';')[0];
}

const portal = (path, chave, options = {}) => call(`${portalUrl}/api/customer${path}`, {
  ...options, headers: { ...(chave ? { Cookie: sessions[chave] } : {}), ...(options.headers || {}) }
});
const abrir = (chave, body) => portal('/tickets', chave, { method: 'POST', body });
const painel = (path, token = adminToken, options = {}) => call(`${panelUrl}/api/whatsapp${path}`, { ...options, headers: authHeaders(token) });

const saidas = (phone) => getDb()('wa_messages')
  .join('wa_conversations', 'wa_conversations.id', 'wa_messages.conversation_id')
  .where('wa_conversations.wa_phone_e164', phone)
  .orderBy('wa_messages.id')
  .select('wa_messages.body', 'wa_messages.is_note', 'wa_messages.direction', 'wa_conversations.account_id');

before(async () => {
  ({ portalUrl, panelUrl } = await startTestServers());
  const db = getDb();
  tenantId = await defaultTenantId();
  await entrar(db, 'ana', 1, 'T-100', FONE.ana);
  await entrar(db, 'bia', 2, 'T-200', FONE.bia);
  await entrar(db, 'cadu', 3, 'T-300', FONE.cadu);

  for (const name of ['getConfig', 'isReady', 'resolveDeviceContract', 'openTicket']) original[name] = SgpService[name];
  original.getPanelOverview = DeviceService.getPanelOverview;
  SgpService.getConfig = async () => ({ ticketEnabled: false });
  SgpService.isReady = () => true;
  // O contrato sai do vínculo da ONT da sessão, como no resolvedor de verdade.
  SgpService.resolveDeviceContract = async (deviceId) => ({
    link: await db('sgp_links').where({ device_id: deviceId }).first()
  });
  SgpService.openTicket = async (args) => {
    if (sgpFails) throw new Error('SGP fora do ar');
    sgpOpened.push(args);
    return { ticket: '98765', message: null };
  };
  DeviceService.getPanelOverview = async () => ({ status: ontStatus });

  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  adminToken = setup.body.data.token;

  const userId = await runInTenant(tenantId, () => User.create({
    username: 'so-leitura', password: bcrypt.hashSync('senha-leitura-1', 10), role: 'viewer'
  }));
  await runInTenant(tenantId, () => TenantUser.create({ tenantId, userId, role: 'viewer' }));
  viewerToken = (await call(`${panelUrl}/api/auth/login`, { method: 'POST', body: { username: 'so-leitura', password: 'senha-leitura-1' } })).body.data.token;

  await asTenant(() => WhatsAppConfigService.saveConfig({ enabled: true, webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook' }));
  const suporte = await asTenant(() => WhatsAppAccount.create({
    name: 'painel-suporte', purpose: 'support', flavor: 'v2', base_url: 'https://evo.provedor.test',
    status: 'connected', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('t-suporte'),
    ...WhatsAppConfigService.encryptWebhookToken('w-suporte')
  }));
  supportAccountId = suporte.id;
});

after(async () => {
  const { getPanelOverview, ...sgp } = original;
  Object.assign(SgpService, sgp);
  DeviceService.getPanelOverview = getPanelOverview;
  await stopTestServers();
});

describe('abrir chamado pelo portal', () => {
  it('sem sessão é 401', async () => {
    assert.equal((await portal('/tickets', null)).status, 401);
    assert.equal((await abrir(null, { subject: 'slow' })).status, 401);
  });

  it('abre, devolve o protocolo AAAA-NNNNN e guarda o que o servidor mediu da ONT', async () => {
    ontStatus = 'offline';
    const r = await abrir('ana', { subject: 'no_internet', description: 'Luz vermelha piscando', phone: '(93) 98113-0001', preferredTime: 'evening' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const { id, protocol } = r.body.data;
    assert.match(protocol, new RegExp(`^${new Date().getFullYear()}-\\d{5}$`));
    assert.equal(protocol.split('-')[1], String(id).padStart(5, '0'));
    const row = await getDb()('portal_tickets').where({ id }).first();
    assert.equal(row.contract, 'T-100');
    assert.equal(row.status, 'open');
    assert.equal(row.ont_status, 'offline');
    assert.equal(row.preferred_time, 'evening');
    assert.equal(row.tenant_id, tenantId);
    assert.equal(row.phone, FONE.ana);
  });

  it('o navegador não informa o estado da ONT nem o contrato: o corpo não vale', async () => {
    ontStatus = 'online';
    const r = await abrir('bia', { subject: 'slow', contract: 'T-100', ontStatus: 'offline', status: 'resolved', tenant_id: 99 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const row = await getDb()('portal_tickets').where({ id: r.body.data.id }).first();
    assert.equal(row.contract, 'T-200');
    assert.equal(row.ont_status, 'online');
    assert.equal(row.status, 'open');
    assert.equal(row.tenant_id, tenantId);
  });

  it('ONT ilegível fica "unknown"', async () => {
    const real = DeviceService.getPanelOverview;
    DeviceService.getPanelOverview = async () => { throw new Error('GenieACS fora'); };
    try {
      const r = await abrir('cadu', { subject: 'wifi' });
      assert.equal(r.status, 201);
      assert.equal((await getDb()('portal_tickets').where({ id: r.body.data.id }).first()).ont_status, 'unknown');
      await getDb()('portal_tickets').where({ id: r.body.data.id }).del();
    } finally {
      DeviceService.getPanelOverview = real;
    }
  });

  it('recusa assunto fora da lista, telefone inválido e texto longo demais', async () => {
    for (const subject of [undefined, 'hack', '__proto__', 'constructor', 7, ['slow']]) {
      const r = await abrir('cadu', { subject });
      assert.equal(r.status, 400, String(subject));
      assert.equal(r.body.code, 'invalid_subject');
    }
    const fone = await abrir('cadu', { subject: 'slow', phone: '12' });
    assert.equal(fone.status, 400);
    assert.equal(fone.body.code, 'invalid_phone');
    const longo = await abrir('cadu', { subject: 'slow', description: 'x'.repeat(1001) });
    assert.equal(longo.status, 400);
    assert.equal(longo.body.code, 'description_too_long');
    const limite = await abrir('cadu', { subject: 'slow', description: 'x'.repeat(1000) });
    assert.equal(limite.status, 201);
    await getDb()('portal_tickets').where({ id: limite.body.data.id }).del();
  });

  it('no máximo 3 abertos por contrato: o quarto é 429, e resolver um libera outro', async () => {
    const ids = [];
    for (let i = 0; i < 3; i += 1) {
      const r = await abrir('cadu', { subject: 'other' });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      ids.push(r.body.data.id);
    }
    const quarto = await abrir('cadu', { subject: 'other' });
    assert.equal(quarto.status, 429);
    assert.equal(quarto.body.code, 'tickets_limit');
    // O limite é por contrato: outro contrato abre normalmente.
    assert.equal((await abrir('bia', { subject: 'billing' })).status, 201);
    await getDb()('portal_tickets').where({ id: ids[0] }).update({ status: 'resolved', resolved_at: new Date() });
    assert.equal((await abrir('cadu', { subject: 'other' })).status, 201);
    await getDb()('portal_tickets').where({ contract: 'T-300' }).del();
  });

  it('a lista traz só os chamados do contrato da sessão, do mais novo ao mais antigo', async () => {
    const ana = await portal('/tickets', 'ana');
    assert.equal(ana.status, 200);
    assert.equal(ana.body.data.enabled, true);
    assert.ok(ana.body.data.tickets.length >= 1);
    for (const item of ana.body.data.tickets) {
      assert.deepEqual(Object.keys(item).sort(), ['createdAt', 'id', 'protocol', 'resolvedAt', 'status', 'subject']);
    }
    const contratos = await getDb()('portal_tickets').whereIn('id', ana.body.data.tickets.map((t) => t.id)).pluck('contract');
    assert.deepEqual([...new Set(contratos)], ['T-100']);
    const ordem = ana.body.data.tickets.map((t) => t.id);
    assert.deepEqual(ordem, [...ordem].sort((a, b) => b - a));
    const texto = JSON.stringify(ana.body);
    assert.equal(texto.includes('Luz vermelha'), false, 'o texto do chamado não volta na lista');
  });

  it('a lista traz no máximo 20', async () => {
    const rows = Array.from({ length: 25 }, () => ({ tenant_id: tenantId, contract: 'T-LISTA', subject: 'slow', status: 'open', ont_status: 'unknown', created_at: new Date() }));
    await getDb()('portal_tickets').insert(rows);
    await getDb()('sgp_links').where({ device_id: 'tkt-dev-cadu' }).update({ contract: 'T-LISTA' });
    try {
      const r = await portal('/tickets', 'cadu');
      assert.equal(r.body.data.tickets.length, 20);
    } finally {
      await getDb()('sgp_links').where({ device_id: 'tkt-dev-cadu' }).update({ contract: 'T-300' });
      await getDb()('portal_tickets').where({ contract: 'T-LISTA' }).del();
    }
  });

  it('com a opção desligada: lista diz enabled=false e a abertura é 409', async () => {
    await asTenant(() => Setting.upsert('portalTickets', 'false'));
    try {
      const lista = await portal('/tickets', 'ana');
      assert.equal(lista.body.data.enabled, false);
      const r = await abrir('ana', { subject: 'slow' });
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'tickets_disabled');
    } finally {
      await asTenant(() => Setting.upsert('portalTickets', 'true'));
    }
  });

  it('o SGP recebe o chamado quando ligado; se ele falha, o chamado local fica', async () => {
    const getConfig = SgpService.getConfig;
    SgpService.getConfig = async () => ({ ticketEnabled: true });
    try {
      await getDb()('portal_tickets').where({ contract: 'T-200' }).del();
      sgpOpened = [];
      const bom = await abrir('bia', { subject: 'wifi', description: 'sem sinal no quarto' });
      assert.equal(bom.status, 201, JSON.stringify(bom.body));
      assert.equal(sgpOpened.length, 1);
      assert.equal(sgpOpened[0].contract, 'T-200');
      assert.match(sgpOpened[0].content, new RegExp(bom.body.data.protocol));
      assert.equal((await getDb()('portal_tickets').where({ id: bom.body.data.id }).first()).sgp_ticket, '98765');

      sgpFails = true;
      const ruim = await abrir('bia', { subject: 'slow' });
      assert.equal(ruim.status, 201, JSON.stringify(ruim.body));
      assert.equal((await getDb()('portal_tickets').where({ id: ruim.body.data.id }).first()).sgp_ticket, null);
    } finally {
      sgpFails = false;
      SgpService.getConfig = getConfig;
      await getDb()('portal_tickets').where({ contract: 'T-200' }).del();
    }
  });

  it('deixa uma nota interna na conversa do assinante e não manda nada a ele', async () => {
    const r = await abrir('bia', { subject: 'no_internet' });
    assert.equal(r.status, 201);
    const mensagens = await saidas(FONE.bia);
    assert.ok(mensagens.length >= 1);
    for (const m of mensagens) {
      assert.equal(Boolean(m.is_note), true, 'só nota interna, nada ao cliente');
      assert.equal(m.account_id, supportAccountId);
    }
    assert.match(mensagens.at(-1).body, new RegExp(r.body.data.protocol));
    await getDb()('portal_tickets').where({ contract: 'T-200' }).del();
  });

  it('liga o chamado à queda aberta da ONT', async () => {
    const incidente = await semear('outage_incidents', { node_id: 'ODP-T', node_name: 'ODP Tickets', status: 'open', started_at: new Date() });
    await semear('outage_incident_devices', { incident_id: incidente, device_id: 'tkt-dev-bia', contract: 'T-200' });
    const r = await abrir('bia', { subject: 'no_internet' });
    assert.equal(r.status, 201);
    assert.equal((await getDb()('portal_tickets').where({ id: r.body.data.id }).first()).incident_id, incidente);
    const semQueda = await abrir('ana', { subject: 'slow' });
    assert.equal((await getDb()('portal_tickets').where({ id: semQueda.body.data.id }).first()).incident_id, null);
    await getDb()('outage_incident_devices').where({ incident_id: incidente }).del();
    await getDb()('outage_incidents').where({ id: incidente }).del();
  });

  it('sessão de revenda sem ONT é recusada', async () => {
    const r = await call(`${portalUrl}/api/customer/tickets`, { method: 'POST', body: { subject: 'slow' } });
    assert.equal(r.status, 401);
    const lista = await call(`${portalUrl}/api/customer/tickets`);
    assert.equal(lista.status, 401);
  });
});

describe('endurecimento do chamado', () => {
  const limpar = () => getDb()('portal_tickets').del();

  it('vínculo guardado de outra conta (dono anterior da ONT) não lista nada', async () => {
    await limpar();
    const db = getDb();
    await db('portal_tickets').insert({ tenant_id: tenantId, contract: 'T-300', subject: 'slow', status: 'open', ont_status: 'unknown', created_at: new Date() });
    await db('sgp_links').where({ device_id: 'tkt-dev-cadu' }).update({ account_id: (await db('customer_accounts').where({ device_id: 'tkt-dev-ana' }).first()).id });
    try {
      assert.deepEqual((await portal('/tickets', 'cadu')).body.data.tickets, []);
    } finally {
      await db('sgp_links').where({ device_id: 'tkt-dev-cadu' }).update({ account_id: null });
    }
    assert.equal((await portal('/tickets', 'cadu')).body.data.tickets.length, 1);
    await limpar();
  });

  it('telefone digitado nunca é destino: sem telefone no cadastro, não há conversa nem mensagem', async () => {
    await limpar();
    const db = getDb();
    await db('sgp_links').where({ device_id: 'tkt-dev-cadu' }).update({ phone_e164: null });
    const digitado = '5593981139999';
    try {
      const r = await abrir('cadu', { subject: 'slow', phone: digitado });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal((await db('portal_tickets').where({ id: r.body.data.id }).first()).phone, digitado);
      assert.equal(await db('wa_conversations').where({ wa_phone_e164: digitado }).first(), undefined);
      const resolvido = await painel(`/portal-tickets/${r.body.data.id}/resolve`, adminToken, { method: 'POST' });
      assert.equal(resolvido.status, 200);
      assert.equal(await db('wa_conversations').where({ wa_phone_e164: digitado }).first(), undefined);
    } finally {
      await db('sgp_links').where({ device_id: 'tkt-dev-cadu' }).update({ phone_e164: FONE.cadu });
      await limpar();
    }
  });

  it('com o SGP fora, o chamado nasce pelo vínculo guardado; sem contrato nenhum, 404', async () => {
    await limpar();
    const real = SgpService.resolveDeviceContract;
    SgpService.resolveDeviceContract = async () => { throw new Error('SGP fora do ar'); };
    try {
      const r = await abrir('cadu', { subject: 'wifi' });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal((await getDb()('portal_tickets').where({ id: r.body.data.id }).first()).contract, 'T-300');
      await getDb()('sgp_links').where({ device_id: 'tkt-dev-cadu' }).update({ account_id: (await getDb()('customer_accounts').where({ device_id: 'tkt-dev-ana' }).first()).id });
      const semDono = await abrir('cadu', { subject: 'wifi' });
      assert.equal(semDono.status, 404);
      assert.equal(semDono.body.code, 'no_contract');
    } finally {
      SgpService.resolveDeviceContract = real;
      await getDb()('sgp_links').where({ device_id: 'tkt-dev-cadu' }).update({ account_id: null });
      await limpar();
    }
  });

  it('limpa controles e marcas de direção do texto, mantendo a quebra de linha', async () => {
    await limpar();
    const r = await abrir('cadu', { subject: 'other', description: '  oi\u0000 mundo\u202Eabc\u200B\n\n\n\n\nfim\u0007  ', phone: '(93) 98113\u2066-0003\u0000' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const row = await getDb()('portal_tickets').where({ id: r.body.data.id }).first();
    assert.equal(row.description, 'oi mundoabc\n\nfim');
    assert.equal(row.phone, '5593981130003');
    await limpar();
  });

  it('dois pedidos paralelos acima do limite: só cabem os que faltam', async () => {
    await limpar();
    const db = getDb();
    await db('portal_tickets').insert([1, 2].map(() => ({ tenant_id: tenantId, contract: 'T-300', subject: 'slow', status: 'open', ont_status: 'unknown', created_at: new Date() })));
    const [a, b] = await Promise.all([abrir('cadu', { subject: 'slow' }), abrir('cadu', { subject: 'slow' })]);
    const codigos = [a.status, b.status].sort();
    assert.deepEqual(codigos, [201, 429]);
    assert.equal((await db('portal_tickets').where({ contract: 'T-300', status: 'open' }).count({ n: '*' }).first()).n, 3);
    await limpar();
  });

  it('etapa lenta (ONT) não segura a resposta além do teto, e o chamado já está gravado', async () => {
    await limpar();
    const PortalTicketService = (await import('../src/services/portalTicketService.js')).default;
    const real = DeviceService.getPanelOverview;
    const teto = PortalTicketService.stageTimeoutMs;
    PortalTicketService.stageTimeoutMs = 150;
    DeviceService.getPanelOverview = () => new Promise((resolve) => { setTimeout(() => resolve({ status: 'online' }), 1500).unref(); });
    try {
      const inicio = Date.now();
      const r = await abrir('cadu', { subject: 'slow' });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.ok(Date.now() - inicio < 1200, 'a resposta não esperou a etapa lenta');
      assert.ok(await getDb()('portal_tickets').where({ id: r.body.data.id }).first());
    } finally {
      PortalTicketService.stageTimeoutMs = teto;
      DeviceService.getPanelOverview = real;
      await new Promise((resolve) => { setTimeout(resolve, 1600); });
      await limpar();
    }
  });
});

describe('os chamados no painel', () => {
  it('exige sessão e a permissão de leitura', async () => {
    assert.equal((await call(`${panelUrl}/api/whatsapp/portal-tickets`)).status, 401);
    assert.equal((await painel('/portal-tickets', viewerToken)).status, 403);
    assert.equal((await painel('/portal-tickets/1/resolve', viewerToken, { method: 'POST' })).status, 403);
  });

  it('lista com os campos do contrato, filtro de situação e a contagem de abertos', async () => {
    await getDb()('portal_tickets').del();
    ontStatus = 'offline';
    const incidente = await semear('outage_incidents', { node_id: 'ODP-P', node_name: 'ODP Praça', status: 'open', started_at: new Date() });
    await semear('outage_incident_devices', { incident_id: incidente, device_id: 'tkt-dev-ana', contract: 'T-100' });
    const a = await abrir('ana', { subject: 'no_internet', description: 'sem internet desde cedo', preferredTime: 'morning' });
    const b = await abrir('bia', { subject: 'billing' });
    await getDb()('portal_tickets').where({ id: b.body.data.id }).update({ status: 'resolved', resolved_at: new Date(), resolved_by: 'operator' });

    const abertos = await painel('/portal-tickets');
    assert.equal(abertos.status, 200, JSON.stringify(abertos.body));
    assert.equal(abertos.body.data.openCount, 1);
    assert.equal(abertos.body.data.tickets.length, 1);
    const item = abertos.body.data.tickets[0];
    assert.deepEqual(Object.keys(item).sort(), [
      'clientName', 'contract', 'createdAt', 'description', 'id', 'incident', 'ontStatus', 'phone', 'preferredTime',
      'protocol', 'resolvedAt', 'resolvedBy', 'sgpTicket', 'status', 'subject'
    ]);
    assert.equal(item.protocol, a.body.data.protocol);
    assert.equal(item.contract, 'T-100');
    assert.equal(item.clientName, 'Cliente ana');
    assert.equal(item.ontStatus, 'offline');
    assert.equal(item.description, 'sem internet desde cedo');
    assert.deepEqual(item.incident, { id: incidente, nodeName: 'ODP Praça' });
    assert.equal(item.resolvedBy, null);

    const resolvidos = await painel('/portal-tickets?status=resolved');
    assert.equal(resolvidos.body.data.tickets.length, 1);
    assert.equal(resolvidos.body.data.tickets[0].resolvedBy, 'operator');
    assert.equal(resolvidos.body.data.openCount, 1);
    assert.equal((await painel('/portal-tickets?status=all')).body.data.tickets.length, 2);
    await getDb()('outage_incident_devices').where({ incident_id: incidente }).del();
    await getDb()('outage_incidents').where({ id: incidente }).del();
  });

  it('resolver marca, avisa o cliente pela conta de suporte e grava a trilha sem dado do cliente', async () => {
    const r = await abrir('ana', { subject: 'slow', description: 'SEGREDO-DO-CLIENTE-123' });
    const { id, protocol } = r.body.data;
    const antes = (await saidas(FONE.ana)).length;
    const resolvido = await painel(`/portal-tickets/${id}/resolve`, adminToken, { method: 'POST' });
    assert.equal(resolvido.status, 200, JSON.stringify(resolvido.body));
    assert.equal(resolvido.body.data.ticket.status, 'resolved');
    assert.equal(resolvido.body.data.ticket.resolvedBy, 'operator');
    assert.ok(resolvido.body.data.ticket.resolvedAt);

    const depois = await saidas(FONE.ana);
    assert.equal(depois.length, antes + 1);
    const aviso = depois.at(-1);
    assert.equal(Boolean(aviso.is_note), false);
    assert.equal(aviso.direction, 'out');
    assert.equal(aviso.account_id, supportAccountId);
    assert.match(aviso.body, new RegExp(protocol));

    const trilha = await getDb()('audit_log').where({ action: 'whatsapp.portal_ticket_resolved' });
    assert.equal(trilha.length >= 1, true);
    const linha = trilha.at(-1);
    const texto = JSON.stringify(linha);
    assert.equal(texto.includes('SEGREDO-DO-CLIENTE-123'), false);
    assert.equal(texto.includes(FONE.ana), false);
    assert.equal(texto.includes('Cliente ana'), false);
    assert.match(texto, new RegExp(protocol));

    // Resolver de novo não avisa nem grava outra trilha.
    const outra = await painel(`/portal-tickets/${id}/resolve`, adminToken, { method: 'POST' });
    assert.equal(outra.status, 200);
    assert.equal((await saidas(FONE.ana)).length, antes + 1);
    assert.equal((await getDb()('audit_log').where({ action: 'whatsapp.portal_ticket_resolved' })).length, trilha.length);
  });

  it('quem pediu para não receber mensagens não é avisado, e o chamado resolve do mesmo jeito', async () => {
    await asTenant(() => WaOptOut.record({ waPhone: FONE.bia, origin: 'operator', reasonText: 'teste' }));
    const r = await abrir('bia', { subject: 'wifi' });
    const antes = (await saidas(FONE.bia)).filter((m) => !m.is_note).length;
    const resolvido = await painel(`/portal-tickets/${r.body.data.id}/resolve`, adminToken, { method: 'POST' });
    assert.equal(resolvido.status, 200, JSON.stringify(resolvido.body));
    assert.equal(resolvido.body.data.ticket.status, 'resolved');
    assert.equal((await saidas(FONE.bia)).filter((m) => !m.is_note).length, antes);
  });

  it('id que não existe é 404', async () => {
    assert.equal((await painel('/portal-tickets/999999/resolve', adminToken, { method: 'POST' })).status, 404);
    assert.equal((await painel('/portal-tickets/abc/resolve', adminToken, { method: 'POST' })).status, 404);
  });

  it('o chamado de outro provedor não aparece na lista e responde 404 ao resolver', async () => {
    const db = getDb();
    // Suspenso: o painel continua resolvendo o provedor único ativo.
    await db('tenants').insert({ slug: 'beta-chamados', name: 'Provedor Beta', status: 'suspended' });
    const beta = (await db('tenants').where({ slug: 'beta-chamados' }).first()).id;
    const [idBeta] = await db('portal_tickets').insert({
      tenant_id: beta, contract: 'T-100', subject: 'slow', status: 'open', ont_status: 'unknown', created_at: new Date()
    }).returning('id').then((rows) => rows.map((x) => (typeof x === 'object' ? x.id : x)));
    const lista = await painel('/portal-tickets?status=all');
    assert.equal(lista.body.data.tickets.some((t) => t.id === idBeta), false);
    const r = await painel(`/portal-tickets/${idBeta}/resolve`, adminToken, { method: 'POST' });
    assert.equal(r.status, 404);
    assert.equal((await db('portal_tickets').where({ id: idBeta }).first()).status, 'open');
  });
});
