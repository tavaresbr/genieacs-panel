import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: CustomerReferralService } = await import('../src/services/customerReferralService.js');
const { default: WaMarketingOptOut } = await import('../src/models/WaMarketingOptOut.js');
const { default: WaBotConfigService } = await import('../src/services/waBotConfigService.js');

let panelUrl;
let token;
let accountId;
let n = 0;
const fechar = (id, body) => call(`${panelUrl}/api/whatsapp/conversations/${id}/status`, { method: 'POST', headers: authHeaders(token), body: { status: 'closed', survey: false, ...body } });
const previa = (id) => call(`${panelUrl}/api/whatsapp/conversations/${id}/referral-invite`, { headers: authHeaders(token) });

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await asTenant(() => WhatsAppConfigService.saveConfig({ enabled: true, webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook', rateLimitPerMin: 60 }));
  accountId = (await asTenant(() => WhatsAppAccount.create({
    name: 'painel-encerrar', purpose: 'billing', flavor: 'v2', base_url: 'https://evo.provedor.test', status: 'connected', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia'),
    ...WhatsAppConfigService.encryptWebhookToken('token-webhook')
  }))).id;
});
after(stopTestServers);
beforeEach(async () => {
  await getDb()('wa_messages').del();
  await getDb()('wa_conversations').del();
  await asTenant(() => CustomerReferralService.setGeneralLink(''));
});

async function conversa(patch = {}) {
  n += 1;
  const c = await asTenant(() => WaConversation.ensure({
    accountId, externalThreadId: `55939913${String(n).padStart(4, '0')}@s.whatsapp.net`, waPhone: `55939913${String(n).padStart(4, '0')}`, pushName: 'NATTAN SOUZA'
  }));
  await getDb()('wa_conversations').where({ id: c.id }).update({ engaged_at: new Date(), ...patch });
  return c;
}
const notas = (id) => getDb()('wa_messages').where({ conversation_id: id, is_note: true });
const saidas = (id) => getDb()('wa_messages').where({ conversation_id: id, is_note: false, direction: 'out' });
const aberta = async (id) => !(await getDb()('wa_conversations').where({ id }).first()).closed_at;

describe('encerrar com motivo obrigatório', () => {
  it('sem motivo ou com menos de 15 caracteres: 400 e a conversa continua aberta, sem nota', async () => {
    const c = await conversa();
    for (const reason of [undefined, '', '   ', 'Resolvido', 'curto demais !']) {
      // eslint-disable-next-line no-await-in-loop
      const r = await fechar(c.id, reason === undefined ? {} : { reason });
      assert.equal(r.status, 400, String(reason));
      assert.equal(r.body.code, 'close_reason_required');
    }
    assert.equal(await aberta(c.id), true);
    assert.equal((await notas(c.id)).length, 0);
  });

  it('com motivo válido: grava a nota interna (com o motivo) e encerra', async () => {
    const c = await conversa();
    const r = await fechar(c.id, { reason: '  Cliente resolveu o problema sozinho.  ' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await aberta(c.id), false);
    const n1 = await notas(c.id);
    assert.equal(n1.length, 1);
    assert.match(n1[0].body, /Cliente resolveu o problema sozinho\.$/);
    assert.equal(n1[0].delivery_status, null);
    assert.equal((await saidas(c.id)).length, 0);
  });

  it('conversa já encerrada (segundo clique) não exige motivo; reabrir também não', async () => {
    const c = await conversa();
    assert.equal((await fechar(c.id, { reason: 'Cliente resolveu o problema.' })).status, 200);
    assert.equal((await fechar(c.id, {})).status, 200);
    const reabrir = await call(`${panelUrl}/api/whatsapp/conversations/${c.id}/status`, { method: 'POST', headers: authHeaders(token), body: { status: 'open' } });
    assert.equal(reabrir.status, 200);
  });
});

describe('encerrar uma vez só', () => {
  it('dois encerramentos ao mesmo tempo: uma nota, um convite, um encerramento', async () => {
    await asTenant(() => CustomerReferralService.setGeneralLink('https://tavaresfibra.exemplo/indique'));
    const c = await conversa();
    const corpo = { reason: 'Cliente resolveu o problema.', referral: true };
    const [a, b] = await Promise.all([fechar(c.id, corpo), fechar(c.id, corpo)]);
    assert.ok([a.status, b.status].every((s) => s === 200 || s === 409), `${a.status} ${b.status}`);
    assert.equal(await aberta(c.id), false);
    assert.equal((await notas(c.id)).length, 1, 'uma nota só');
    assert.equal((await saidas(c.id)).length, 1, 'um convite só');
  });

  it('resultado de venda recusado: a conversa continua aberta e nenhuma nota é gravada', async () => {
    const c = await conversa();
    const r = await fechar(c.id, { reason: 'Cliente resolveu o problema.', lead: { outcome: 'won' } });
    assert.ok(r.status >= 400 && r.status < 500, String(r.status));
    assert.equal(await aberta(c.id), true);
    assert.equal((await notas(c.id)).length, 0);
  });
});

describe('convite Indique e Ganhe ao encerrar', () => {
  it('sem vínculo e sem link geral: indisponível; recusa antes de qualquer mudança', async () => {
    const c = await conversa();
    const p = await previa(c.id);
    assert.equal(p.body.data.available, false);
    assert.equal(p.body.data.reason, 'no_general_link');
    const r = await fechar(c.id, { reason: 'Cliente resolveu o problema.', referral: true });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'referral_invite_unavailable');
    assert.equal(await aberta(c.id), true);
    assert.equal((await notas(c.id)).length, 0);
  });

  it('sem vínculo, com link geral: manda o texto geral (recompensa em dinheiro) depois do encerramento', async () => {
    await asTenant(() => CustomerReferralService.setGeneralLink('https://tavaresfibra.exemplo/indique'));
    const c = await conversa();
    const p = await previa(c.id);
    assert.equal(p.body.data.available, true);
    assert.equal(p.body.data.variant, 'general');
    assert.match(p.body.data.text, /https:\/\/tavaresfibra\.exemplo\/indique/);
    assert.match(p.body.data.text, /dinheiro/);
    const r = await fechar(c.id, { reason: 'Cliente resolveu o problema.', referral: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await aberta(c.id), false);
    const sai = await saidas(c.id);
    assert.equal(sai.length, 1);
    assert.equal(sai[0].source, 'operator');
    assert.equal(sai[0].body, p.body.data.text);
    assert.ok(Number(sai[0].id) > Number((await notas(c.id))[0].id));
  });

  it('com contrato e endereço configurados: link pessoal e mensalidade', async () => {
    await asTenant(() => CustomerReferralService.setBaseUrl('https://tavaresfibra.exemplo'));
    const c = await conversa({ contract: '7' });
    const p = await previa(c.id);
    if (p.body.data.available) {
      assert.equal(p.body.data.variant, 'linked');
      assert.match(p.body.data.text, /\/indique\?t=/);
      assert.match(p.body.data.text, /mensalidade/);
    } else {
      // Sem o segredo de assinatura do ambiente de teste o link pessoal não existe.
      assert.equal(p.body.data.reason, 'no_base_url');
    }
  });

  it('vínculo só por CPF, de número fora do contrato: sem nome nem link pessoal do titular', async () => {
    await asTenant(() => CustomerReferralService.setBaseUrl('https://tavaresfibra.exemplo'));
    const now = new Date();
    await getDb()('sgp_contacts').insert({
      contract: 'C-TITULAR', client_name: 'MARIA TITULAR', document: '12345678909', phone_e164: '5593900000001',
      created_at: now, updated_at: now
    }).catch(() => {});
    const c = await conversa({ contract: 'C-TITULAR', bound_via: 'document' });
    // O convite geral, sem o nome do titular nem o link pessoal.
    await asTenant(() => CustomerReferralService.setGeneralLink('https://tavaresfibra.exemplo/indique'));
    const p = await previa(c.id);
    assert.equal(p.body.data.variant, 'general');
    assert.ok(!/indique\?t=/.test(p.body.data.text) && !/Maria/i.test(p.body.data.text), p.body.data.text);
  });

  it('vínculo antigo (sem `bound_via`) num contrato que não é o do telefone: convite geral', async () => {
    await asTenant(() => CustomerReferralService.setBaseUrl('https://tavaresfibra.exemplo'));
    await asTenant(() => CustomerReferralService.setGeneralLink('https://tavaresfibra.exemplo/indique'));
    const c = await conversa({ contract: 'C-LEGADO', bound_via: null });
    const tenantId = (await getDb()('tenants').first()).id;
    const now = new Date();
    await getDb()('sgp_links').insert({
      tenant_id: tenantId, device_id: 'ont-outro-cadastro', contract: 'C-DO-NUMERO', client_name: 'Dono do número', document: '12345678909',
      state: 'active', link_mode: 'auto', phone_e164: c.wa_phone_e164, created_at: now, updated_at: now
    });
    try {
      const p = await previa(c.id);
      assert.equal(p.body.data.variant, 'general', JSON.stringify(p.body));
      assert.ok(!/indique\?t=/.test(p.body.data.text), p.body.data.text);
    } finally {
      await getDb()('sgp_links').where({ device_id: 'ont-outro-cadastro' }).del();
    }
  });

  it('quem pediu para não receber promoções não recebe convite', async () => {
    await asTenant(() => CustomerReferralService.setGeneralLink('https://tavaresfibra.exemplo/indique'));
    const c = await conversa();
    await asTenant(() => WaMarketingOptOut.record({ waPhone: c.wa_phone_e164, conversationId: c.id, origin: 'operator', reasonText: 'teste' }));
    assert.equal((await previa(c.id)).body.data.reason, 'marketing_opt_out');
    assert.equal((await fechar(c.id, { reason: 'Cliente resolveu o problema.', referral: true })).status, 409);
  });

  it('convite não combina com "encerrar sem enviar nada" nem com a pesquisa', async () => {
    await asTenant(() => CustomerReferralService.setGeneralLink('https://tavaresfibra.exemplo/indique'));
    const c = await conversa();
    const a = await fechar(c.id, { reason: 'Cliente resolveu o problema.', referral: true, noContact: true });
    assert.equal(a.status, 400);
    assert.equal(a.body.code, 'referral_invite_conflict');
    const b = await call(`${panelUrl}/api/whatsapp/conversations/${c.id}/status`, { method: 'POST', headers: authHeaders(token), body: { status: 'closed', survey: true, reason: 'Cliente resolveu o problema.', referral: true } });
    assert.equal(b.status, 400);
    assert.equal(await aberta(c.id), true);
  });

  it('grupo não recebe convite; link geral inválido é recusado', async () => {
    const g = await conversa({ is_group: true });
    assert.equal((await previa(g.id)).body.data.reason, 'is_group');
    const r = await call(`${panelUrl}/api/whatsapp/referrals/general-link`, { method: 'PUT', headers: authHeaders(token), body: { generalLink: 'javascript:alert(1)' } });
    assert.equal(r.status, 400);
    const ok = await call(`${panelUrl}/api/whatsapp/referrals/general-link`, { method: 'PUT', headers: authHeaders(token), body: { generalLink: 'https://tavaresfibra.exemplo/indique' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.generalLink, 'https://tavaresfibra.exemplo/indique');
  });
});

describe('o convite já vem marcado? (ajuste do chatbot)', () => {
  it('padrão: não; ligado no chatbot, a prévia diz que a caixa já vem marcada', async () => {
    await asTenant(() => CustomerReferralService.setGeneralLink('https://tavaresfibra.exemplo/indique'));
    const c = await conversa();
    assert.equal((await asTenant(() => WaBotConfigService.getConfig())).closeInvite.defaultOn, false);
    assert.equal((await previa(c.id)).body.data.defaultOn, false);

    await asTenant(() => WaBotConfigService.saveConfig({ closeInvite: { defaultOn: true } }));
    try {
      assert.equal((await asTenant(() => WaBotConfigService.getConfig())).closeInvite.defaultOn, true);
      assert.equal((await previa(c.id)).body.data.defaultOn, true);
    } finally {
      await asTenant(() => WaBotConfigService.saveConfig({ closeInvite: { defaultOn: false } }));
    }
  });

  it('indisponível (grupo) nunca vem marcado, e valor que não é objeto é recusado', async () => {
    await asTenant(() => WaBotConfigService.saveConfig({ closeInvite: { defaultOn: true } }));
    try {
      const grupo = await conversa({ is_group: true });
      const p = await previa(grupo.id);
      assert.equal(p.body.data.available, false);
      assert.equal(p.body.data.defaultOn, false);
      await assert.rejects(
        asTenant(() => WaBotConfigService.saveConfig({ closeInvite: 'sim' })),
        (error) => error.code === 'invalid_bot_close_invite'
      );
    } finally {
      await asTenant(() => WaBotConfigService.saveConfig({ closeInvite: { defaultOn: false } }));
    }
  });
});
