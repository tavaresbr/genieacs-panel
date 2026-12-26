import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * O túnel WireGuard do painel: o instalador (`deploy/install-wireguard.sh`) e o
 * serviço que aplica a lista de RBs (`deploy/skygenpanel-wireguard-sync`).
 *
 * O ponto central é o segundo: é root lendo um arquivo que o painel — um
 * processo SEM privilégio — escreve. Os testes dele tratam `panel/peers` como
 * hostil: linha malformada, injeção de configuração, link simbólico, arquivo
 * gigante. O que chega ao `wg syncconf` tem que ser só o que passou na
 * conferência, montado pelo script, e nunca uma linha copiada.
 *
 * Nada aqui é root de verdade, instala WireGuard ou mexe na rede: `wg`,
 * `wg-quick`, `systemctl`, `iptables`, `apt-get` e companhia são binários
 * falsos num PATH próprio, que anotam o argv e fingem; os caminhos do sistema
 * (`/etc/wireguard`, `/etc/systemd/system`, sbin) apontam para um diretório
 * temporário pelas variáveis `SKYGP_WG_*`. O que NÃO é provado aqui: que um
 * túnel sobe de verdade e que as regras de iptables fazem o que dizem.
 */

const RAIZ = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INSTALADOR = path.join(RAIZ, '..', 'deploy', 'install-wireguard.sh');
const SYNC = path.join(RAIZ, '..', 'deploy', 'skygenpanel-wireguard-sync');

/** Ver `install-agent-script.test.js`: o `rm` de proteção entraria em laço. */
const PATH_REAL = String(process.env.PATH)
  .split(':')
  .filter((dir) => dir && !dir.includes('/rm-guard/'))
  .join(':');

const CHAVE_RE = /^[A-Za-z0-9+/]{43}=$/;
/** Uma chave pública de mentira, no formato certo: 43 caracteres base64 + `=`. */
const chave = (letra) => `${letra.repeat(43)}=`;

let base;
let stubs;
let registro;
let raiz;
let dataDir;
let runDir;

/**
 * O invólucro: um arquivo só, com um link com o nome de cada executável. Os
 * que mexeriam no sistema fingem; os demais anotam o argv e chamam o
 * verdadeiro.
 */
const INVOLUCRO = `#!/bin/bash
nome="\${0##*/}"
printf '%s\\n' "\$nome \$*" >>"\$STUB_LOG"
case "\$nome" in
  wg)
    case "\$1" in
      genkey) head -c 32 /dev/urandom | base64 ;;
      pubkey)
        # Determinística: a mesma privada dá sempre a mesma pública.
        entrada="\$(cat)"
        printf '%s=\\n' "\$(printf '%s' "\$entrada" | sha256sum | cut -c1-43)"
        ;;
      show)
        [ "\${STUB_WG_DOWN:-0}" = 1 ] && exit 1
        if [ "\$3" = latest-handshakes ]; then
          [ -f "\$STUB_DIR/handshakes" ] && cat "\$STUB_DIR/handshakes"
        fi
        exit 0
        ;;
      syncconf)
        /bin/cp "\$3" "\$STUB_DIR/syncconf.conf"
        stat -c '%a %n' "\$3" >"\$STUB_DIR/syncconf.stat"
        ;;
    esac
    exit 0
    ;;
  wg-quick)
    if [ "\$1" = strip ]; then
      [ -f "\$SKYGP_WG_ETC_DIR/\$2.conf" ] || exit 1
      if [ "\${STUB_STRIP_SEM_CHAVE:-0}" = 1 ]; then
        grep -v -E '^(#|Address|PostUp|PostDown|SaveConfig|PrivateKey)' "\$SKYGP_WG_ETC_DIR/\$2.conf"
      else
        grep -v -E '^(#|Address|PostUp|PostDown|SaveConfig)' "\$SKYGP_WG_ETC_DIR/\$2.conf"
      fi
    fi
    exit 0
    ;;
  systemctl)
    if [ "\$1" = is-active ]; then
      [ "\${STUB_WG_ACTIVE:-0}" = 1 ] && exit 0
      exit 3
    fi
    exit 0
    ;;
  ufw)
    if [ "\$1" = status ]; then
      [ "\${STUB_UFW:-0}" = 1 ] && echo "Status: active" || echo "Status: inactive"
    fi
    exit 0
    ;;
  firewall-cmd)
    [ "\${STUB_FIREWALLD:-0}" = 1 ] && exit 0
    exit 1
    ;;
  id)
    [ -n "\${STUB_ID:-}" ] || exit 1
    echo "\$STUB_ID"
    exit 0
    ;;
  iptables|apt-get|dnf|yum|apk|modprobe|chown|chgrp) exit 0 ;;
  install)
    modo=""; dir=0; args=()
    while [ "\$#" -gt 0 ]; do
      case "\$1" in
        -d) dir=1 ;;
        -m) modo="\$2"; shift ;;
        -o|-g) shift ;;
        *) args+=("\$1") ;;
      esac
      shift
    done
    if [ "\$dir" = 1 ]; then
      for d in "\${args[@]}"; do
        /bin/mkdir -p "\$d"
        [ -n "\$modo" ] && /bin/chmod "\$modo" "\$d"
      done
    else
      /bin/cp "\${args[0]}" "\${args[1]}"
      [ -n "\$modo" ] && /bin/chmod "\$modo" "\${args[1]}"
    fi
    exit 0
    ;;
esac
IFS=: read -r -a dirs <<<"\$REAL_PATH"
for d in "\${dirs[@]}"; do
  [ -x "\$d/\$nome" ] && [ ! -d "\$d/\$nome" ] && exec "\$d/\$nome" "\$@"
done
printf 'invólucro: %s não existe no PATH real\\n' "\$nome" >&2
exit 127
`;

const FALSOS = [
  'wg', 'wg-quick', 'systemctl', 'iptables', 'apt-get', 'modprobe', 'ufw', 'firewall-cmd',
  'id', 'chown', 'chgrp', 'install'
];

before(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'skygp-wg-'));
  stubs = path.join(base, 'bin');
  registro = path.join(base, 'argv.log');
  fs.mkdirSync(stubs);
  const involucro = path.join(base, 'involucro');
  fs.writeFileSync(involucro, INVOLUCRO, { mode: 0o755 });

  for (const dir of PATH_REAL.split(':').filter(Boolean)) {
    let nomes = [];
    try { nomes = fs.readdirSync(dir); } catch { continue; }
    for (const nome of nomes) {
      if (!/^[\w.+-]+$/.test(nome) || fs.existsSync(path.join(stubs, nome))) continue;
      fs.symlinkSync(involucro, path.join(stubs, nome));
    }
  }
  for (const nome of FALSOS) {
    if (!fs.existsSync(path.join(stubs, nome))) fs.symlinkSync(involucro, path.join(stubs, nome));
  }

  raiz = path.join(base, 'raiz');
  fs.mkdirSync(path.join(raiz, 'etc', 'systemd', 'system'), { recursive: true });
  fs.mkdirSync(path.join(raiz, 'usr', 'local', 'sbin'), { recursive: true });
  fs.mkdirSync(path.join(base, 'tmp'));
  fs.mkdirSync(path.join(base, 'stub'));
  runDir = path.join(base, 'run');
  fs.mkdirSync(runDir);
  // O caminho verdadeiro: o instalador recusa um data-dir que seja link, e o
  // diretório temporário do sistema às vezes é um (macOS, alguns CIs).
  dataDir = path.join(fs.realpathSync(base), 'dados');
  fs.mkdirSync(dataDir);
});

