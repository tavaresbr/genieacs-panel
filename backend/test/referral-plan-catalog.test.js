import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers } from './helpers/harness.js';
import { uploadSet } from './helpers/referralAttachments.js';

const { default: SgpService } = await import('../src/services/sgpService.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { signReferralToken } = await import('../src/services/customerReferralService.js');
const { default: Catalog, normalizeCity, validateCatalog } = await import('../src/services/referralPlanCatalogService.js');

/**
 * Planos por cidade no formulário de cadastro: o painel salva o catálogo, a
 * página pública só oferece o que a cidade tem, e o envio confere de novo.
 */
let panelUrl;
let portalUrl;
let token;
let leitor;
const painel = (rota, options = {}) => call(`${panelUrl}/api/whatsapp/referrals${rota}`, { headers: authHeaders(options.token ?? token), ...options });
const salvar = (cities, who) => painel('/plan-catalog', { method: 'PUT', body: { cities }, token: who });
const info = (t) => call(`${portalUrl}/api/customer/referral${t === undefined ? '' : `?t=${encodeURIComponent(t)}`}`);

const plano = (planId, extra = {}) => ({
  planId, label: `Plano ${planId}`, description: 'Fibra', priceCents: 9990, discountCents: 1000, featured: false, ...extra
});
const CATALOGO = () => [
  { name: 'Itaituba', plans: [plano('7', { featured: true }), plano('8', { discountCents: 0, description: '' })] },
  { name: 'Canaã dos Carajás', plans: [plano('8')] },
  { name: 'Vazia', plans: [plano('9')] }
];

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  const criado = await call(`${panelUrl}/api/users`, {
    method: 'POST', headers: authHeaders(token),
    body: { username: 'leitor', password: 'senha-da-leitora-1', role: 'viewer', email: 'leitor@exemplo.test' }
  });
  assert.equal(criado.status, 201, JSON.stringify(criado.body));
  const login = await call(`${panelUrl}/api/auth/login`, { method: 'POST', body: { username: 'leitor', password: 'senha-da-leitora-1' } });
  leitor = login.body.data.token;
  await getDb()('sgp_contacts').insert({ tenant_id: 1, contract: '555', client_name: 'JOÃO SILVA', phone_e164: '5593991110555', state: 'active' });
  const config = await call(`${panelUrl}/api/sgp/config`, {
    method: 'PUT', headers: authHeaders(token),
    body: { preRegPlans: [{ id: 7, name: 'Fibra 300' }, { id: 8, name: 'Fibra 500' }, { id: 9, name: 'Fibra 700' }], preRegDueDays: [{ id: 10, label: 'Dia 10' }] }
  });
  assert.equal(config.status, 200, JSON.stringify(config.body));
});

after(async () => {
  await stopTestServers();
});

describe('normalização da cidade', () => {
  it('ignora caixa, acento e espaços repetidos', () => {
    assert.equal(normalizeCity('  Canaã   dos  CARAJÁS '), 'canaa dos carajas');
    assert.equal(normalizeCity('Santarém'), normalizeCity('santarem'));
    assert.equal(normalizeCity(null), '');
    assert.equal(normalizeCity({}), '');
  });
});

