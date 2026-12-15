import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * O arquivo de backup vem de um bucket, e a chave pública que o sela não o
 * autentica: quem a tem e escreve no bucket forja um. Aqui as duas defesas
 * baratas do restore:
 *
 * - o manifesto não aponta para fora da pasta extraída (`..`, caminho absoluto,
 *   link simbólico);
 * - o cliente `mysql` que lê o `database.sql` roda sem comandos de cliente
 *   (`\!`, `system`, `source`), e um cliente que não sabe o flag falha em vez
 *   de rodar sem a proteção.
 */
const {
  RestoreError, verifyManifest, mysqlClientArgs, explainMysqlClientFailure
} = await import('../src/services/backup/backupRestore.js');

const sha = (texto) => crypto.createHash('sha256').update(texto).digest('hex');

function pastaComManifesto(files, extras = () => {}) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'skygp-restore-hard-'));
  const dir = path.join(raiz, 'backup');
  fs.mkdirSync(dir);
  extras(raiz, dir);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ client: 'better-sqlite3', files }));
  return { raiz, dir };
}

describe('o manifesto confinado à pasta extraída', () => {
  it('confere um arquivo comum e um em subpasta', async () => {
    const { dir } = pastaComManifesto({ 'a.txt': { sha256: sha('a') }, 'sub/b.txt': { sha256: sha('b') } }, (_r, d) => {
      fs.writeFileSync(path.join(d, 'a.txt'), 'a');
      fs.mkdirSync(path.join(d, 'sub'));
      fs.writeFileSync(path.join(d, 'sub', 'b.txt'), 'b');
    });
    const { files } = await verifyManifest(dir);
    assert.deepEqual(files.sort(), ['a.txt', 'sub/b.txt']);
  });

  it('recusa `..`, mesmo quando o arquivo de fora existe e o sha confere', async () => {
    const { dir } = pastaComManifesto({ '../fora.txt': { sha256: sha('fora') } }, (r) => {
      fs.writeFileSync(path.join(r, 'fora.txt'), 'fora');
    });
    await assert.rejects(verifyManifest(dir), (erro) => erro instanceof RestoreError && erro.code === 'unsafe_path');
  });

  it('recusa caminho absoluto, `a/../../x`, nome vazio, NUL e unidade de Windows', async () => {
    for (const nome of [path.resolve(os.tmpdir()), '/etc/hostname', 'a/../../x', '', 'a\0b', 'C:\\Windows\\win.ini', '..\\fora']) {
      const { dir } = pastaComManifesto({ [nome]: { sha256: sha('x') } });
      await assert.rejects(verifyManifest(dir), (erro) => erro.code === 'unsafe_path', JSON.stringify(nome));
    }
  });

  it('recusa link simbólico que sai da pasta', async () => {
    const { dir } = pastaComManifesto({ 'elo.txt': { sha256: sha('segredo') } }, (r, d) => {
      fs.writeFileSync(path.join(r, 'segredo.txt'), 'segredo');
      fs.symlinkSync(path.join(r, 'segredo.txt'), path.join(d, 'elo.txt'));
    });
    await assert.rejects(verifyManifest(dir), (erro) => erro.code === 'unsafe_path');
  });
});

describe('o cliente mysql do restore', () => {
  const args = mysqlClientArgs({ cred: '/tmp/x/my.cnf', target: { host: 'h', port: 3306, user: 'u' }, nome: 'skygp_restore_ab' });

  it('roda em modo binário: sem `\\!`, `system` nem `source` vindos do arquivo', () => {
    assert.ok(args.includes('--binary-mode'));
    assert.equal(args.at(-1), 'skygp_restore_ab');
    assert.ok(args[0].startsWith('--defaults-extra-file='), 'o arquivo de opções vem primeiro, como o mysql exige');
  });

  it('um cliente que não conhece o flag falha com uma mensagem clara, e não segue sem a proteção', () => {
    const erro = explainMysqlClientFailure(new RestoreError("mysql exited with 7: mysql: unknown option '--binary-mode'"));
    assert.equal(erro.code, 'mysql_client_unsupported');
    assert.match(erro.message, /--binary-mode/);
    const outro = new RestoreError('mysql exited with 1: ERROR 1045 Access denied');
    assert.equal(explainMysqlClientFailure(outro), outro, 'outro erro passa como está');
  });
});