after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const caminhos = (dados = dataDir) => ({
  etc: path.join(raiz, 'etc', 'wireguard'),
  chave: path.join(raiz, 'etc', 'wireguard', 'wg-tr69.key'),
  conf: path.join(raiz, 'etc', 'wireguard', 'wg-tr69.conf'),
  systemd: path.join(raiz, 'etc', 'systemd', 'system'),
  sbin: path.join(raiz, 'usr', 'local', 'sbin'),
  syncBin: path.join(raiz, 'usr', 'local', 'sbin', 'skygenpanel-wireguard-sync'),
  envFile: path.join(raiz, 'etc', 'skygenpanel-wireguard.env'),
  wg: path.join(dados, 'wireguard'),
  serverJson: path.join(dados, 'wireguard', 'server.json'),
  panel: path.join(dados, 'wireguard', 'panel'),
  peers: path.join(dados, 'wireguard', 'panel', 'peers'),
  status: path.join(dados, 'wireguard', 'status'),
  syncConf: path.join(base, 'stub', 'syncconf.conf'),
  syncStat: path.join(base, 'stub', 'syncconf.stat'),
  handshakes: path.join(base, 'stub', 'handshakes')
});

function ambiente(env) {
  const c = caminhos();
  return {
    PATH: stubs,
    REAL_PATH: PATH_REAL,
    STUB_LOG: registro,
    STUB_DIR: path.join(base, 'stub'),
    TMPDIR: path.join(base, 'tmp'),
    SKYGP_WG_ETC_DIR: c.etc,
    SKYGP_WG_SYSTEMD_DIR: c.systemd,
    SKYGP_WG_SBIN_DIR: c.sbin,
    SKYGP_WG_ENV_FILE: c.envFile,
    ...env
  };
}

/**
 * Roda um dos scripts: `source` sem chamar `main`, troca do que exige root de
 * verdade, e `main` com os argumentos do teste. `ROOT_UID` vira o usuário do
 * teste porque o `chown` é falso — os arquivos "de root" são de quem roda.
 */
/**
 * O programa de shell vai num ARQUIVO, e não em `bash -c`: com `-c`, os
 * argumentos (caminhos temporários do teste) entram na mesma linha de comando
 * que o shell interpreta. Com o arquivo, são só `$1`, `$2`…
 */
function programaEmArquivo(nome, programa) {
  const arquivo = path.join(base, nome);
  fs.writeFileSync(arquivo, `${programa}\n`, { mode: 0o700 });
  return arquivo;
}

function executar(script, args, env) {
  const programa = [
    'set -euo pipefail',
    'source "$1"; shift',
    'ROOT_UID="$TESTE_ROOT_UID"',
    'require_root() { :; }',
    'require_systemd() { :; }',
    'if [ -n "${TESTE_SEM_FERRAMENTAS:-}" ]; then tools_present() { return 1; }; fi',
    'main "$@"'
  ].join('\n');
  const r = spawnSync('/bin/bash', [programaEmArquivo('executar.sh', programa), script, ...args], {
    encoding: 'utf8',
    // O uid vai pelo ambiente: o texto do programa é constante.
    env: { ...ambiente(env), TESTE_ROOT_UID: String(process.getuid()) }
  });
  return { status: r.status, saida: `${r.stdout}${r.stderr}` };
}

const instalar = (args = [], env = {}) =>
  executar(INSTALADOR, ['--data-dir', dataDir, '--panel-user', '1000', ...args], {
    SKYGP_WG_SOURCE_ONLY: '1',
    ...env
  });

const sincronizar = (env = {}) =>
  executar(SYNC, [], {
    SKYGP_WG_SYNC_SOURCE_ONLY: '1',
    SKYGP_WG_DATA_DIR: dataDir,
    SKYGP_WG_RUN_DIR: runDir,
    ...env
  });

const argvs = () => (fs.existsSync(registro) ? fs.readFileSync(registro, 'utf8') : '');
const limparRegistro = () => fs.rmSync(registro, { force: true });
const modo = (arquivo) => fs.statSync(arquivo).mode & 0o777;