describe('a validação do catálogo', () => {
  const sgp = [{ id: '7', name: 'a' }, { id: '8', name: 'b' }];
  const code = (cities, plans = sgp) => {
    try { validateCatalog(cities, plans); return null; } catch (error) { return error.code; }
  };

  it('aceita o catálogo válido e mantém só o primeiro destaque', () => {
    const out = validateCatalog([{ name: ' Itaituba ', plans: [plano('7', { featured: true }), plano('8', { featured: true })] }], sgp);
    assert.deepEqual(out.cities[0].plans.map((p) => p.featured), [true, false]);
    assert.equal(out.cities[0].name, 'Itaituba');
  });

  it('recusa forma errada, tipos que não são escalares e limites', () => {
    assert.equal(code('x'), 'invalid_catalog');
    assert.equal(code([{ name: 5, plans: [] }]), 'invalid_catalog');
    assert.equal(code([{ name: 'A', plans: {} }]), 'invalid_catalog');
    assert.equal(code([{ name: '   ', plans: [] }]), 'invalid_catalog');
    assert.equal(code([{ name: 'x'.repeat(81), plans: [] }]), 'invalid_catalog');
    assert.equal(code([{ name: 'A', plans: [plano('7', { label: '' })] }]), 'invalid_catalog');
    assert.equal(code([{ name: 'A', plans: [plano('7', { label: 'x'.repeat(61) })] }]), 'invalid_catalog');
    assert.equal(code([{ name: 'A', plans: [plano('7', { description: 'x'.repeat(121) })] }]), 'invalid_catalog');
    assert.equal(code([{ name: 'A', plans: [plano('7', { planId: ['7'] })] }]), 'invalid_catalog');
    assert.equal(code([{ name: 'A', plans: [plano('7', { featured: 'sim' })] }]), 'invalid_catalog');
    assert.equal(code([{ name: 'A', plans: [plano('7'), plano('7')] }]), 'invalid_catalog');
    assert.equal(code(Array.from({ length: 41 }, (_, i) => ({ name: `C${i}`, plans: [] }))), 'invalid_catalog');
    assert.equal(code([{ name: 'A', plans: Array.from({ length: 31 }, (_, i) => plano(String(i))) }], []), 'invalid_catalog');
  });

  it('cidade repetida (mesmo normalizada) é duplicate_city', () => {
    assert.equal(code([{ name: 'Santarém', plans: [] }, { name: ' SANTAREM ', plans: [] }]), 'duplicate_city');
  });

  it('plano fora do SGP é invalid_plan, e sem lista do SGP não se confere', () => {
    assert.equal(code([{ name: 'A', plans: [plano('42')] }]), 'invalid_plan');
    assert.equal(code([{ name: 'A', plans: [plano('42')] }], []), null);
  });

  it('valores fora da faixa são invalid_price', () => {
    for (const extra of [
      { priceCents: -1 }, { priceCents: 1_000_001 }, { priceCents: 99.5 }, { priceCents: '9990' },
      { discountCents: -5 }, { discountCents: 10_000 }, { discountCents: null }
    ]) {
      assert.equal(code([{ name: 'A', plans: [plano('7', extra)] }]), 'invalid_price', JSON.stringify(extra));
    }
    assert.equal(code([{ name: 'A', plans: [plano('7', { priceCents: 0, discountCents: 0 })] }]), null);
  });
});

