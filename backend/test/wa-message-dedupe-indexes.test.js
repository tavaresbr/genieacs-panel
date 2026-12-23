import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { migrations } = await import('../src/config/migrations.js');
const { runUnscoped } = await import('../src/config/tenantContext.js');

/**
 * A 0176 acha o índice único antigo de `wa_messages` pelas COLUNAS, e não pelo
 * nome. Isto prova os dois lados dessa busca: ela derruba as formas antigas —
 * `(tenant_id, external_id)` e `(external_id)`, com qualquer nome — e NÃO toca
 * em nenhum outro índice único da tabela: o `(tenant_id, client_token)` da 0174
 * (a idempotência do envio) e um `(tenant_id, answers_message_id)`.
 */

const ANTIGO_COMPOSTO = 'wa_msgs_dedupe_nome_fora_do_padrao';
const ANTIGO_SIMPLES = 'wa_msgs_external_solto_uq';
const RESPOSTA_UQ = 'wa_messages_answers_teste_uq';
const TOKEN_UQ = 'wa_messages_client_token_uq';

const rodar = (fn) => runUnscoped('teste da migração 0176', fn);
let conversa;

async function temIndice(nome) {
  const db = getDb();
  const client = String(db.client.config.client);
  if (client === 'pg') {
    const { rows } = await db.raw('select 1 from pg_indexes where schemaname = current_schema() and tablename = ? and indexname = ?', ['wa_messages', nome]);
    return rows.length > 0;
  }
  if (client.startsWith('mysql')) {
    const [rows] = await db.raw(
      'select 1 from information_schema.statistics where table_schema = database() and table_name = ? and index_name = ? limit 1',
      ['wa_messages', nome]
    );
    return rows.length > 0;
  }
  const rows = await db.raw("select 1 from sqlite_master where type = 'index' and tbl_name = ? and name = ?", ['wa_messages', nome]);
  return rows.length > 0;
}

const linha = (extra) => ({
  conversation_id: conversa.id, tenant_id: conversa.tenant_id, direction: 'in', body: 'm', is_note: false, source: 'customer', ...extra
});

before(async () => {
  const { panelUrl } = await startTestServers();
  await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  const conta = await asTenant(() => WhatsAppAccount.create({
    name: 'painel-indices', purpose: 'support', flavor: 'v2', base_url: 'https://evo.provedor.test', status: 'connected'
  }));
  conversa = await asTenant(() => WaConversation.ensure({
    accountId: conta.id, externalThreadId: '5593982220999@s.whatsapp.net', waPhone: '5593982220999', waLid: null, pushName: 'Cliente'
  }));
});

after(async () => {
  await stopTestServers();
});

describe('0176: o índice antigo sai pelas colunas, e só ele', () => {
  it('as migrações deste grupo vêm depois da 0174 do envio idempotente, nesta ordem', () => {
    const ids = migrations.map((m) => m.id);
    const token = ids.indexOf('0174_wa_message_client_token');
    assert.ok(token >= 0);
    const dedupe = ids.indexOf('0176_wa_message_direction_dedupe');
    assert.ok(dedupe > token, 'a deduplicação por direção vem depois da 0174');
    assert.equal(ids[dedupe + 1], '0177_wa_message_edit_trail');
    assert.equal(new Set(ids).size, ids.length, 'nenhum id de migração repetido');
    assert.equal(ids.filter((id) => /^0176_|^0177_/.test(id)).length, 2);
  });

  it('derruba as formas antigas com qualquer nome e preserva `client_token` e `answers_message_id`', async () => {
    const db = getDb();
    const m = migrations.find((x) => x.id === '0176_wa_message_direction_dedupe');
    assert.ok(m);
    assert.equal(await rodar(() => m.isApplied(db)), true, 'o esquema novo já nasce com ela');
    assert.equal(await temIndice(TOKEN_UQ), true);

    // O banco de antes: o índice estreito nas duas formas, com nomes que a
    // busca por nome nunca acharia, e um vizinho único que não é da conta dela.
    await rodar(() => db.schema.alterTable('wa_messages', (t) => {
      t.unique(['tenant_id', 'external_id'], ANTIGO_COMPOSTO);
      t.unique(['tenant_id', 'answers_message_id'], RESPOSTA_UQ);
    }));
    await rodar(() => db.raw('create unique index ?? on ?? (??)', [ANTIGO_SIMPLES, 'wa_messages', 'external_id']));
    assert.equal(await rodar(() => m.isApplied(db)), false, 'com o estreito no lugar a migração não está aplicada');

    await rodar(() => m.up(db));
    assert.equal(await rodar(() => m.isApplied(db)), true);
    assert.equal(await temIndice(ANTIGO_COMPOSTO), false);
    assert.equal(await temIndice(ANTIGO_SIMPLES), false);
    assert.equal(await temIndice('wa_messages_external_dir_uq'), true);
    assert.equal(await temIndice(TOKEN_UQ), true, 'o índice do envio idempotente (0174) fica');
    assert.equal(await temIndice(RESPOSTA_UQ), true, 'um índice único de outras colunas fica');

    // De novo, sem nada a fazer.
    await rodar(() => m.up(db));
    assert.equal(await temIndice(TOKEN_UQ), true);
    assert.equal(await temIndice(RESPOSTA_UQ), true);

    // E os três valem de verdade, no banco.
    await db('wa_messages').insert(linha({ external_id: 'IDX-1', direction: 'in' }));
    await db('wa_messages').insert(linha({ external_id: 'IDX-1', direction: 'out', source: 'operator' }));
    await assert.rejects(() => db('wa_messages').insert(linha({ external_id: 'IDX-1', direction: 'in' })));
    await db('wa_messages').insert(linha({ client_token: 'token-indices-0001' }));
    await assert.rejects(() => db('wa_messages').insert(linha({ client_token: 'token-indices-0001' })));
    await db('wa_messages').insert(linha({ answers_message_id: 987654 }));
    await assert.rejects(() => db('wa_messages').insert(linha({ answers_message_id: 987654 })));

    // O vizinho era só deste teste.
    await rodar(() => db.schema.alterTable('wa_messages', (t) => {
      t.dropUnique(['tenant_id', 'answers_message_id'], RESPOSTA_UQ);
    }));
    assert.equal(await rodar(() => m.isApplied(db)), true);
  });
});
