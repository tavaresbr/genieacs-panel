import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: Reseller } = await import('../src/models/Reseller.js');
const { default: CustomerReferral } = await import('../src/models/CustomerReferral.js');
const { isUniqueViolation } = await import('../src/config/database.js');

/** Esquema do programa de indicação: confirmação das indicações e revendas. */

before(async () => {
  await startTestServers();
});

after(async () => {
  await stopTestServers();
});

describe('o esquema', () => {
  it('traz as colunas novas das indicações e as três tabelas', async () => {
    const db = getDb();
    for (const col of ['contract', 'confirmed_at', 'confirmed_by', 'reward_status', 'granted_at', 'reseller_id']) {
      assert.equal(await db.schema.hasColumn('customer_referrals', col), true, col);
    }
    for (const table of ['reseller_accounts', 'reseller_links', 'reseller_ledger']) {
      assert.equal(await db.schema.hasTable(table), true, table);
    }
  });

  it('a indicação nasce com reward_status none', async () => {
    const row = await asTenant(() => CustomerReferral.create({
      referrer_contract: '1', name: 'Fulano', phone_e164: '5593990000001'
    }));
    assert.equal(row.reward_status, 'none');
    assert.equal(row.contract, null);
  });
});

describe('Reseller', () => {
  it('cria a revenda, acha por contrato e lista', async () => {
    await asTenant(async () => {
      const r = await Reseller.create({ contract: '900', bonus_cents: 5000, commission_bp: 1000, window_months: 12 });
      assert.equal(r.status, 'active');
      assert.equal((await Reseller.getByContract('900')).id, r.id);
      assert.equal((await Reseller.getById(r.id)).contract, '900');
      const upd = await Reseller.update(r.id, { status: 'suspended' });
      assert.equal(upd.status, 'suspended');
      assert.equal((await Reseller.list()).length, 1);
    });
  });

  it('o mesmo client_contract não vira dois vínculos', async () => {
    await asTenant(async () => {
      const r = await Reseller.getByContract('900');
      const base = {
        reseller_id: r.id, client_contract: 'C1', started_at: new Date(), ends_at: new Date(),
        commission_bp: 1000, bonus_cents: 5000, window_months: 12
      };
      const link = await Reseller.createLink(base);
      assert.equal((await Reseller.linkByClient('C1')).id, link.id);
      assert.equal((await Reseller.linksOf(r.id)).length, 1);
      await assert.rejects(() => Reseller.createLink(base), (e) => isUniqueViolation(e));
    });
  });

  it('insertLedger devolve null na colisão da chave', async () => {
    await asTenant(async () => {
      const r = await Reseller.getByContract('900');
      const link = await Reseller.linkByClient('C1');
      const row = { reseller_id: r.id, link_id: link.id, kind: 'commission', invoice_key: 'F1', amount_cents: 100, status: 'accrued' };
      const first = await Reseller.insertLedger(row);
      assert.equal(first.invoice_key, 'F1');
      assert.equal(await Reseller.insertLedger(row), null);

      const bonus = { reseller_id: r.id, link_id: link.id, kind: 'bonus', invoice_key: 'bonus', amount_cents: 5000, status: 'accrued' };
      assert.ok(await Reseller.insertLedger(bonus));
      assert.equal(await Reseller.insertLedger(bonus), null);

      assert.equal((await Reseller.ledgerOf(r.id)).length, 2);
      const upd = await Reseller.updateLedger(first.id, { status: 'paid', paid_by: 'op' });
      assert.equal(upd.status, 'paid');
      assert.equal((await Reseller.ledgerOf(r.id, { status: 'paid' })).length, 1);
    });
  });

  it('o livro é registro financeiro: apagar a revenda ou o vínculo com lançamentos é recusado', async () => {
    const r = await asTenant(() => Reseller.getByContract('900'));
    const link = await asTenant(() => Reseller.linkByClient('C1'));
    await assert.rejects(() => getDb()('reseller_accounts').where({ id: r.id }).del());
    await assert.rejects(() => getDb()('reseller_links').where({ id: link.id }).del());
    assert.equal((await getDb()('reseller_ledger').where({ reseller_id: r.id })).length, 2);
  });
});