describe('a API do painel', () => {
  it('começa vazio e traz os planos do SGP', async () => {
    const res = await painel('/plan-catalog');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data.cities, []);
    assert.deepEqual(res.body.data.sgpPlans, [{ id: '7', name: 'Fibra 300' }, { id: '8', name: 'Fibra 500' }, { id: '9', name: 'Fibra 700' }]);
  });

  it('exige campaigns.manage para ler e para salvar', async () => {
    assert.equal((await painel('/plan-catalog', { token: leitor })).status, 403);
    assert.equal((await salvar([], leitor)).status, 403);
    assert.equal((await call(`${panelUrl}/api/whatsapp/referrals/plan-catalog`)).status, 401);
  });

  it('devolve os erros com o code', async () => {
    const cases = [
      [[{ name: 'A', plans: [plano('7')] }, { name: 'a', plans: [] }], 'duplicate_city'],
      [[{ name: 'A', plans: [plano('42')] }], 'invalid_plan'],
      [[{ name: 'A', plans: [plano('7', { discountCents: 99999 })] }], 'invalid_price'],
      [{ nao: 'lista' }, 'invalid_catalog']
    ];
    for (const [cities, code] of cases) {
      const res = await salvar(cities);
      assert.equal(res.status, 400, code);
      assert.equal(res.body.code, code);
      assert.ok(res.body.message);
    }
    assert.deepEqual((await painel('/plan-catalog')).body.data.cities, [], 'nada foi salvo');
  });

  it('salva, substitui tudo, relê e grava auditoria só com contagens', async () => {
    const res = await salvar(CATALOGO().slice(0, 2));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.cities.length, 2);
    assert.equal(res.body.data.cities[0].plans[0].featured, true);
    assert.ok(Array.isArray(res.body.data.sgpPlans));
    const lido = await painel('/plan-catalog');
    assert.deepEqual(lido.body.data.cities, res.body.data.cities);
    const trilha = await getDb()('audit_log').where({ action: 'whatsapp.referral_plan_catalog_updated' }).orderBy('id', 'desc').first();
    assert.ok(trilha, 'a auditoria foi gravada');
    const detalhe = typeof trilha.detail === 'string' ? JSON.parse(trilha.detail) : trilha.detail;
    assert.deepEqual(detalhe, { cities: 2, plans: 3 });
    const vazio = await salvar([]);
    assert.equal(vazio.status, 200);
    assert.deepEqual((await painel('/plan-catalog')).body.data.cities, []);
  });

  it('é isolado por provedor', async () => {
    await getDb()('tenants').insert({ slug: 'beta', name: 'Provedor Beta', status: 'active' });
    const beta = (await getDb()('tenants').where({ slug: 'beta' }).first()).id;
    await runInTenant(beta, () => Catalog.save([{ name: 'Beta City', plans: [plano('1')] }], []));
    assert.deepEqual((await painel('/plan-catalog')).body.data.cities, []);
    assert.equal((await runInTenant(beta, () => Catalog.get())).cities[0].name, 'Beta City');
  });
});

