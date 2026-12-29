import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startTestServers, stopTestServers } from './helpers/harness.js';

const { DATA_DIR } = await import('../src/config/paths.js');
const { createLocalBackup, DATA_FOLDERS } = await import('../src/services/backup/localBackup.js');
const { verifyManifest } = await import('../src/services/backup/backupRestore.js');
const { extractTar } = await import('../src/services/backup/tarArchive.js');

/**
 * O backup feito pelo painel leva as pastas de arquivos que o banco referencia.
 * Só no SQLite: o que está em jogo são os arquivos, e o dump dos outros bancos
 * depende de ferramentas da máquina.
 */
const soSqlite = (process.env.TEST_DB_CLIENT || 'sqlite3') === 'sqlite3';
const BYTES = Buffer.from([0, 255, 1, 2, 3, 250]);
let saida;

before(async () => {
  await startTestServers();
  saida = fs.mkdtempSync(path.join(os.tmpdir(), 'skygp-pastas-'));
  for (const { name } of DATA_FOLDERS) {
    fs.mkdirSync(path.join(DATA_DIR, name, 't1'), { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, name, 't1', 'arquivo'), BYTES);
  }
});
after(async () => {
  fs.rmSync(saida, { recursive: true, force: true });
  await stopTestServers();
});

describe('as pastas de arquivos no backup', { skip: !soSqlite }, () => {
  it('cobre anexos de conversa, comprovantes e documentos de cadastro', () => {
    assert.deepEqual(DATA_FOLDERS.map((f) => f.name).sort(),
      ['messenger-media', 'payment-proofs', 'referral-attachments', 'wa-media']);
  });

  it('entram no manifesto, conferem e voltam byte a byte', async () => {
    const destino = path.join(saida, 'completo');
    const manifest = await createLocalBackup({ destino });
    const { files } = await verifyManifest(destino);
    const volta = path.join(saida, 'volta');
    for (const { name } of DATA_FOLDERS) {
      assert.ok(manifest.files[`${name}.tar.gz`], `${name} fora do manifesto`);
      assert.ok(files.includes(`${name}.tar.gz`));
      const tar = fs.createReadStream(path.join(destino, `${name}.tar.gz`)).pipe(zlib.createGunzip());
      await extractTar(tar, volta);
      assert.deepEqual(fs.readFileSync(path.join(volta, name, 't1', 'arquivo')), BYTES);
    }
  });

  it('sem os anexos, comprovantes e documentos continuam indo', async () => {
    const manifest = await createLocalBackup({ destino: path.join(saida, 'sem-anexos'), includeMedia: false });
    assert.deepEqual(Object.keys(manifest.files).filter((n) => n.endsWith('.tar.gz')).sort(),
      ['payment-proofs.tar.gz', 'referral-attachments.tar.gz']);
  });
});
