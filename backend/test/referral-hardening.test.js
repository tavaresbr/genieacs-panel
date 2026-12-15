import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: Service, signReferralToken } = await import('../src/services/customerReferralService.js');

/**
 * Endurecimento do link de indicação: o nome do indicado nunca vira texto
 * arbitrário no WhatsApp oficial do provedor, a própria indicação não revela o
 * telefone do cliente e o formulário geral tem teto por telefone.
 */
let portalUrl;
const enviar = (payload) => call(`${portalUrl}/api/customer/referral`, { method: 'POST', body: payload });
const t = () => signReferralToken(1, '777');
const mensagens = () => getDb()('wa_messages').where({ source: 'campaign' });
const esperar = async (fn) => {
  for (let i = 0; i < 40; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const value = await fn();
    if (value) return value;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  }
  return null;
};

before(async () => {
  ({ portalUrl } = await startTestServers());
  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true, webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook', rateLimitPerMin: 60
  }));
  await asTenant(() => WhatsAppAccount.create({
    name: 'painel-avisos', purpose: 'billing', flavor: 'v2', base_url: 'https://evo.provedor.test',
    status: 'connected', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia'),
    ...WhatsAppConfigService.encryptWebhookToken('token-webhook')
  }));
  await getDb()('sgp_contacts').insert({
    tenant_id: 1, contract: '777', client_name: 'MARIA PRADO', phone_e164: '5593991110777', state: 'active', plan: '300 MB'
  });
});

after(async () => {
  await stopTestServers();
});

const limpar = async () => {
  await getDb()('customer_referrals').del();
  await getDb()('wa_messages').del();
};

describe('o nome do indicado', () => {
  it('recusa endereço, e-mail e domínio no nome', async () => {
    await limpar();
    const ruins = ['https://evil.example/login', 'www.golpe.com', 'ana@golpe.com', 'golpe.com.br', 'Ana golpe.xyz', 'x://y'];
    for (const name of ruins) {
      // Direto no serviço: o limite por IP da página (10 por hora) é de outro assunto.
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(asTenant(() => Service.submit('777', { name, phone: '93991116001' })), (e) => e.code === 'invalid_name', name);
    }
    const http = await enviar({ t: t(), name: 'https://evil.example/login', phone: '93991116001' });
    assert.equal(http.status, 400);
    assert.equal(http.body.code, 'invalid_name');
    assert.equal((await getDb()('customer_referrals')).length, 0);
  });

  it('o aviso leva só o primeiro nome limpo, e sem nome usa a frase neutra', async () => {
    await limpar();
    assert.equal((await enviar({ t: t(), name: "d'Ávila-Neto Souza", phone: '93991116002' })).status, 201);
    const normal = await esperar(async () => (await mensagens()).find((m) => /Ávila/.test(m.body)));
    assert.ok(normal, 'aviso com o nome');
    assert.match(normal.body, /d'Ávila-Neto/);

    await limpar();
    // 'Ana1' passa na validação do cadastro mas não é um nome seguro para a mensagem.
    assert.equal((await enviar({ t: t(), name: 'Ana1 Souza', phone: '93991116003' })).status, 201);
    const neutra = await esperar(async () => (await mensagens())[0]);
    assert.ok(neutra, 'aviso neutro');
    assert.doesNotMatch(neutra.body, /Ana1/);
    assert.match(neutra.body, /^Olá, Maria!/);
  });

  it('o nome longo é cortado em 20 letras', async () => {
    await limpar();
    assert.equal((await enviar({ t: t(), name: `${'a'.repeat(60)} Souza`, phone: '93991116004' })).status, 201);
    const m = await esperar(async () => (await mensagens())[0]);
    assert.ok(m);
    assert.match(m.body, /Maria! Aa{19} /);
    assert.doesNotMatch(m.body, /a{21}/);
  });
});

describe('um aviso por indicador por hora', () => {
  it('envios simultâneos enfileiram uma mensagem só', async () => {
    await limpar();
    const rows = [];
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      rows.push(await asTenant(() => import('../src/models/CustomerReferral.js').then((m) => m.default.create({
        referrer_contract: '777', name: `Pessoa ${i}`, phone_e164: `55939911170${i}0`, status: 'new'
      }))));
    }
    const contato = await getDb()('sgp_contacts').where({ contract: '777' }).first();
    const resultados = await asTenant(() => Promise.all(rows.map((r) => Service.notifyReferrer(r, contato))));
    assert.equal(resultados.filter(Boolean).length, 1);
    assert.equal((await mensagens()).length, 1);
  });
});

describe('a própria indicação', () => {
  it('responde como um cadastro aceito e não grava nada', async () => {
    await limpar();
    const propria = await enviar({ t: t(), name: 'Eu mesmo', phone: '5593991110777' });
    const outra = await enviar({ t: t(), name: 'Outra Pessoa', phone: '93991118888' });
    assert.equal(propria.status, outra.status);
    assert.deepEqual(propria.body.data, outra.body.data);
    assert.equal(propria.body.message, outra.body.message);
    const rows = await getDb()('customer_referrals');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].phone_e164, '5593991118888');
  });
});

describe('o formulário geral', () => {
  // Direto no serviço, como o limite por IP da página não é o que está em teste aqui.
  const geral = async (patch) => {
    try {
      const r = await asTenant(() => Service.submitGeneral({
        referrerName: 'Carlos Lima', referrerPhone: '93988881111', name: 'Ana Prado', phone: '93977772222', ...patch
      }));
      return { status: r.created ? 201 : 200, body: {} };
    } catch (e) {
      return { status: e.status, body: { code: e.code } };
    }
  };

  it('um telefone de quem indica não passa de 5 cadastros por dia', async () => {
    await limpar();
    for (let i = 0; i < 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await geral({ name: `Pessoa Num${'abcde'[i]}`, phone: `9397777300${i}` });
      assert.equal(res.status, 201, JSON.stringify(res.body));
    }
    const sexta = await geral({ name: 'Pessoa Sexta', phone: '93977773009' });
    assert.equal(sexta.status, 429);
    assert.equal(sexta.body.code, 'referral_rate_limited');
    // Outro telefone de quem indica segue livre.
    assert.equal((await geral({ referrerPhone: '93988882222', name: 'Pessoa Livre', phone: '93977774000' })).status, 201);
  });

  it('o mesmo indicado, vindo de vários indicadores, também tem teto por dia', async () => {
    await limpar();
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await getDb()('customer_referrals').insert({
        tenant_id: 1, referrer_contract: `90${i}`, name: 'Alvo Repetido', phone_e164: '5593977775000', status: 'new',
        created_at: new Date(), updated_at: new Date()
      });
    }
    const res = await geral({ referrerPhone: '93988883333', name: 'Alvo Repetido', phone: '93977775000' });
    assert.equal(res.status, 429);
  });
});
