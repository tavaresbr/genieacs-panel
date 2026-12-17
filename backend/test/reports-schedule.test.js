import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Relatórios agendados por e-mail. O SMTP é o de mentira, em processo: nada
 * sai desta máquina, e o anexo recebido é lido de volta.
 */
const { call, authHeaders, getDb, runInTenant, startTestServers, stopTestServers } = await import('./helpers/harness.js');
const { smtpDeMentira } = await import('./helpers/fakeSmtp.js');
const { resetMailTransport } = await import('../src/services/mail/index.js');
const { default: ReportScheduleService, MAX_SCHEDULES } = await import('../src/services/reportScheduleService.js');
const { tdb } = await import('../src/config/database.js');

let panelUrl; let token; let alfa; let beta; let smtp; let recebidas; let smtpPort;
const DONA = 'dona@exemplo.test';
const api = (path, opts = {}) => call(`${panelUrl}/api/reports${path}`, { headers: authHeaders(token), ...opts });

function ligarSmtp() {
  process.env.SMTP_URL = `smtp://usuario:senha@127.0.0.1:${smtpPort}?ignoreTLS=true`;
  process.env.MAIL_FROM = 'TR69 Controle <nao-responda@exemplo.test>';
  resetMailTransport();
}
function desligarSmtp() {
  delete process.env.SMTP_URL;
  delete process.env.MAIL_FROM;
  resetMailTransport();
}
const emAlfa = (fn) => runInTenant(alfa, fn);
const limpar = () => emAlfa(() => tdb('report_schedules').del());

before(async () => {
  ({ server: smtp, recebidas } = smtpDeMentira());
  await new Promise((resolve) => smtp.listen(0, '127.0.0.1', resolve));
  smtpPort = smtp.address().port;
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: DONA }
  });
  assert.equal(setup.status, 201, JSON.stringify(setup.body));
  token = setup.body.data.token;
  const db = getDb();
  alfa = (await db('tenants').orderBy('id', 'asc').first()).id;
  await db('tenants').insert({ slug: 'beta', name: 'Provedor Beta', status: 'active' });
  beta = (await db('tenants').where({ slug: 'beta' }).first()).id;
});
after(async () => {
  desligarSmtp();
  await stopTestServers();
  await new Promise((resolve) => smtp.close(resolve));
});

