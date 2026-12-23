import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { batchDevicesDetail } = await import('../src/services/deviceBatch.js');
const {
  asTenant, authHeaders, call, getDb, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { buildDevice, startGenieAcsStub } = await import('./helpers/genieacs-stub.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');
const {
  BATCH_LIMIT, batchFilterLabel, batchSummary, mapWithLimit, normalizeBatchIds
} = await import('../src/services/deviceBatch.js');

/**
 * Reiniciar vários equipamentos de uma vez.
 *
 * O que estes casos defendem: o teto segura o clique que mandaria a frota
 * inteira; uma ONT que falha não derruba as outras e aparece como falha
 * daquela ONT; o ACS fora do ar para o lote ANTES de mandar qualquer coisa; e
 * a trilha tem UMA linha por lote, dizendo quantas e qual recorte.
 */
const IDS = ['ONT-LOTE-1', 'ONT-LOTE-2', 'ONT-LOTE-3'];

let panelUrl;
let token;
let genie;

before(async () => {
  ({ panelUrl } = await startTestServers());
  const outroModelo = buildDevice({ id: 'ONT-OUTRO-MODELO' });
  outroModelo._deviceId._ProductClass = 'HG8145X6';
  genie = await startGenieAcsStub({ devices: [...IDS.map((id) => buildDevice({ id })), outroModelo] });
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await asTenant(() => Setting.upsert('genieAcsUrl', genie.url));
});

after(async () => {
  await genie.close();
  await stopTestServers();
});

beforeEach(() => {
  genie.state.respond = null;
  genie.state.taskStatus = 200;
  genie.state.taskStatusFor = null;
  genie.state.tasks.length = 0;
  genie.state.files = [
    { _id: 'f670l-v2.bin', uploadDate: '2026-09-10T00:00:00.000Z', metadata: { fileType: '1 Firmware Upgrade Image', oui: '', productClass: 'F670L', version: 'V2.0' } },
    { _id: 'sem-modelo.bin', uploadDate: '2026-09-11T00:00:00.000Z', metadata: { fileType: '1 Firmware Upgrade Image', oui: '', productClass: '', version: 'V9' } },
    { _id: 'config.xml', metadata: { fileType: '3 Vendor Configuration File', productClass: 'F670L' } }
  ];
});

const post = (body) => call(`${panelUrl}/api/devices/batch`, { method: 'POST', headers: authHeaders(token), body });
const linhas = () => getDb()('audit_log').where({ action: AuditLog.ACTIONS.DEVICE_BATCH_ACTION }).orderBy('id', 'asc');
const reboots = () => genie.state.tasks.filter((entry) => entry.task?.name === 'reboot').map((entry) => entry.deviceId);
const downloads = () => genie.state.tasks.filter((entry) => entry.task?.name === 'download').map((entry) => [entry.deviceId, entry.task.file]);
const versao = (id) => genie.state.devices.find((device) => device._id === id).InternetGatewayDevice.DeviceInfo.SoftwareVersion;

describe('o lote, sem rede', () => {
  it('ids limpos: sem vazio, sem repetição, na ordem em que vieram', () => {
    assert.deepEqual(normalizeBatchIds([' a ', 'b', 'a', 'c']), ['a', 'b', 'c']);
    for (const ruim of [null, 'a', {}, [1], ['a', ''], ['a', '   '], ['x'.repeat(257)]]) {
      assert.equal(normalizeBatchIds(ruim), null, JSON.stringify(ruim));
    }
    assert.deepEqual(normalizeBatchIds([]), []);
  });

  it('o recorte guarda só os campos do filtro, curtos, e nada quando não há filtro', () => {
    assert.deepEqual(batchFilterLabel({ status: 'offline', focus: 'all', search: ' vila ', outro: 'x' }), { status: 'offline', search: 'vila' });
    assert.equal(batchFilterLabel({ status: 'all' }), null);
    // O filtro do SGP é aplicado no servidor e entra no recorte da trilha.
    assert.deepEqual(batchFilterLabel({ sgp: 'blocked', status: 'all' }), { sgp: 'blocked' });
    assert.equal(batchFilterLabel({ sgp: 'all' }), null);
    assert.equal(batchFilterLabel('offline'), null);
    assert.equal(batchFilterLabel({ search: 'x'.repeat(100) }).search.length, 64);
  });

  it('as contagens', () => {
    assert.deepEqual(
      batchSummary([{ outcome: 'sent' }, { outcome: 'queued' }, { outcome: 'failed' }, { outcome: 'sent' }]),
      { total: 4, sent: 2, queued: 1, failed: 1 }
    );
  });

  it('roda no máximo N de uma vez, devolve na ordem, e um erro fica no seu item', async () => {
    let rodando = 0;
    let pico = 0;
    const saida = await mapWithLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      rodando += 1;
      pico = Math.max(pico, rodando);
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      rodando -= 1;
      if (n === 4) throw new Error('quatro');
      return n * 10;
    });
    assert.equal(pico, 3);
    assert.deepEqual(saida.filter((item) => typeof item === 'number'), [10, 20, 30, 50, 60, 70]);
    assert.equal(saida[3].error.message, 'quatro');
  });
});

