import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WaSendService } = await import('../src/services/waSendService.js');
const { default: WaAssignmentService } = await import('../src/services/waAssignmentService.js');
const { default: WaAiKnowledgeService } = await import('../src/services/waAiKnowledgeService.js');
const { default: WaSalesPlanService } = await import('../src/services/waSalesPlanService.js');

/** Consistência: texto longo demais, id inválido, distribuição de conversa sem sobrescrever, auditoria dos destinatários. */
let panelUrl;
let token;
let conversaId;

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true, webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook', rateLimitPerMin: 60
  }));
  const account = await asTenant(() => WhatsAppAccount.create({
    name: 'painel-consistencia', purpose: 'billing', flavor: 'v2', base_url: 'https://evo.provedor.test', status: 'connected', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia'), ...WhatsAppConfigService.encryptWebhookToken('token-webhook')
  }));
  const c = await asTenant(() => WaConversation.ensure({
    accountId: account.id, externalThreadId: '5593991110501@s.whatsapp.net', waPhone: '5593991110501', pushName: 'C'
  }));
  conversaId = c.id;
});
after(stopTestServers);

describe('texto longo demais', () => {
  it('uma mensagem acima de 4096 caracteres é recusada na hora; uma nota longa não', async () => {
    await assert.rejects(
      asTenant(() => WaSendService.enqueue({ conversationId: conversaId, body: 'a'.repeat(4097) })),
      (e) => e.code === 'message_too_long' && e.status === 400
    );
    const ok = await asTenant(() => WaSendService.enqueue({ conversationId: conversaId, body: 'a'.repeat(4096) }));
    assert.ok(ok.id);
    const nota = await asTenant(() => WaSendService.enqueue({ conversationId: conversaId, body: 'b'.repeat(5000), isNote: true }));
    assert.ok(nota.id);
  });
});

describe('id inválido vira 404, não erro de banco', () => {
  it('base de conhecimento e planos de venda', async () => {
    for (const fn of [
      () => WaAiKnowledgeService.update(Number('abc'), {}),
      () => WaAiKnowledgeService.remove(Number('abc')),
      () => WaSalesPlanService.update(Number('abc'), {}),
      () => WaSalesPlanService.remove(Number('abc'))
    ]) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(asTenant(fn), (e) => e.status === 404);
    }
  });
});

describe('distribuição de conversa', () => {
  it('a entrega automática só vale para conversa sem dono: a segunda não sobrescreve', async () => {
    await getDb()('wa_conversations').where({ id: conversaId }).update({ assigned_user_id: null });
    assert.equal(await asTenant(() => WaAssignmentService.assign(conversaId, 11, { onlyIfUnassigned: true })), true);
    assert.equal(await asTenant(() => WaAssignmentService.assign(conversaId, 22, { onlyIfUnassigned: true })), false);
    const linha = await getDb()('wa_conversations').where({ id: conversaId }).first();
    assert.equal(Number(linha.assigned_user_id), 11);
  });
});

describe('auditoria dos destinatários dos alertas', () => {
  it('mudar a lista de números entra na trilha', async () => {
    const r = await call(`${panelUrl}/api/whatsapp/alerts/settings`, {
      method: 'PUT', headers: authHeaders(token), body: { recipients: ['5593991110777'] }
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const linha = await getDb()('audit_log').where({ action: 'alerts.recipients_changed' }).first();
    assert.ok(linha, 'a mudança de destinatários não foi para a trilha');
  });
});