describe('criar, listar e validar', () => {
  it('o destinatário tem que ser da equipe, e o relatório e a frequência existir', async () => {
    const lista = await api('/schedules');
    assert.equal(lista.status, 200);
    assert.deepEqual(lista.body.data.recipients.map((r) => r.email), [DONA]);
    assert.equal(lista.body.data.mailConfigured, false);

    const fora = await api('/schedules', { method: 'POST', body: { report: 'customers', frequency: 'weekly', recipient: 'estranho@fora.test' } });
    assert.equal(fora.status, 400);
    assert.equal((await api('/schedules', { method: 'POST', body: { report: 'nao-existe', frequency: 'weekly', recipient: DONA } })).status, 400);
    assert.equal((await api('/schedules', { method: 'POST', body: { report: 'customers', frequency: 'daily', recipient: DONA } })).status, 400);

    const ok = await api('/schedules', { method: 'POST', body: { report: 'customers', frequency: 'weekly', recipient: DONA.toUpperCase() } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.data.recipient, DONA);
    const repetido = await api('/schedules', { method: 'POST', body: { report: 'customers', frequency: 'weekly', recipient: DONA } });
    assert.equal(repetido.status, 409);
  });

  it('liga, desliga e apaga; id desconhecido é 404', async () => {
    const [um] = (await api('/schedules')).body.data.schedules;
    const off = await api(`/schedules/${um.id}`, { method: 'PATCH', body: { enabled: false } });
    assert.equal(off.body.data.enabled, false);
    assert.equal((await api('/schedules/999999', { method: 'PATCH', body: { enabled: true } })).status, 404);
    assert.equal((await api(`/schedules/${um.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await api('/schedules')).body.data.schedules.length, 0);
  });

  it('respeita o limite por provedor', async () => {
    await limpar();
    const slugs = ['customers', 'delinquency', 'weak-signal', 'offline', 'models'];
    let n = 0;
    for (const report of slugs) {
      for (const frequency of ['weekly', 'monthly']) {
        if (n >= MAX_SCHEDULES) break;
        const r = await api('/schedules', { method: 'POST', body: { report, frequency, recipient: DONA } });
        assert.equal(r.status, 201);
        n += 1;
      }
    }
    const extra = await api('/schedules', { method: 'POST', body: { report: 'churn', frequency: 'weekly', recipient: DONA } });
    assert.equal(extra.status, 409);
    await limpar();
  });

  it('o provedor vizinho não vê nem conta os agendamentos do outro', async () => {
    await limpar();
    await api('/schedules', { method: 'POST', body: { report: 'customers', frequency: 'weekly', recipient: DONA } });
    const vistoPeloBeta = await runInTenant(beta, () => ReportScheduleService.list());
    assert.deepEqual(vistoPeloBeta, []);
    await limpar();
  });
});

describe('quando é a hora', () => {
  const base = { enabled: true, last_sent_at: null };
  it('semanal é segunda e mensal é dia 1, no fuso de São Paulo', () => {
    const segunda = new Date('2026-12-14T12:00:00Z');
    const terca = new Date('2026-12-15T12:00:00Z');
    assert.equal(ReportScheduleService.isDue({ ...base, frequency: 'weekly' }, segunda), true);
    assert.equal(ReportScheduleService.isDue({ ...base, frequency: 'weekly' }, terca), false);
    assert.equal(ReportScheduleService.isDue({ ...base, frequency: 'monthly' }, new Date('2026-12-01T12:00:00Z')), true);
    assert.equal(ReportScheduleService.isDue({ ...base, frequency: 'monthly' }, new Date('2026-12-02T12:00:00Z')), false);
    // 02h UTC de terça ainda é segunda à noite em São Paulo.
    assert.equal(ReportScheduleService.isDue({ ...base, frequency: 'weekly' }, new Date('2026-12-15T02:00:00Z')), true);
  });
  it('não sai duas vezes no mesmo dia, nem desligado', () => {
    const segunda = new Date('2026-12-14T15:00:00Z');
    assert.equal(ReportScheduleService.isDue({ ...base, frequency: 'weekly', last_sent_at: new Date('2026-12-14T11:00:00Z') }, segunda), false);
    assert.equal(ReportScheduleService.isDue({ ...base, frequency: 'weekly', last_sent_at: new Date('2026-12-07T11:00:00Z') }, segunda), true);
    assert.equal(ReportScheduleService.isDue({ ...base, enabled: false, frequency: 'weekly' }, segunda), false);
  });
});

describe('o envio', () => {
  const segunda = new Date('2026-12-14T15:00:00Z');

  it('sem SMTP anota no_mail e não gasta o dia', async () => {
    desligarSmtp();
    await limpar();
    const criado = await api('/schedules', { method: 'POST', body: { report: 'customers', frequency: 'weekly', recipient: DONA } });
    const r = await emAlfa(() => ReportScheduleService.schedulerPass({ now: segunda }));
    assert.equal(r.sent, 0);
    const linha = await emAlfa(() => tdb('report_schedules').where({ id: criado.body.data.id }).first());
    assert.equal(linha.last_status, 'no_mail');
    assert.equal(linha.last_sent_at, null);
  });

  it('com SMTP manda a planilha como anexo, uma vez só, e audita', async () => {
    ligarSmtp();
    recebidas.length = 0;
    const r1 = await emAlfa(() => ReportScheduleService.schedulerPass({ now: segunda }));
    assert.equal(r1.sent, 1);
    assert.equal(recebidas.length, 1);
    assert.match(recebidas[0], /text\/csv/);
    assert.match(recebidas[0], new RegExp(`To: .*${DONA}`, 'i'));
    const r2 = await emAlfa(() => ReportScheduleService.schedulerPass({ now: new Date('2026-12-14T18:00:00Z') }));
    assert.equal(r2.sent, 0);
    assert.equal(recebidas.length, 1);
    const [linha] = await emAlfa(() => tdb('report_schedules'));
    assert.equal(linha.last_status, 'sent');
    const trilha = await getDb()('audit_log').where({ action: 'reports.exported' });
    assert.ok(trilha.some((t) => /email/.test(JSON.stringify(t))));
  });

  it('"enviar agora" manda fora do dia, e quem saiu da equipe não recebe', async () => {
    ligarSmtp();
    recebidas.length = 0;
    const [linha] = await emAlfa(() => tdb('report_schedules'));
    const ok = await api(`/schedules/${linha.id}/send`, { method: 'POST' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(recebidas.length, 1);
    await emAlfa(() => tdb('report_schedules').where({ id: linha.id }).update({ recipient: 'quem-saiu@exemplo.test' }));
    recebidas.length = 0;
    const falha = await api(`/schedules/${linha.id}/send`, { method: 'POST' });
    assert.notEqual(falha.status, 404);
    assert.equal(recebidas.length, 0);
  });
});