describe('os aparelhos na trilha', () => {
  it('um lote cheio cabe inteiro, em JSON válido; id gigante vira contagem', () => {
    const ids = Array.from({ length: 200 }, (_, i) => `001122-F670L-ZTEGC${String(i).padStart(30, '0')}`);
    const texto = AuditLog.serializeDetail({ action: 'reboot', ...batchDevicesDetail(ids) }, AuditLog.ACTIONS.DEVICE_BATCH_ACTION);
    assert.deepEqual(JSON.parse(texto).devices, ids);
    const enormes = Array.from({ length: 200 }, (_, i) => `${i}-${'x'.repeat(250)}`);
    const cortado = batchDevicesDetail(enormes);
    assert.equal(cortado.devices.length + cortado.devicesOmitted, 200);
    assert.ok(JSON.stringify(cortado).length < 16000);
  });
});

describe('reiniciar em lote', () => {
  it('cada ONT recebe o reinício e tem o seu resultado; o id que o ACS não conhece falha sozinho', async () => {
    const antes = (await linhas()).length;
    const { status, body } = await post({
      action: 'reboot',
      deviceIds: [...IDS, 'NAO-EXISTE', IDS[0]],
      filter: { status: 'offline', search: 'vila' }
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(reboots().sort(), [...IDS].sort());
    assert.deepEqual(body.data.summary, { total: 4, sent: 3, queued: 0, failed: 1 });
    assert.deepEqual(
      body.data.results.map((result) => [result.deviceId, result.outcome, result.reason]),
      [[IDS[0], 'sent', null], [IDS[1], 'sent', null], [IDS[2], 'sent', null], ['NAO-EXISTE', 'failed', 'not_found']]
    );

    const depois = await linhas();
    assert.equal(depois.length, antes + 1, 'um lote é UMA linha');
    assert.deepEqual(JSON.parse(depois.at(-1).detail), {
      action: 'reboot', total: 4, sent: 3, queued: 0, failed: 1, filter: { status: 'offline', search: 'vila' },
      devices: [...IDS, 'NAO-EXISTE']
    });
  });

  it('uma ONT que o ACS recusa não derruba as outras', async () => {
    genie.state.taskStatusFor = (deviceId) => (deviceId === IDS[1] ? 500 : undefined);
    const { status, body } = await post({ action: 'reboot', deviceIds: IDS });
    assert.equal(status, 200);
    assert.deepEqual(
      body.data.results.map((result) => [result.deviceId, result.outcome, result.reason]),
      [[IDS[0], 'sent', null], [IDS[1], 'failed', 'acs_error'], [IDS[2], 'sent', null]]
    );
  });

  it('ONT fora do ar fica na fila, e o resultado diz isso', async () => {
    genie.state.taskStatusFor = (deviceId) => (deviceId === IDS[2] ? 202 : undefined);
    const { body } = await post({ action: 'reboot', deviceIds: IDS });
    assert.deepEqual(body.data.summary, { total: 3, sent: 2, queued: 1, failed: 0 });
    assert.equal(body.data.results[2].outcome, 'queued');
  });

  it('Solicitar Inform em lote: cada ONT recebe a leitura só na fila, sem connection request', async () => {
    // Sem connection request o GenieACS só enfileira: 202.
    genie.state.taskStatus = 202;
    const antes = (await linhas()).length;
    const { status, body } = await post({ action: 'inform', deviceIds: IDS.slice(0, 2) });

    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.data.summary, { total: 2, sent: 0, queued: 2, failed: 0 });
    for (const id of IDS.slice(0, 2)) {
      const tarefas = genie.state.tasks.filter((entry) => entry.deviceId === id);
      assert.ok(tarefas.some((entry) => entry.task?.name === 'getParameterValues'), id);
      assert.ok(tarefas.some((entry) => entry.task?.name === 'refreshObject'), id);
    }
    assert.ok(genie.state.tasks.every((entry) => !entry.connectionRequest), 'nenhuma tarefa chama a ONT');
    const depois = await linhas();
    assert.equal(depois.length, antes + 1);
    assert.equal(JSON.parse(depois.at(-1).detail).action, 'inform');
  });

  it(`acima de ${BATCH_LIMIT} aparelhos: 400, nada sai`, async () => {
    const muitos = Array.from({ length: BATCH_LIMIT + 1 }, (_, i) => `ONT-${i}`);
    const { status, body } = await post({ action: 'reboot', deviceIds: muitos });
    assert.equal(status, 400);
    assert.equal(body.code, 'batch_too_large');
    assert.equal(genie.state.tasks.length, 0);
  });

  it('ação desconhecida, lista vazia ou que não é de ids: 400, nada sai e nada entra na trilha', async () => {
    const antes = (await linhas()).length;
    const casos = [
      [{ action: 'factory-reset', deviceIds: IDS }, 'invalid_action'],
      [{ action: 'reboot', deviceIds: [] }, 'invalid_devices'],
      [{ action: 'reboot', deviceIds: 'ONT-LOTE-1' }, 'invalid_devices'],
      [{ action: 'reboot', deviceIds: [42] }, 'invalid_devices']
    ];
    for (const [corpo, code] of casos) {
      // eslint-disable-next-line no-await-in-loop -- uma tentativa por vez
      const { status, body } = await post(corpo);
      assert.equal(status, 400, JSON.stringify(corpo));
      assert.equal(body.code, code);
    }
    assert.equal(genie.state.tasks.length, 0);
    assert.equal((await linhas()).length, antes);
  });

  it('com o ACS fora do ar o lote para antes de mandar qualquer coisa', async () => {
    genie.state.respond = ({ send }) => send(500, { message: 'down' });
    const antes = (await linhas()).length;
    const { status } = await post({ action: 'reboot', deviceIds: IDS });
    assert.equal(status, 502);
    assert.equal(genie.state.tasks.length, 0);
    assert.equal((await linhas()).length, antes);
  });
});

describe('firmware em lote', () => {
  it('a lista do lote traz os firmwares que dizem o modelo, e conta os que não dizem', async () => {
    const { status, body } = await call(`${panelUrl}/api/devices/firmware/files`, { headers: authHeaders(token) });
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.data.files.map((file) => file.id), ['f670l-v2.bin']);
    assert.equal(body.data.unclassified, 1);
  });

  it('cada ONT é conferida contra o arquivo: outro modelo e versão já instalada ficam de fora, sem tarefa', async () => {
    const antes = (await linhas()).length;
    const original = versao(IDS[1])._value;
    versao(IDS[1])._value = 'V2.0';
    try {
      const { status, body } = await post({
        action: 'firmware',
        fileId: 'f670l-v2.bin',
        deviceIds: [IDS[0], IDS[1], 'ONT-OUTRO-MODELO', 'NAO-EXISTE']
      });
      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual(
        body.data.results.map((result) => [result.deviceId, result.outcome, result.reason]),
        [
          [IDS[0], 'sent', null],
          [IDS[1], 'failed', 'firmware_already_installed'],
          ['ONT-OUTRO-MODELO', 'failed', 'firmware_not_compatible'],
          ['NAO-EXISTE', 'failed', 'not_found']
        ]
      );
      assert.deepEqual(downloads(), [[IDS[0], 'f670l-v2.bin']]);
      const linha = (await linhas()).at(-1);
      assert.equal((await linhas()).length, antes + 1);
      assert.deepEqual(JSON.parse(linha.detail), {
        action: 'firmware', total: 4, sent: 1, queued: 0, failed: 3, file: 'f670l-v2.bin', version: 'V2.0', filter: null,
        devices: [IDS[0], IDS[1], 'ONT-OUTRO-MODELO', 'NAO-EXISTE']
      });
    } finally {
      versao(IDS[1])._value = original;
    }
  });

  it('arquivo que não existe, não é firmware ou não diz o modelo: 400, nada sai e nada entra na trilha', async () => {
    const antes = (await linhas()).length;
    for (const fileId of ['nao-existe.bin', 'sem-modelo.bin', 'config.xml', '', undefined]) {
      // eslint-disable-next-line no-await-in-loop -- uma tentativa por vez
      const { status, body } = await post({ action: 'firmware', fileId, deviceIds: IDS });
      assert.equal(status, 400, `aceitou ${JSON.stringify(fileId)}`);
      assert.equal(body.code, 'firmware_not_compatible');
    }
    assert.equal(genie.state.tasks.length, 0);
    assert.equal((await linhas()).length, antes);
  });
});

