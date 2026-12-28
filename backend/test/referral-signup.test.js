import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';
import { uploadSet } from './helpers/referralAttachments.js';

/**
 * O cadastro completo do indicado: CPF/CNPJ, endereço e aceite entram numa
 * fila de conferência; o documento fica cifrado e só sai para quem confere.
 */
let panelUrl;
let portalUrl;
let token;
const api = (rota) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token) });
// Ids que nunca chegam a ser conferidos: o pedido falha antes, na validação do cadastro.
const ANEXOS_DE_FACHADA = { docFront: `1.${'a'.repeat(32)}`, docBack: `2.${'a'.repeat(32)}`, addressProof: `3.${'a'.repeat(32)}` };
// O cadastro completo (com documento) exige os três anexos, enviados antes.
const enviar = async (payload) => {
  const completo = typeof payload.document === 'string' && payload.document.trim() !== '';
  const attachments = payload.attachments ?? (completo ? await uploadSet(portalUrl) : undefined);
  return call(`${portalUrl}/api/customer/referral`, { method: 'POST', body: attachments ? { ...payload, attachments } : payload });
};

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await getDb()('sgp_contacts').insert({
    tenant_id: 1, contract: '481', client_name: 'JA CLIENTE', state: 'active', document: '111.444.777-35'
  });
});

after(async () => {
  await stopTestServers();
});

let seq = 0;
const cadastro = (extra = {}) => {
  seq += 1;
  return {
    referrerName: 'Carlos Lima', referrerPhone: '(93) 98888-1111',
    name: `Ana Prado ${seq}`, phone: `(93) 99777-${String(2000 + seq)}`, neighborhood: 'Centro',
    document: '529.982.247-25', zip: '68040-000', street: 'Rua das Palmeiras', number: '120', city: 'Santarém', state: 'pa',
    consent: true, marketingConsent: false,
    ...extra
  };
};

describe('o cadastro completo', () => {
  it('entra na fila com o documento cifrado e mascarado na lista', async () => {
    const res = await enviar(cadastro());
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const lista = await api('/referrals');
    const item = lista.body.data.referrals.find((r) => r.signup);
    assert.ok(item, 'o pedido aparece');
    assert.equal(item.documentMasked, '***.***.*47-25');
    assert.equal(item.address.city, 'Santarém');
    assert.equal(item.address.state, 'PA');
    assert.equal(item.address.zip, '68040-000');
    assert.equal(item.marketingConsent, false);
    assert.equal(JSON.stringify(lista.body).includes('52998224725'), false, 'o documento não sai na lista');
    assert.equal(lista.body.data.counts.awaiting, 1);
    const row = await getDb()('customer_referrals').where({ id: item.id }).first();
    assert.equal(JSON.stringify(row).includes('52998224725'), false, 'e não fica em claro no banco');
    assert.ok(row.consent_at);
    assert.equal(row.existing_contract, null);
  });

  it('o documento completo só sai pela rota de conferência, e a trilha registra', async () => {
    const lista = await api('/referrals');
    const item = lista.body.data.referrals.find((r) => r.signup);
    const aberto = await api(`/referrals/${item.id}/document`);
    assert.equal(aberto.status, 200, JSON.stringify(aberto.body));
    assert.equal(aberto.body.data.document, '52998224725');
    const semToken = await call(`${panelUrl}/api/whatsapp/referrals/${item.id}/document`);
    assert.equal(semToken.status, 401);
    const trilha = await getDb()('audit_log').where({ action: 'whatsapp.referral_document_viewed' });
    assert.equal(trilha.length, 1);
    assert.equal(JSON.stringify(trilha[0]).includes('52998224725'), false);
  });

  it('exige o aceite e um documento válido', async () => {
    const semAceite = await enviar(cadastro({ consent: false, attachments: ANEXOS_DE_FACHADA }));
    assert.equal(semAceite.status, 400);
    assert.equal(semAceite.body.code, 'consent_required');
    const textoAceite = await enviar(cadastro({ consent: 'true', attachments: ANEXOS_DE_FACHADA }));
    assert.equal(textoAceite.status, 400, 'só o booleano vale');
    const cpfRuim = await enviar(cadastro({ document: '111.111.111-11', attachments: ANEXOS_DE_FACHADA }));
    assert.equal(cpfRuim.status, 400);
    assert.equal(cpfRuim.body.code, 'invalid_document');
    const semCep = await enviar(cadastro({ zip: '123', attachments: ANEXOS_DE_FACHADA }));
    assert.equal(semCep.body.code, 'invalid_zip');
    const objeto = await enviar(cadastro({ document: { $ne: '' } }));
    assert.equal(objeto.status, 201, 'documento fora de texto vira cadastro simples, nunca consulta');
  });

  it('marca o pedido de quem já é cliente, sem avisar o indicado', async () => {
    const res = await enviar(cadastro({ document: '111.444.777-35' }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.data, { created: true }, 'a resposta é a mesma de qualquer pedido');
    const lista = await api('/referrals');
    const item = lista.body.data.referrals.find((r) => r.existingContract === '481');
    assert.ok(item, 'a conferência vê o contrato existente');
  });

  it('o aceite de ofertas é separado e opcional', async () => {
    const res = await enviar(cadastro({ marketingConsent: true }));
    assert.equal(res.status, 201);
    const lista = await api('/referrals');
    assert.ok(lista.body.data.referrals.some((r) => r.marketingConsent === true));
    assert.ok(lista.body.data.referrals.some((r) => r.signup && r.marketingConsent === false));
  });

  it('o formulário simples (sem documento) continua valendo', async () => {
    const res = await enviar({ referrerName: 'Carlos Lima', referrerPhone: '(93) 98888-1111', name: 'Bia Souza', phone: '(93) 99666-0001', neighborhood: 'Centro' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const lista = await api('/referrals');
    const simples = lista.body.data.referrals.find((r) => r.name === 'Bia Souza');
    assert.equal(simples.signup, false);
    assert.equal(simples.documentMasked, null);
  });

  it('o formulário informa as listas de plano e vencimento', async () => {
    const res = await call(`${portalUrl}/api/customer/referral`);
    assert.deepEqual(res.body.data.signup, { plans: [], dueDays: [], catalog: { cities: [] } });
  });

  it('o pedido da fila é confirmado pelo contrato criado: sai de "aguardando"', async () => {
    const antes = await api('/referrals');
    const item = antes.body.data.referrals.find((r) => r.signup && r.status === 'new' && r.planId === null);
    assert.ok(item, 'há um pedido na fila');
    assert.ok('planId' in item && 'dueDayId' in item, 'a conferência recebe plano e vencimento escolhidos');
    const res = await call(`${panelUrl}/api/whatsapp/referrals/${item.id}/confirm`, {
      method: 'POST', headers: authHeaders(token), body: { contract: '481' }
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const depois = await api('/referrals');
    assert.equal(depois.body.data.counts.awaiting, antes.body.data.counts.awaiting - 1);
  });
});
