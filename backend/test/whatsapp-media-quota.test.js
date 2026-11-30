import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cabeNaCota, comVagaDeDownload, quotaBytes, resetarCotaDeMidia } from '../src/utils/wa/mediaQuota.js';

describe('cota de mídia recebida', () => {
  it('quotaBytes: padrão 5 GB, env e 0 = sem cota', () => {
    assert.equal(quotaBytes({}), 5120 * 1024 * 1024);
    assert.equal(quotaBytes({ WA_MEDIA_QUOTA_MB: '10' }), 10 * 1024 * 1024);
    assert.equal(quotaBytes({ WA_MEDIA_QUOTA_MB: '0' }), 0);
    assert.equal(quotaBytes({ WA_MEDIA_QUOTA_MB: 'lixo' }), 5120 * 1024 * 1024);
  });

  it('conta o que já está na pasta e o que foi aceito desde a última medição', async () => {
    resetarCotaDeMidia();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-quota-'));
    try {
      await fs.mkdir(path.join(dir, '5'));
      await fs.writeFile(path.join(dir, '5', 'a.bin'), Buffer.alloc(600));
      assert.equal(await cabeNaCota(dir, 300, { limite: 1000 }), true);
      assert.equal(await cabeNaCota(dir, 200, { limite: 1000 }), false);
      assert.equal(await cabeNaCota(dir, 100, { limite: 1000 }), true);
      assert.equal(await cabeNaCota(dir, 10 ** 9, { limite: 0 }), true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('limita os downloads simultâneos e libera a fila', async () => {
    let ativos = 0;
    let pico = 0;
    const tarefa = async () => {
      ativos += 1;
      pico = Math.max(pico, ativos);
      await new Promise((r) => setTimeout(r, 15));
      ativos -= 1;
      return 1;
    };
    const res = await Promise.all(Array.from({ length: 10 }, () => comVagaDeDownload(tarefa, 3)));
    assert.equal(res.length, 10);
    assert.equal(pico, 3);
  });
});