describe('o detalhe do lote nunca é cortado no meio', () => {
  const action = AuditLog.ACTIONS.DEVICE_BATCH_ACTION;
  const campos = ['search', 'status', 'focus', 'sgp', 'manufacturer', 'model', 'firmware'];

  it('filtro cheio de caracteres de controle é limpo, e tudo cabe no teto em JSON válido', () => {
    const sujo = `vila\u0001\u001f\ud800${'\u0002'.repeat(200)} nova`;
    const filter = batchFilterLabel(Object.fromEntries(campos.map((c) => [c, sujo])));
    assert.equal(filter.search, 'vila nova');
    // Metade de par substituto criada pelo corte em 64 também sai.
    assert.equal(batchFilterLabel({ search: `${'a'.repeat(63)}\u{1F600}` }).search, 'a'.repeat(63));

    const ids = Array.from({ length: 200 }, (_, i) => `${i}\u0001\udc00-${'x'.repeat(70)}`);
    // Campos de filtro que a limpeza não encurta: aspas dobram no JSON.
    const base = { action: 'reboot', file: 'f'.repeat(128), filter: Object.fromEntries(campos.map((c) => [c, '"'.repeat(64)])) };
    const detail = { ...base, ...batchDevicesDetail(ids, base) };
    assert.equal(detail.devices[0], `0-${'x'.repeat(70)}`);
    assert.equal(detail.devices.length + detail.devicesOmitted, 200);
    const texto = AuditLog.serializeDetail(detail, action);
    assert.ok(texto.length <= AuditLog.DETAIL_MAX_BY_ACTION[action]);
    assert.deepEqual(JSON.parse(texto), detail);
  });

  it('detalhe acima do teto, de qualquer ação, vira JSON válido com os campos simples', () => {
    const texto = AuditLog.serializeDetail({ op: 'x', lista: ['y'.repeat(3000)], longo: 'z'.repeat(3000), count: 7 }, 'outra.acao');
    assert.deepEqual(JSON.parse(texto), { truncated: true, op: 'x', count: 7 });
    assert.deepEqual(JSON.parse(AuditLog.serializeDetail('w'.repeat(3000), 'outra.acao')), { truncated: true });
  });
});
