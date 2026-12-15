import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { getDb, startTestServers, stopTestServers } = await import('./helpers/harness.js');
const { currentTenantId } = await import('../src/config/tenantContext.js');
const { default: WaOutboxWorker } = await import('../src/services/waOutboxWorker.js');
const { default: TelegramOutboxWorker } = await import('../src/services/telegramOutboxWorker.js');
const { default: MessengerOutboxWorker } = await import('../src/services/messengerOutboxWorker.js');
const { default: WaMessage } = await import('../src/models/WaMessage.js');
const { default: TelegramMessage } = await import('../src/models/TelegramMessage.js');
const { default: MessengerMessage } = await import('../src/models/MessengerMessage.js');

/**
 * As três filas de saída visitam os provedores lado a lado e nunca empilham
 * passadas: um provedor com a API pendurada não segura os outros, e a passada
 * seguinte espera a atual terminar.
 */
const casos = [
  ['WhatsApp', WaOutboxWorker, WaMessage],
  ['Telegram', TelegramOutboxWorker, TelegramMessage],
  ['Messenger', MessengerOutboxWorker, MessengerMessage]
];

let ids;

before(async () => {
  await startTestServers();
  const db = getDb();
  if (!(await db('tenants').first())) await db('tenants').insert({ slug: 'alfa', name: 'Alfa', status: 'active' });
  await db('tenants').insert({ slug: 'beta-conc', name: 'Beta', status: 'active' });
  ids = (await db('tenants').where({ status: 'active' }).orderBy('id', 'asc')).map((t) => t.id);
  assert.ok(ids.length >= 2);
});
after(() => stopTestServers());

const vazio = () => new Promise((resolve) => setImmediate(resolve));

for (const [nome, Worker, Model] of casos) {
  describe(`${nome}: concorrência da fila de saída`, () => {
    it('uma passada que sobrepõe outra em andamento não faz nada', async () => {
      const originais = { p: Model.providersWithSendable, t: Worker.tickForTenant };
      let visitas = 0;
      let liberar;
      const trava = new Promise((resolve) => { liberar = resolve; });
      Model.providersWithSendable = async () => ids;
      Worker.tickForTenant = async () => {
        visitas += 1;
        await trava;
        return { sent: 1, failed: 0, retry: 0, skipped: null };
      };
      try {
        const primeira = Worker.tick();
        await vazio(); await vazio();
        const segunda = await Worker.tick();
        assert.equal(segunda.skipped, 'busy');
        assert.equal(segunda.sent, 0);
        assert.equal(visitas <= ids.length, true, 'a segunda passada não visitou ninguém');
        liberar();
        await primeira;
        assert.equal(Worker.running, false);
        // Terminada a primeira, a próxima volta a rodar.
        const terceira = await Worker.tick();
        assert.notEqual(terceira.skipped, 'busy');
      } finally {
        liberar();
        Model.providersWithSendable = originais.p;
        Worker.tickForTenant = originais.t;
        Worker.running = false;
      }
    });

    it('um provedor lento não bloqueia o envio de outro na mesma passada', async () => {
      const originais = { p: Model.providersWithSendable, t: Worker.tickForTenant };
      const [lento, rapido] = ids;
      let liberar;
      const trava = new Promise((resolve) => { liberar = resolve; });
      const terminou = [];
      Model.providersWithSendable = async () => [lento, rapido];
      Worker.tickForTenant = async () => {
        const quem = currentTenantId();
        if (quem === lento) await trava;
        terminou.push(quem);
        return { sent: 1, failed: 0, retry: 0, skipped: null };
      };
      try {
        const passada = Worker.tick();
        for (let i = 0; i < 20 && !terminou.includes(rapido); i += 1) {
          // eslint-disable-next-line no-await-in-loop -- espera o outro provedor terminar
          await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        assert.deepEqual(terminou, [rapido], 'o rápido enviou enquanto o lento ainda estava pendurado');
        liberar();
        await passada;
        assert.deepEqual(terminou.sort(), [lento, rapido].sort());
      } finally {
        liberar();
        Model.providersWithSendable = originais.p;
        Worker.tickForTenant = originais.t;
        Worker.running = false;
      }
    });
  });
}