function limparTudo() {
  fs.rmSync(raiz, { recursive: true, force: true });
  fs.mkdirSync(path.join(raiz, 'etc', 'systemd', 'system'), { recursive: true });
  fs.mkdirSync(path.join(raiz, 'usr', 'local', 'sbin'), { recursive: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir);
  fs.rmSync(path.join(base, 'stub'), { recursive: true, force: true });
  fs.mkdirSync(path.join(base, 'stub'));
  limparRegistro();
}

describe('o instalador: o que ele recusa', () => {
  beforeEach(limparTudo);

  const nadaFeito = () => {
    const c = caminhos();
    assert.ok(!fs.existsSync(c.chave), 'nenhuma chave devia ter sido gerada');
    assert.ok(!fs.existsSync(c.wg), 'a pasta de dados não devia ter sido tocada');
    assert.doesNotMatch(argvs(), /^(wg|systemctl|iptables|apt-get) /m);
  };

  it('para sem --endpoint na primeira vez', () => {
    const r = instalar([]);
    assert.notEqual(r.status, 0);
    assert.match(r.saida, /Falta --endpoint/);
    nadaFeito();
  });

  for (const endpoint of [
    'https://painel.exemplo.test', 'painel.exemplo.test:51820', 'painel exemplo', 'painel/x',
    'a;reboot', '$(reboot)', '-painel.test', 'painel.test.', 'pai..nel', 'ç.test', 'a'.repeat(254),
    'painel-.exemplo.test', '203.0.113.999', '203.0.113', `${'a'.repeat(64)}.test`
  ]) {
    it(`recusa o endpoint ${JSON.stringify(endpoint.slice(0, 40))}`, () => {
      const r = instalar(['--endpoint', endpoint]);
      assert.notEqual(r.status, 0);
      assert.match(r.saida, /Endpoint inválido/);
      nadaFeito();
    });
  }

  for (const porta of ['0', '65536', '-1', 'abc', '51820x', '051820', '5 1820', '99999999999999999999']) {
    it(`recusa a porta ${JSON.stringify(porta)}`, () => {
      const r = instalar(['--endpoint', 'painel.exemplo.test', '--port', porta]);
      assert.notEqual(r.status, 0);
      assert.match(r.saida, /Porta inválida/);
      nadaFeito();
    });
  }

  for (const subnet of [
    '10.213.0.0', '10.213.0.0/15', '10.213.0.0/29', '10.213.0.0/8', '10.213.0.1/16', '10.213.0.0/016',
    '10.256.0.0/16', '10.213.0/16', '8.8.0.0/16', 'fd00::/64', '10.213.0.0/16;x', '010.213.0.0/16'
  ]) {
    it(`recusa a sub-rede ${JSON.stringify(subnet)}`, () => {
      const r = instalar(['--endpoint', 'painel.exemplo.test', '--subnet', subnet]);
      assert.notEqual(r.status, 0);
      assert.match(r.saida, /Sub-rede inválida/);
      nadaFeito();
    });
  }

  it('recusa data-dir com caracteres que mudariam a unidade do systemd', () => {
    for (const dir of ['relativo/dir', '/var/lib/sky gen', '/var/lib/%i', '/var/lib/a/../b']) {
      const r = executar(INSTALADOR, ['--endpoint', 'painel.exemplo.test', '--data-dir', dir, '--panel-user', '1000'], {
        SKYGP_WG_SOURCE_ONLY: '1'
      });
      assert.notEqual(r.status, 0, dir);
      assert.match(r.saida, /Pasta de dados inválida/, dir);
    }
  });

  it('recusa data-dir que não existe, --panel-user root e opção desconhecida', () => {
    let r = executar(INSTALADOR, ['--endpoint', 'p.test', '--data-dir', path.join(dataDir, 'nao-existe'), '--panel-user', '1000'], {
      SKYGP_WG_SOURCE_ONLY: '1'
    });
    assert.notEqual(r.status, 0);
    assert.match(r.saida, /não existe/);

    r = executar(INSTALADOR, ['--endpoint', 'p.test', '--data-dir', dataDir, '--panel-user', '0'], { SKYGP_WG_SOURCE_ONLY: '1' });
    assert.notEqual(r.status, 0);
    assert.match(r.saida, /não roda como root/);

    r = instalar(['--endpoint', 'p.test', '--trocar-chave']);
    assert.notEqual(r.status, 0);
    assert.match(r.saida, /Opção desconhecida/);

    r = instalar(['--endpoint', 'p.test', '--purge']);
    assert.notEqual(r.status, 0);
    assert.match(r.saida, /--purge só vale junto com --uninstall/);
    nadaFeito();
  });

  it('recusa quando wireguard/ é um link ou não é de root', () => {
    const c = caminhos();
    const alvo = path.join(base, 'alvo-do-link');
    fs.mkdirSync(alvo, { recursive: true });
    fs.symlinkSync(alvo, c.wg);
    const r = instalar(['--endpoint', 'painel.exemplo.test']);
    assert.notEqual(r.status, 0);
    assert.match(r.saida, /link simbólico/);
    assert.deepEqual(fs.readdirSync(alvo), [], 'nada foi escrito através do link');
    // E a interface não foi tocada: a recusa vem antes de escrever a conf.
    assert.ok(!fs.existsSync(c.conf));
  });

  it('sem root de verdade, para antes de tudo', () => {
    if (process.getuid() === 0) return; // como root não há o que recusar
    const r = spawnSync('/bin/bash', [INSTALADOR, '--endpoint', 'painel.exemplo.test'], {
      encoding: 'utf8',
      env: ambiente({})
    });
    assert.notEqual(r.status, 0);
    assert.match(`${r.stdout}${r.stderr}`, /É preciso ser root/);
  });

  it('--help mostra as opções e não faz nada', () => {
    const r = instalar(['--help']);
    assert.equal(r.status, 0, r.saida);
    for (const opcao of ['--endpoint', '--port', '--subnet', '--data-dir', '--panel-user', '--uninstall', '--purge']) {
      assert.ok(r.saida.includes(opcao), opcao);
    }
    nadaFeito();
  });
});

describe('o instalador, rodando', () => {
  let privada;
  let publica;
  let primeiraSaida;

  before(() => {
    limparTudo();
    const r = instalar(['--endpoint', 'painel.exemplo.test']);
    assert.equal(r.status, 0, r.saida);
    primeiraSaida = r.saida;
    privada = fs.readFileSync(caminhos().chave, 'utf8').trim();
    publica = JSON.parse(fs.readFileSync(caminhos().serverJson, 'utf8')).publicKey;
  });

  it('grava server.json no formato do contrato, com o primeiro endereço da sub-rede', () => {
    const c = caminhos();
    const bruto = fs.readFileSync(c.serverJson, 'utf8');
    const json = JSON.parse(bruto);
    assert.deepEqual(Object.keys(json), ['version', 'interface', 'publicKey', 'endpoint', 'port', 'subnet', 'serverAddress']);
    assert.equal(json.version, 1);
    assert.equal(json.interface, 'wg-tr69');
    assert.match(json.publicKey, CHAVE_RE);
    assert.equal(json.publicKey.length, 44);
    assert.equal(json.endpoint, 'painel.exemplo.test');
    assert.strictEqual(json.port, 51820, 'a porta é número, não texto');
    assert.equal(json.subnet, '10.213.0.0/16');
    assert.equal(json.serverAddress, '10.213.0.1');
    assert.equal(modo(c.serverJson), 0o644);
    // A chave PRIVADA não vai para a pasta que o painel lê.
    assert.ok(!bruto.includes(privada));
    assert.notEqual(json.publicKey, privada);
  });

  it('cria a árvore com os modos do contrato, e entrega panel/ ao usuário do painel', () => {
    const c = caminhos();
    assert.equal(modo(c.wg), 0o755);
    assert.equal(modo(c.panel), 0o750);
    assert.equal(modo(c.status), 0o644);
    assert.equal(fs.readFileSync(c.status, 'utf8'), '');
    assert.match(argvs(), new RegExp(`^chown 1000:\\d+ ${c.panel}$`, 'm'));
    // Só panel/ é do painel; nada de `chown -R`.
    assert.doesNotMatch(argvs(), /^chown .*-R/m);
    assert.deepEqual(fs.readdirSync(c.wg).filter((n) => n.startsWith('.')), [], 'sem temporário esquecido');
  });

  it('guarda a chave privada em 0600, e ela não passa por argv nem pela saída', () => {
    const c = caminhos();
    assert.match(privada, CHAVE_RE);
    assert.equal(modo(c.chave), 0o600);
    assert.equal(modo(c.conf), 0o600);
    const log = argvs();
    assert.match(log, /^wg genkey$/m);
    assert.match(log, /^wg pubkey$/m);
    assert.ok(!log.includes(privada), 'a chave privada apareceu no argv de um comando');
    assert.ok(!primeiraSaida.includes(privada), 'a chave privada apareceu na saída');
    assert.deepEqual(fs.readdirSync(c.etc).sort(), ['wg-tr69.conf', 'wg-tr69.key']);
  });

  it('escreve a conf do wg-quick com endereço, porta, chave e SaveConfig = false', () => {
    const conf = fs.readFileSync(caminhos().conf, 'utf8');
    assert.match(conf, /^\[Interface\]$/m);
    assert.match(conf, /^Address = 10\.213\.0\.1\/16$/m);
    assert.match(conf, /^ListenPort = 51820$/m);
    assert.ok(conf.split('\n').includes(`PrivateKey = ${privada}`), 'a conf traz a chave privada gerada');
    assert.match(conf, /^SaveConfig = false$/m);
    assert.doesNotMatch(conf, /^\[Peer\]/m, 'as RBs não ficam na conf: quem aplica é o sync');
  });

  it('a conf traz as regras de isolamento', () => {
    const conf = fs.readFileSync(caminhos().conf, 'utf8');
    const up = conf.split('\n').filter((l) => l.startsWith('PostUp = '));
    const tem = (trecho) => assert.ok(up.some((l) => l.endsWith(`|| ${trecho}`)), `falta a regra: ${trecho}\n${up.join('\n')}`);
    tem('iptables -w 5 -I INPUT 1 -i %i -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT');
    tem('iptables -w 5 -I INPUT 1 -i %i -j DROP');
    tem('iptables -w 5 -I FORWARD 1 -i %i -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT');
    tem('iptables -w 5 -I FORWARD 1 -i %i -j DROP');
    tem('iptables -w 5 -I FORWARD 1 ! -i %i -o %i -j ACCEPT');
    tem('iptables -w 5 -t nat -I POSTROUTING 1 -o %i -j MASQUERADE');
    tem('iptables -w 5 -I INPUT 1 -p udp --dport 51820 -j ACCEPT');
  });

  it('a ordem das regras não deixa uma RB falar com outra', () => {
    // Cada regra entra no topo (`-I … 1`): a ÚLTIMA linha de PostUp é a primeira
    // a ser lida pelo kernel. O DROP do que vem do túnel tem que ficar ACIMA do
    // ACCEPT do que vai para o túnel, e a resposta (ESTABLISHED) acima do DROP.
    const up = fs.readFileSync(caminhos().conf, 'utf8').split('\n').filter((l) => l.startsWith('PostUp = '));
    const posicao = (trecho) => {
      const i = up.findIndex((l) => l.endsWith(trecho));
      assert.notEqual(i, -1, trecho);
      return i;
    };
    for (const cadeia of ['INPUT', 'FORWARD']) {
      const drop = posicao(`-I ${cadeia} 1 -i %i -j DROP`);
      const resposta = posicao(`-I ${cadeia} 1 -i %i -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT`);
      assert.ok(resposta > drop, `${cadeia}: a resposta entra depois do DROP, para ficar acima dele`);
    }
    const saida = posicao('-I FORWARD 1 ! -i %i -o %i -j ACCEPT');
    assert.ok(posicao('-I FORWARD 1 -i %i -j DROP') > saida, 'o DROP fica acima do ACCEPT de saída');
    // E, mesmo fora de ordem, o ACCEPT de saída nunca vale para o que VEIO do túnel.
    assert.ok(!up.some((l) => / -o %i -j ACCEPT$/.test(l) && !l.includes('! -i %i -o %i')));
  });

  it('cada regra de PostUp tem a remoção correspondente em PostDown', () => {
    const linhas = fs.readFileSync(caminhos().conf, 'utf8').split('\n');
    const up = linhas.filter((l) => l.startsWith('PostUp = '));
    const down = linhas.filter((l) => l.startsWith('PostDown = '));
    assert.equal(up.length, 7);
    assert.equal(down.length, up.length);
    for (const linha of up) {
      const m = linha.match(/\|\| (iptables -w 5(?: -t nat)?) -I (\w+) 1 (.+)$/);
      assert.ok(m, linha);
      const esperado = `PostDown = ${m[1]} -D ${m[2]} ${m[3]} 2>/dev/null || true`;
      assert.ok(down.includes(esperado), `falta: ${esperado}`);
      // E a regra só entra se ainda não estiver lá.
      assert.ok(linha.startsWith(`PostUp = ${m[1]} -C ${m[2]} ${m[3]} 2>/dev/null || `), linha);
    }
  });

  it('instala o sync, o arquivo de ambiente (sem segredo) e as três unidades', () => {
    const c = caminhos();
    assert.equal(fs.readFileSync(c.syncBin, 'utf8'), fs.readFileSync(SYNC, 'utf8'));
    assert.equal(modo(c.syncBin), 0o755);

    const env = fs.readFileSync(c.envFile, 'utf8');
    assert.equal(modo(c.envFile), 0o644);
    assert.match(env, new RegExp(`^SKYGP_WG_DATA_DIR=${dataDir}$`, 'm'));
    assert.ok(!env.includes(privada));

    const servico = fs.readFileSync(path.join(c.systemd, 'skygenpanel-wireguard-sync.service'), 'utf8');
    assert.match(servico, /^Type=oneshot$/m);
    assert.match(servico, new RegExp(`^EnvironmentFile=${c.envFile}$`, 'm'));
    assert.match(servico, new RegExp(`^ExecStart=${c.syncBin}$`, 'm'));
    assert.match(servico, /^TimeoutStartSec=30$/m);

    const caminho = fs.readFileSync(path.join(c.systemd, 'skygenpanel-wireguard-sync.path'), 'utf8');
    assert.match(caminho, new RegExp(`^PathChanged=${c.panel}$`, 'm'));
    assert.match(caminho, /^Unit=skygenpanel-wireguard-sync\.service$/m);

    const timer = fs.readFileSync(path.join(c.systemd, 'skygenpanel-wireguard-sync.timer'), 'utf8');
    assert.match(timer, /^OnUnitActiveSec=30s$/m);
    assert.match(timer, /^WantedBy=timers\.target$/m);
    for (const u of ['service', 'path', 'timer']) {
      assert.ok(!fs.readFileSync(path.join(c.systemd, `skygenpanel-wireguard-sync.${u}`), 'utf8').includes(privada));
    }
  });

  it('habilita e sobe a interface, o .path e o .timer', () => {
    const log = argvs();
    assert.match(log, /^systemctl daemon-reload$/m);
    assert.match(log, /^systemctl enable --now wg-quick@wg-tr69$/m);
    assert.match(log, /^systemctl enable --now skygenpanel-wireguard-sync\.path$/m);
    assert.match(log, /^systemctl enable --now skygenpanel-wireguard-sync\.timer$/m);
    assert.match(log, /^systemctl start skygenpanel-wireguard-sync\.service$/m);
    // As ferramentas já existiam: nenhum pacote foi instalado.
    assert.doesNotMatch(log, /^apt-get /m);
    // Sem ufw ativo, nada de `ufw allow`.
    assert.doesNotMatch(log, /^ufw allow/m);
  });

  it('termina com o resumo e o aviso do firewall da nuvem', () => {
    assert.match(primeiraSaida, /Endpoint:\s+painel\.exemplo\.test/);
    assert.match(primeiraSaida, /Porta \(UDP\):\s+51820/);
    assert.ok(primeiraSaida.includes(publica), 'a chave pública aparece no resumo');
    assert.match(primeiraSaida, /AVISO/);
    assert.match(primeiraSaida, /firewall da NUVEM/);
    assert.match(primeiraSaida, /porta de DESTINO 51820/);
  });

  it('rodar de novo mantém a mesma chave, e nem precisa de --endpoint', () => {
    const c = caminhos();
    const confAntes = fs.readFileSync(c.conf, 'utf8');
    limparRegistro();
    // A interface está no ar: se a conf não mudou, ela não pode ser parada.
    const r = instalar([], { STUB_WG_ACTIVE: '1' });
    assert.equal(r.status, 0, r.saida);
    assert.match(r.saida, /Mantendo a chave/);
    assert.equal(fs.readFileSync(c.chave, 'utf8').trim(), privada);
    assert.equal(JSON.parse(fs.readFileSync(c.serverJson, 'utf8')).publicKey, publica);
    assert.equal(JSON.parse(fs.readFileSync(c.serverJson, 'utf8')).endpoint, 'painel.exemplo.test');
    assert.equal(fs.readFileSync(c.conf, 'utf8'), confAntes);
    const log = argvs();
    assert.doesNotMatch(log, /^wg genkey/m, 'a chave não é gerada de novo');
    assert.doesNotMatch(log, /^systemctl (stop|restart) wg-quick/m, 'a interface não é derrubada');
    assert.ok(!log.includes(privada));
  });

  it('mudar a porta reinicia a interface (para antes de trocar a conf) e mantém a chave', () => {
    const c = caminhos();
    limparRegistro();
    const r = instalar(['--port', '51999', '--endpoint', '203.0.113.7'], { STUB_WG_ACTIVE: '1', STUB_UFW: '1' });
    assert.equal(r.status, 0, r.saida);
    const log = argvs();
    const parar = log.indexOf('systemctl stop wg-quick@wg-tr69');
    const subir = log.indexOf('systemctl enable --now wg-quick@wg-tr69');
    assert.ok(parar !== -1 && subir > parar, log);
    const json = JSON.parse(fs.readFileSync(c.serverJson, 'utf8'));
    assert.strictEqual(json.port, 51999);
    assert.equal(json.endpoint, '203.0.113.7');
    assert.equal(json.publicKey, publica);
    assert.equal(fs.readFileSync(c.chave, 'utf8').trim(), privada);
    assert.match(fs.readFileSync(c.conf, 'utf8'), /^ListenPort = 51999$/m);
    assert.match(fs.readFileSync(c.conf, 'utf8'), /--dport 51999 -j ACCEPT/);
    // ufw ativo: a porta é aberta nele, antes de a interface subir.
    const ufw = log.indexOf('ufw allow 51999/udp');
    assert.ok(ufw !== -1 && ufw < subir, log);
    assert.match(r.saida, /porta de DESTINO 51999/);
  });

  it('outra sub-rede: o servidor fica com o primeiro endereço dela', () => {
    const r = instalar(['--subnet', '172.20.5.64/26']);
    assert.equal(r.status, 0, r.saida);
    const json = JSON.parse(fs.readFileSync(caminhos().serverJson, 'utf8'));
    assert.equal(json.subnet, '172.20.5.64/26');
    assert.equal(json.serverAddress, '172.20.5.65');
    assert.match(fs.readFileSync(caminhos().conf, 'utf8'), /^Address = 172\.20\.5\.65\/26$/m);
    assert.match(r.saida, /A sub-rede mudou/);
    assert.equal(json.publicKey, publica);
  });

  it('--uninstall para e remove tudo, mas preserva a chave', () => {
    const c = caminhos();
    fs.writeFileSync(c.peers, `${chave('A')} 172.20.5.70\n`);
    limparRegistro();
    // Sem --data-dir: o caminho vem do arquivo de ambiente da instalação.
    const r = executar(INSTALADOR, ['--uninstall'], { SKYGP_WG_SOURCE_ONLY: '1' });
    assert.equal(r.status, 0, r.saida);
    const log = argvs();
    assert.match(log, /^systemctl disable --now wg-quick@wg-tr69$/m);
    assert.match(log, /^systemctl disable --now skygenpanel-wireguard-sync\.timer skygenpanel-wireguard-sync\.path$/m);
    for (const u of ['service', 'path', 'timer']) {
      assert.ok(!fs.existsSync(path.join(c.systemd, `skygenpanel-wireguard-sync.${u}`)), u);
    }
    assert.ok(!fs.existsSync(c.syncBin));
    assert.ok(!fs.existsSync(c.envFile));
    assert.ok(!fs.existsSync(c.conf));
    assert.ok(!fs.existsSync(c.serverJson));
    assert.ok(!fs.existsSync(c.status));
    // A chave fica, e a lista do painel também.
    assert.equal(fs.readFileSync(c.chave, 'utf8').trim(), privada);
    assert.ok(fs.existsSync(c.peers));
  });

  it('reinstalar depois do --uninstall volta com a MESMA chave pública', () => {
    const r = instalar(['--endpoint', 'painel.exemplo.test']);
    assert.equal(r.status, 0, r.saida);
    assert.equal(JSON.parse(fs.readFileSync(caminhos().serverJson, 'utf8')).publicKey, publica);
  });

  it('--uninstall --purge apaga também a chave e a pasta wireguard/', () => {
    const c = caminhos();
    const r = executar(INSTALADOR, ['--uninstall', '--purge', '--data-dir', dataDir], { SKYGP_WG_SOURCE_ONLY: '1' });
    assert.equal(r.status, 0, r.saida);
    assert.ok(!fs.existsSync(c.chave));
    assert.ok(!fs.existsSync(c.wg));
    assert.ok(fs.existsSync(dataDir), 'a pasta de dados do painel fica');
  });

  it('sem as ferramentas, instala wireguard-tools e iptables pelo gerenciador que existir', () => {
    limparTudo();
    const r = instalar(['--endpoint', 'painel.exemplo.test'], { TESTE_SEM_FERRAMENTAS: '1' });
    assert.equal(r.status, 0, r.saida);
    assert.match(argvs(), /^apt-get install -y --no-install-recommends wireguard-tools iptables$/m);
  });

  it('--panel-user aceita nome, e usa o uid e o grupo dele', () => {
    limparTudo();
    const r = executar(INSTALADOR, ['--endpoint', 'p.exemplo.test', '--data-dir', dataDir, '--panel-user', 'skygenpanel'], {
      SKYGP_WG_SOURCE_ONLY: '1',
      STUB_ID: '987'
    });
    assert.equal(r.status, 0, r.saida);
    assert.match(argvs(), new RegExp(`^chown 987:987 ${caminhos().panel}$`, 'm'));

    limparTudo();
    const inexistente = executar(INSTALADOR, ['--endpoint', 'p.exemplo.test', '--data-dir', dataDir, '--panel-user', 'ninguem'], {
      SKYGP_WG_SOURCE_ONLY: '1'
    });
    assert.notEqual(inexistente.status, 0);
    assert.match(inexistente.saida, /não existe nesta máquina/);
  });
});

describe('o sync: root lendo o arquivo do painel', () => {
  let privada;

  const peersAplicados = () => {
    const conf = fs.readFileSync(caminhos().syncConf, 'utf8');
    const peers = [];
    const re = /\[Peer\]\nPublicKey = (\S+)\nAllowedIPs = (\S+)\n/g;
    let m;
    while ((m = re.exec(conf)) !== null) peers.push(`${m[1]} ${m[2]}`);
    return { conf, peers };
  };
  const aplicou = () => fs.existsSync(caminhos().syncConf);

  before(() => {
    limparTudo();
    const r = instalar(['--endpoint', 'painel.exemplo.test']);
    assert.equal(r.status, 0, r.saida);
    privada = fs.readFileSync(caminhos().chave, 'utf8').trim();
  });

  beforeEach(() => {
    const c = caminhos();
    fs.rmSync(c.peers, { recursive: true, force: true });
    fs.rmSync(c.syncConf, { force: true });
    fs.rmSync(c.syncStat, { force: true });
    fs.rmSync(c.handshakes, { force: true });
    limparRegistro();
  });

  it('aplica as linhas válidas: base do wg-quick strip + um [Peer] por RB', () => {
    const c = caminhos();
    fs.writeFileSync(c.peers, [
      '# RBs do túnel (gerado pelo painel)',
      '',
      `${chave('A')} 10.213.0.2`,
      `${chave('B')} 10.213.255.254`,
      `${'aB3+/'.repeat(8)}xyz= 10.213.7.9`,
      ''
    ].join('\n'));
    const r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    const { conf, peers } = peersAplicados();
    assert.deepEqual(peers, [
      `${chave('A')} 10.213.0.2/32`,
      `${chave('B')} 10.213.255.254/32`,
      `${'aB3+/'.repeat(8)}xyz= 10.213.7.9/32`
    ]);
    // A base traz a chave e a porta do servidor: sem elas o syncconf as apagaria.
    assert.match(conf, /^\[Interface\]$/m);
    assert.match(conf, /^ListenPort = 51820$/m);
    assert.ok(conf.includes(`PrivateKey = ${privada}`));
    assert.doesNotMatch(conf, /^(Address|PostUp|PostDown|SaveConfig)/m);
    assert.match(argvs(), /^wg-quick strip wg-tr69$/m);
    assert.match(argvs(), /^wg syncconf wg-tr69 \S+$/m);
    assert.equal(r.saida.includes('ignorada'), false, 'comentário e linha vazia não são erro');
  });

  it('o temporário com a chave é 0600, fica num diretório de root e some no fim', () => {
    fs.writeFileSync(caminhos().peers, `${chave('A')} 10.213.0.2\n`);
    const r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    const [modoDoArquivo, arquivo] = fs.readFileSync(caminhos().syncStat, 'utf8').trim().split(' ');
    assert.equal(modoDoArquivo, '600');
    assert.ok(arquivo.startsWith(`${runDir}/skygenpanel-wireguard.`), arquivo);
    assert.ok(!arquivo.startsWith(dataDir), 'nunca dentro da pasta do painel');
    assert.deepEqual(fs.readdirSync(runDir), [], 'o temporário foi apagado');
    assert.ok(!argvs().includes(privada), 'a chave privada apareceu no argv de um comando');
    assert.ok(!r.saida.includes(privada));
  });

  it('ignora tudo que não é exatamente `<chave> <ip>` da sub-rede — inclusive injeção', () => {
    const c = caminhos();
    fs.writeFileSync(c.peers, [
      `${chave('A')} 10.213.0.5`,                    // 1  válida
      'Endpoint = 198.51.100.9:51820',               // 2  injeção: a "segunda linha" de um peer
      `${chave('B')} 10.213.0.6; reboot`,            // 3  ponto e vírgula
      `${chave('C')}  10.213.0.7`,                   // 4  dois espaços
      `${chave('D')} 10.213.0.8 `,                   // 5  espaço no fim
      ` ${chave('E')} 10.213.0.9`,                   // 6  espaço no começo
      `${chave('F')}\t10.213.0.10`,                  // 7  tab no lugar do espaço
      `${chave('G')} 10.214.0.1`,                    // 8  fora da sub-rede
      `${chave('H')} 10.213.0.1`,                    // 9  o endereço do servidor
      `${chave('A')} 10.213.0.11`,                   // 10 chave repetida
      `${chave('I')} 10.213.0.5`,                    // 11 IP repetido
      `${chave('J')} 10.213.0.0`,                    // 12 endereço de rede
      `${chave('K')} 10.213.255.255`,                // 13 broadcast
      `${chave('L')} 10.213.0.256`,                  // 14 octeto impossível
      `${chave('M')} 10.213.0.012`,                  // 15 zero à esquerda
      `${'N'.repeat(42)}= 10.213.0.13`,              // 16 chave curta
      `${'O'.repeat(44)} 10.213.0.14`,               // 17 chave sem o "="
      `${'P'.repeat(42)}_= 10.213.0.15`,             // 18 caractere fora do base64
      `${chave('Q')} 10.213.0.16/32`,                // 19 com máscara
      `${chave('R')} 10.213.0.17,0.0.0.0/0`,         // 20 tentativa de alargar AllowedIPs
      `${chave('S')} 10.213.0.18\r`,                 // 21 fim de linha do Windows
      `${chave('T')} fd00::1`,                       // 22 IPv6
      `${chave('U')}`,                               // 23 sem IP
      '[Peer]',                                      // 24 seção crua
      `PublicKey = ${chave('V')}`,                   // 25
      'AllowedIPs = 0.0.0.0/0',                      // 26
      `PostUp = touch ${path.join(base, 'pwned')}`,  // 27
      `${chave('W')} 10.213.0.19 # comentário`,      // 28 comentário no fim
      `${chave('Z')} 10.213.0.20`                    // 29 válida, sem \n no fim do arquivo
    ].join('\n'));

    const r = sincronizar();
    assert.equal(r.status, 0, `linha ruim não aborta\n${r.saida}`);
    const { conf, peers } = peersAplicados();
    assert.deepEqual(peers, [`${chave('A')} 10.213.0.5/32`, `${chave('Z')} 10.213.0.20/32`]);

    // Nada do arquivo do painel foi copiado para a configuração.
    assert.equal((conf.match(/^\[Peer\]$/gm) || []).length, 2);
    assert.equal((conf.match(/^AllowedIPs/gm) || []).length, 2);
    for (const proibido of ['Endpoint', 'reboot', ';', '0.0.0.0/0', 'PostUp', 'pwned', 'fd00', '#', '\r', '\t']) {
      assert.ok(!conf.includes(proibido), `a configuração aplicada contém ${JSON.stringify(proibido)}`);
    }
    assert.ok(!fs.existsSync(path.join(base, 'pwned')));

    // O journal recebe a contagem e os números das linhas, nunca o conteúdo.
    assert.match(r.saida, /27 linha\(s\) de panel\/peers ignorada\(s\)/);
    assert.match(r.saida, /Primeiras: 2 3 4 5 6 7 8 9 10 11$/m);
    for (const vazamento of ['reboot', '198.51.100.9', 'pwned', chave('B')]) {
      assert.ok(!r.saida.includes(vazamento), `o log repetiu o conteúdo de uma linha: ${vazamento}`);
    }
  });

  it('a injeção de duas linhas num "campo" só vira uma RB, sem Endpoint', () => {
    fs.writeFileSync(caminhos().peers, `${chave('A')} 10.213.0.5\nEndpoint = 198.51.100.9:51820\n`);
    const r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    const { conf, peers } = peersAplicados();
    assert.deepEqual(peers, [`${chave('A')} 10.213.0.5/32`]);
    assert.ok(!conf.includes('Endpoint'));
  });

  it('recusa peers que é link simbólico, sem ler o alvo e sem mexer na interface', () => {
    const c = caminhos();
    const alvo = path.join(base, 'alvo-peers');
    fs.writeFileSync(alvo, `${chave('A')} 10.213.0.5\n`);
    fs.symlinkSync(alvo, c.peers);
    const r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    assert.match(r.saida, /link simbólico/);
    assert.ok(!aplicou(), 'o syncconf não pode rodar');
    assert.doesNotMatch(argvs(), /^wg syncconf/m);
    assert.doesNotMatch(argvs(), new RegExp(`^\\w+ .*${alvo}`, 'm'), 'nenhum comando tocou o alvo do link');
  });

  it('recusa peers que é link para a chave privada, e ela não vaza', () => {
    const c = caminhos();
    fs.symlinkSync(c.chave, c.peers);
    const r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    assert.ok(!aplicou());
    assert.ok(!r.saida.includes(privada));
    assert.ok(!fs.readFileSync(c.status, 'utf8').includes(privada));
  });

  it('recusa peers que não é arquivo comum, e peers acima de 1 MiB', () => {
    const c = caminhos();
    fs.mkdirSync(c.peers);
    let r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    assert.match(r.saida, /não é um arquivo comum/);
    assert.ok(!aplicou());
    fs.rmSync(c.peers, { recursive: true });

    const linha = `${chave('A')} 10.213.0.5\n`;
    fs.writeFileSync(c.peers, linha + '#'.repeat(1024 * 1024));
    r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    assert.match(r.saida, /o limite é 1048576/);
    assert.ok(!aplicou());

    // No limite exato ainda vale.
    fs.writeFileSync(c.peers, linha + '#'.repeat(1024 * 1024 - linha.length));
    r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    assert.deepEqual(peersAplicados().peers, [`${chave('A')} 10.213.0.5/32`]);
  });

  it('sem o arquivo peers, aplica zero RBs (tira as que havia)', () => {
    const r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    const { conf, peers } = peersAplicados();
    assert.deepEqual(peers, []);
    assert.ok(!conf.includes('[Peer]'));
    assert.match(conf, /^ListenPort = 51820$/m);
    assert.match(argvs(), /^wg syncconf wg-tr69 /m);
  });

  it('peers vazio ou só de comentários também é zero RBs', () => {
    fs.writeFileSync(caminhos().peers, '# nada\n\n');
    const r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    assert.deepEqual(peersAplicados().peers, []);
  });

  it('escreve status no formato do contrato, e nada dentro de panel/', () => {
    const c = caminhos();
    fs.writeFileSync(c.peers, `${chave('A')} 10.213.0.2\n${chave('B')} 10.213.0.3\n`);
    // A saída verdadeira do `wg show <if> latest-handshakes`: chave, TAB, epoch.
    fs.writeFileSync(c.handshakes, `${chave('A')}\t1766750000\n${chave('B')}\t0\nlixo que o wg não escreveria\n`);
    const r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    assert.equal(fs.readFileSync(c.status, 'utf8'), `${chave('A')}\t1766750000\n${chave('B')}\t0\n`);
    assert.equal(modo(c.status), 0o644);
    assert.match(argvs(), /^wg show wg-tr69 latest-handshakes$/m);
    assert.deepEqual(fs.readdirSync(c.panel), ['peers'], 'o sync não escreve em panel/');
    assert.deepEqual(fs.readdirSync(c.wg).sort(), ['panel', 'server.json', 'status'], 'sem temporário esquecido');
  });

  it('sem nenhum handshake, status fica vazio', () => {
    const r = sincronizar();
    assert.equal(r.status, 0, r.saida);
    assert.equal(fs.readFileSync(caminhos().status, 'utf8'), '');
  });

  it('se a base não traz PrivateKey, não aplica (o syncconf apagaria a chave da interface)', () => {
    fs.writeFileSync(caminhos().peers, `${chave('A')} 10.213.0.2\n`);
    const r = sincronizar({ STUB_STRIP_SEM_CHAVE: '1' });
    assert.notEqual(r.status, 0);
    assert.match(r.saida, /não traz PrivateKey/);
    assert.ok(!aplicou());
    assert.deepEqual(fs.readdirSync(runDir), [], 'o temporário some mesmo no erro');
  });

  it('com a interface fora do ar, não aplica nem falha', () => {
    fs.writeFileSync(caminhos().peers, `${chave('A')} 10.213.0.2\n`);
    const r = sincronizar({ STUB_WG_DOWN: '1' });
    assert.equal(r.status, 0, r.saida);
    assert.match(r.saida, /não está no ar/);
    assert.ok(!aplicou());
  });

  it('respeita a sub-rede de server.json, não um valor fixo', () => {
    const c = caminhos();
    const original = fs.readFileSync(c.serverJson, 'utf8');
    try {
      fs.writeFileSync(c.serverJson, original
        .replace('"subnet":"10.213.0.0/16"', '"subnet":"192.168.77.0/28"')
        .replace('"serverAddress":"10.213.0.1"', '"serverAddress":"192.168.77.1"'));
      fs.writeFileSync(c.peers, [
        `${chave('A')} 192.168.77.2`,
        `${chave('B')} 192.168.77.14`,
        `${chave('C')} 192.168.77.15`,  // broadcast do /28
        `${chave('D')} 192.168.77.16`,  // já é a rede vizinha
        `${chave('E')} 192.168.77.1`,   // servidor
        `${chave('F')} 10.213.0.2`      // a sub-rede antiga
      ].join('\n'));
      const r = sincronizar();
      assert.equal(r.status, 0, r.saida);
      assert.deepEqual(peersAplicados().peers, [`${chave('A')} 192.168.77.2/32`, `${chave('B')} 192.168.77.14/32`]);
    } finally {
      fs.writeFileSync(c.serverJson, original);
    }
  });

  it('sem server.json, sai sem fazer nada', () => {
    const c = caminhos();
    const original = fs.readFileSync(c.serverJson, 'utf8');
    fs.rmSync(c.serverJson);
    try {
      fs.writeFileSync(c.peers, `${chave('A')} 10.213.0.2\n`);
      const statusAntes = fs.readFileSync(c.status, 'utf8');
      const r = sincronizar();
      assert.equal(r.status, 0, r.saida);
      assert.match(r.saida, /nada a fazer/);
      assert.doesNotMatch(argvs(), /^(wg|wg-quick) /m);
      assert.equal(fs.readFileSync(c.status, 'utf8'), statusAntes);
    } finally {
      fs.writeFileSync(c.serverJson, original);
    }
  });

  it('recusa quando wireguard/ foi trocado por um link (o data-dir é do painel)', () => {
    const c = caminhos();
    const guardado = path.join(dataDir, 'wireguard-guardado');
    const alvo = path.join(base, 'alvo-status');
    fs.mkdirSync(alvo);
    fs.writeFileSync(path.join(alvo, 'server.json'), fs.readFileSync(c.serverJson, 'utf8'));
    fs.renameSync(c.wg, guardado);
    fs.symlinkSync(alvo, c.wg);
    try {
      const r = sincronizar();
      assert.equal(r.status, 0, r.saida);
      assert.doesNotMatch(argvs(), /^(wg|wg-quick) /m);
      assert.deepEqual(fs.readdirSync(alvo), ['server.json'], 'root não escreveu `status` no alvo do link');
    } finally {
      fs.rmSync(c.wg);
      fs.renameSync(guardado, c.wg);
    }
  });

  it('recusa quando wireguard/ é gravável por outros ou não é de root', () => {
    const c = caminhos();
    fs.writeFileSync(c.peers, `${chave('A')} 10.213.0.2\n`);
    fs.chmodSync(c.wg, 0o775);
    try {
      const r = sincronizar();
      assert.notEqual(r.status, 0);
      assert.match(r.saida, /gravável por grupo ou outros/);
      assert.ok(!aplicou());
    } finally {
      fs.chmodSync(c.wg, 0o755);
    }

    // Dono diferente do esperado: aqui, `ROOT_UID` de mentira que não é o do teste.
    const programa = [
      'source "$1"',
      'ROOT_UID="$TESTE_ROOT_UID"',
      'require_root() { :; }',
      'main'
    ].join('\n');
    const r = spawnSync('/bin/bash', [programaEmArquivo('sync-outro-dono.sh', programa), SYNC], {
      encoding: 'utf8',
      env: {
        ...ambiente({ SKYGP_WG_SYNC_SOURCE_ONLY: '1', SKYGP_WG_DATA_DIR: dataDir, SKYGP_WG_RUN_DIR: runDir }),
        TESTE_ROOT_UID: String(process.getuid() + 12345)
      }
    });
    assert.notEqual(r.status, 0);
    assert.match(`${r.stdout}${r.stderr}`, /não pertence a root/);
    assert.ok(!aplicou());
  });

  it('sem root de verdade, para antes de tudo', () => {
    if (process.getuid() === 0) return;
    const r = spawnSync('/bin/bash', [SYNC], {
      encoding: 'utf8',
      env: ambiente({ SKYGP_WG_DATA_DIR: dataDir, SKYGP_WG_RUN_DIR: runDir })
    });
    assert.notEqual(r.status, 0);
    assert.match(`${r.stdout}${r.stderr}`, /É preciso ser root/);
  });
});

describe('os dois scripts, lidos', () => {
  for (const [nome, script] of [['install-wireguard.sh', INSTALADOR], ['skygenpanel-wireguard-sync', SYNC]]) {
    it(`${nome} passa no \`bash -n\``, () => {
      execFileSync('/bin/bash', ['-n', script]);
    });

    it(`${nome} é executável e começa com set -euo pipefail`, () => {
      // Um descritor só para o modo e para o conteúdo: é o mesmo arquivo nos dois.
      const fd = fs.openSync(script, 'r');
      try {
        assert.ok(fs.fstatSync(fd).mode & 0o100);
        assert.match(fs.readFileSync(fd, 'utf8'), /^set -euo pipefail$/m);
      } finally {
        fs.closeSync(fd);
      }
    });

    it(`${nome} passa no shellcheck, onde ele existe`, (t) => {
      const achado = spawnSync('shellcheck', ['--version']);
      if (achado.error) return t.skip('shellcheck não instalado');
      const r = spawnSync('shellcheck', [script], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stdout);
    });
  }

  it('o sync nunca escreve em panel/, e nunca repete uma linha do painel no log', () => {
    const fonte = fs.readFileSync(SYNC, 'utf8');
    // Toda escrita (redirecionamento, mv, mktemp) em caminho que comece por panel/.
    assert.doesNotMatch(fonte, />>?\s*"?panel\//);
    assert.doesNotMatch(fonte, /\b(mv|cp|mktemp|touch|install|chmod|chown)\b[^\n]*\bpanel\//);
    // `log`/`die` nunca recebem a linha lida nem a chave ou o IP tirados dela.
    for (const linha of fonte.split('\n')) {
      if (!/^\s*(log|die) /.test(linha)) continue;
      assert.doesNotMatch(linha, /\$\{?(line|key|ip)\b/, linha);
    }
  });

  it('o instalador não põe a chave privada no argv de um comando externo', () => {
    const fonte = fs.readFileSync(INSTALADOR, 'utf8');
    for (const linha of fonte.split('\n')) {
      if (!/\$\{?private\b/.test(linha)) continue;
      assert.match(linha, /^\s*(printf |\[\[ |private=)/, `linha que expande a chave fora de um embutido: ${linha}`);
    }
  });
});