describe('a página pública e o envio', () => {
  const linkCliente = () => signReferralToken(1, '555');
  const cadastro = (extra = {}) => ({
    referrerName: 'Carlos Lima', referrerPhone: '(93) 98888-1111',
    name: `Ana ${Math.random().toString(36).slice(2, 8)}`, phone: `(93) 9${String(Math.floor(70000000 + Math.random() * 9999999))}`,
    document: '529.982.247-25', zip: '68180-000', street: 'Rua A', number: '1', city: 'Itaituba', state: 'pa',
    planId: '7', dueDayId: '10', consent: true, ...extra
  });
  const enviarCompleto = async (payload, t) => {
    const attachments = await uploadSet(portalUrl, { t });
    return call(`${portalUrl}/api/customer/referral`, { method: 'POST', body: { ...payload, ...(t ? { t } : {}), attachments } });
  };

  it('sem catálogo: todos os planos do SGP e catálogo vazio', async () => {
    for (const res of [await info(), await info(linkCliente())]) {
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.signup.plans.length, 3);
      assert.deepEqual(res.body.data.signup.catalog, { cities: [] });
    }
  });

  it('sem catálogo: qualquer plano do SGP em qualquer cidade (regra de sempre)', async () => {
    const res = await enviarCompleto(cadastro({ planId: '9', city: 'Qualquer Lugar' }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
  });

  it('com catálogo: plans vem vazio e catalog traz só o que a cidade oferece, já com o valor final', async () => {
    assert.equal((await salvar(CATALOGO())).status, 200);
    // O plano 9 sai do SGP depois de salvo: "Vazia" fica sem plano e some da página.
    const semNove = await call(`${panelUrl}/api/sgp/config`, {
      method: 'PUT', headers: authHeaders(token), body: { preRegPlans: [{ id: 7, name: 'Fibra 300' }, { id: 8, name: 'Fibra 500' }] }
    });
    assert.equal(semNove.status, 200, JSON.stringify(semNove.body));
    for (const res of [await info(), await info(linkCliente())]) {
      assert.deepEqual(res.body.data.signup.plans, []);
      // "Vazia" só tinha o plano 9, que saiu do SGP: a cidade sai.
      assert.deepEqual(res.body.data.signup.catalog.cities.map((c) => c.name), ['Itaituba', 'Canaã dos Carajás']);
      const [seven, eight] = res.body.data.signup.catalog.cities[0].plans;
      assert.deepEqual(seven, { id: '7', label: 'Plano 7', description: 'Fibra', priceCents: 9990, discountCents: 1000, finalCents: 8990, featured: true });
      assert.equal(eight.finalCents, 9990);
      assert.deepEqual(Object.keys(seven).sort(), ['description', 'discountCents', 'featured', 'finalCents', 'id', 'label', 'priceCents']);
      assert.deepEqual(Object.keys(res.body.data.signup).sort(), ['catalog', 'dueDays', 'plans']);
    }
  });

  it('plano que saiu do SGP some da página mesmo salvo no catálogo', async () => {
    const out = Catalog.publicCatalog({ cities: CATALOGO() }, [{ id: '8', name: 'x' }]);
    assert.deepEqual(out.cities.map((c) => [c.name, c.plans.map((p) => p.id)]), [['Itaituba', ['8']], ['Canaã dos Carajás', ['8']]]);
  });

  it('aceita o plano da cidade (comparação normalizada), no link e no formulário geral', async () => {
    const geral = await enviarCompleto(cadastro({ city: '  ITAITUBA ' }));
    assert.equal(geral.status, 201, JSON.stringify(geral.body));
    const link = await enviarCompleto(cadastro({ city: 'canaa dos carajas', planId: '8' }), linkCliente());
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const linha = await getDb()('customer_referrals').where({ city: 'canaa dos carajas' }).first();
    assert.equal(linha.plan_id, '8');
    assert.equal(linha.plan_name, 'Fibra 500');
  });

  it('recusa cidade fora do catálogo (city_not_served) no link e no geral', async () => {
    for (const t of [undefined, linkCliente()]) {
      const res = await enviarCompleto(cadastro({ city: 'Santarém' }), t);
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.equal(res.body.code, 'city_not_served');
      assert.ok(res.body.message);
    }
    // Cidade que só tinha plano que saiu do SGP também não é atendida.
    assert.equal((await enviarCompleto(cadastro({ city: 'Vazia', planId: '9' }))).body.code, 'invalid_plan');
  });

  it('recusa plano que a cidade não oferece (plan_not_available)', async () => {
    for (const t of [undefined, linkCliente()]) {
      const res = await enviarCompleto(cadastro({ city: 'Canaã dos Carajás', planId: '7' }), t);
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.equal(res.body.code, 'plan_not_available');
    }
  });

  it('o formulário simples (sem documento) não passa pela regra do catálogo', async () => {
    const res = await call(`${portalUrl}/api/customer/referral`, {
      method: 'POST', body: { referrerName: 'Carlos Lima', referrerPhone: '(93) 98888-3333', name: 'Bia Simples', phone: '(93) 99777-4444' }
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
  });
});

describe('quando o SGP não dá a lista de planos', () => {
  const putSgp = (preRegPlans) => call(`${panelUrl}/api/sgp/config`, { method: 'PUT', headers: authHeaders(token), body: { preRegPlans } });

  it('lista vazia: a regra do catálogo não vale no envio (igual a catálogo vazio)', async () => {
    assert.equal((await putSgp([{ id: 7, name: 'Fibra 300' }, { id: 8, name: 'Fibra 500' }])).status, 200);
    assert.equal((await salvar([{ name: 'Itaituba', plans: [plano('7')] }])).status, 200);
    assert.equal((await putSgp([])).status, 200);
    const pagina = await info();
    assert.deepEqual(pagina.body.data.signup.plans, []);
    assert.deepEqual(pagina.body.data.signup.catalog, { cities: [] });
    const attachments = await uploadSet(portalUrl);
    const res = await call(`${portalUrl}/api/customer/referral`, {
      method: 'POST',
      body: {
        referrerName: 'Carlos Lima', referrerPhone: '(93) 98888-1111', name: 'Caio Livre', phone: '(93) 99666-5151',
        document: '529.982.247-25', zip: '68180-000', street: 'Rua A', number: '1', city: 'Santarém', state: 'pa',
        dueDayId: '10', consent: true, attachments
      }
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
  });

  it('get() sana o que está salvo: só o item inválido sai', async () => {
    await runInTenant(1, () => Setting.upsert('referral_plan_catalog', JSON.stringify({
      cities: [
        { name: 'Itaituba', plans: [plano('7', { featured: true }), plano('8', { featured: true }), { planId: 'x' }, plano('9', { priceCents: -1 })] },
        { name: 5, plans: [] },
        { name: ' itaituba ', plans: [plano('7')] },
        'lixo',
        { name: 'Santarém', plans: [plano('7')] }
      ]
    })));
    const lido = await painel('/plan-catalog');
    assert.deepEqual(lido.body.data.cities.map((c) => [c.name, c.plans.map((p) => [p.planId, p.featured])]),
      [['Itaituba', [['7', true], ['8', false]]], ['Santarém', [['7', false]]]]);
  });

  it('get() com JSON ilegível devolve vazio e avisa no log, sem dado do provedor', async () => {
    await runInTenant(1, () => Setting.upsert('referral_plan_catalog', '{"cities": [Itaituba segredo'));
    const avisos = [];
    const original = console.warn;
    console.warn = (...args) => avisos.push(args.join(' '));
    try {
      assert.deepEqual(await runInTenant(1, () => Catalog.get()), { cities: [] });
    } finally {
      console.warn = original;
    }
    assert.equal(avisos.length, 1);
    assert.ok(!/segredo|Itaituba/.test(avisos[0]));
  });

  it('PUT com erro ao ler o SGP é 503 sgp_unavailable e não salva; lista vazia sem erro segue valendo', async () => {
    assert.equal((await salvar([{ name: 'Itaituba', plans: [plano('7')] }])).status, 200, 'lista vazia por SGP sem planos: sem conferir plano');
    const original = SgpService.getConfig;
    SgpService.getConfig = async () => { throw new Error('banco fora'); };
    try {
      const res = await salvar([{ name: 'Outra', plans: [plano('7')] }]);
      assert.equal(res.status, 503, JSON.stringify(res.body));
      assert.equal(res.body.code, 'sgp_unavailable');
      assert.ok(res.body.message);
      const lido = await painel('/plan-catalog');
      assert.equal(lido.status, 200);
      assert.deepEqual(lido.body.data.sgpPlans, []);
      assert.deepEqual(lido.body.data.cities.map((c) => c.name), ['Itaituba']);
    } finally {
      SgpService.getConfig = original;
    }
  });

  it('PUT descarta em silêncio o plano antigo que saiu do SGP (cidade fica, vazia) e conta em dropped', async () => {
    assert.equal((await putSgp([{ id: 7, name: 'Fibra 300' }, { id: 8, name: 'Fibra 500' }, { id: 9, name: 'Fibra 700' }])).status, 200);
    assert.equal((await salvar([{ name: 'Itaituba', plans: [plano('7'), plano('9')] }, { name: 'Só9', plans: [plano('9')] }])).status, 200);
    assert.equal((await putSgp([{ id: 7, name: 'Fibra 300' }, { id: 8, name: 'Fibra 500' }])).status, 200);
    const corpo = [{ name: 'Itaituba', plans: [plano('7'), plano('9')] }, { name: 'Só9', plans: [plano('9')] }];
    const res = await salvar(corpo);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.dropped, 3 - 1);
    assert.deepEqual(res.body.data.cities.map((c) => [c.name, c.plans.map((p) => p.planId)]), [['Itaituba', ['7']], ['Só9', []]]);
    // Plano novo que o SGP não conhece segue recusado, e plano que nunca esteve salvo não é descartado.
    const novo = await salvar([{ name: 'Itaituba', plans: [plano('7'), plano('9')] }]);
    assert.equal(novo.status, 400);
    assert.equal(novo.body.code, 'invalid_plan');
    const semDescarte = await salvar([{ name: 'Itaituba', plans: [plano('7')] }]);
    assert.equal(semDescarte.body.data.dropped, 0);
  });
});
