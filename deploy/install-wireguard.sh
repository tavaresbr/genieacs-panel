#!/usr/bin/env bash
#
# Instalador do túnel WireGuard do painel (interface `wg-tr69`).
#
# Uso (no servidor do painel, a partir da pasta do painel):
#
#   sudo bash deploy/install-wireguard.sh --endpoint painel.exemplo.com
#   sudo bash deploy/install-wireguard.sh --uninstall
#
# PARA QUE SERVE
#
#   Uma RB MikroTik sem IP público não pode ser alcançada pelo painel. Com o
#   túnel é a RB que DISCA para o servidor do painel (WireGuard, uma porta UDP),
#   e o painel fala com ela por dentro do túnel. Não precisa de agente nem de
#   outro servidor.
#
# A DIVISÃO DE PAPÉIS
#
#   O painel roda sem root e não mexe em rede. Ele só grava a lista de RBs
#   (chave pública + IP) num arquivo; um serviço pequeno, com root
#   (`skygenpanel-wireguard-sync`), confere a lista linha a linha e aplica na
#   interface. O painel nunca vê a chave privada do servidor.
#
#     <data-dir>/wireguard/             root:root 0755 — o painel só lê
#     <data-dir>/wireguard/server.json  root 0644 — chave PÚBLICA, endpoint, porta, sub-rede
#     <data-dir>/wireguard/panel/       do usuário do painel, 0750 — ele grava `peers` aqui
#     <data-dir>/wireguard/status       root 0644 — último handshake de cada RB
#     /etc/wireguard/wg-tr69.key        root 0600 — a chave privada; não sai daqui
#     /etc/wireguard/wg-tr69.conf       root 0600 — a configuração do `wg-quick`
#
# A CHAVE
#
#   É gerada UMA vez. Rodar o instalador de novo não troca: trocar derrubaria
#   todas as RBs, que guardam a chave pública do servidor. Ela nunca passa pelo
#   argv de comando nenhum (argv é público na máquina): sai do `wg genkey` por
#   redirecionamento, entra no `wg pubkey` pelo stdin e vai para a configuração
#   pelo `printf` embutido do bash.
#
# O ISOLAMENTO
#
#   As regras de iptables entram e saem junto com a interface (PostUp/PostDown):
#
#   - uma RB NÃO abre conexão para o servidor, nem para outra RB, nem para outra
#     rede: o que chega pelo túnel só passa se for resposta a algo que o painel
#     começou (ESTABLISHED,RELATED); o resto é descartado;
#   - o que SAI pelo túnel vindo de outra rede (o contêiner do painel, na edição
#     Docker) é aceito e mascarado, para a RB enxergar sempre o endereço do
#     servidor no túnel;
#   - a porta UDP do WireGuard é aceita na entrada.
#
# REEXECUTAR
#
#   É seguro. Sem opções, vale o que já está gravado em server.json. Se a
#   configuração da interface mudar (porta, sub-rede), a interface é REINICIADA
#   — as RBs reconectam sozinhas em segundos; se não mudar, ela nem é tocada.
#
set -euo pipefail
export LC_ALL=C

IFACE="wg-tr69"
DEFAULT_PORT=51820
DEFAULT_SUBNET="10.213.0.0/16"
DEFAULT_DATA_DIR="/var/lib/skygenpanel"

# Os caminhos do sistema. As variáveis SKYGP_WG_* existem para os testes
# apontarem tudo para um diretório temporário; em produção ninguém as define.
WG_ETC_DIR="${SKYGP_WG_ETC_DIR:-/etc/wireguard}"
SYSTEMD_DIR="${SKYGP_WG_SYSTEMD_DIR:-/etc/systemd/system}"
# sbin, e não bin: o sync é coisa de root, ninguém o chama à mão no dia a dia.
SBIN_DIR="${SKYGP_WG_SBIN_DIR:-/usr/local/sbin}"
# 0644 e SEM segredo: só o caminho do data-dir, para o serviço saber onde ler.
ENV_FILE="${SKYGP_WG_ENV_FILE:-/etc/skygenpanel-wireguard.env}"
SYNC_SOURCE="${SKYGP_WG_SYNC_SOURCE:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/skygenpanel-wireguard-sync}"
# O dono dos arquivos de confiança. Só os testes mudam.
ROOT_UID=0

KEY_FILE="${WG_ETC_DIR}/${IFACE}.key"
CONF_FILE="${WG_ETC_DIR}/${IFACE}.conf"
SYNC_NAME="skygenpanel-wireguard-sync"
SYNC_BIN="${SBIN_DIR}/${SYNC_NAME}"

ENDPOINT_RE='^[A-Za-z0-9.-]{1,253}$'
KEY_RE='^[A-Za-z0-9+/]{43}=$'
CIDR_RE='^([0-9]{1,3}\.){3}[0-9]{1,3}/[0-9]{1,2}$'
OCTET_RE='^(0|[1-9][0-9]{0,2})$'
# Sem espaço, aspas, `%` nem `$`: o caminho vai para dentro de unidades do
# systemd, onde esses caracteres têm significado.
DATA_DIR_RE='^/[A-Za-z0-9._/-]+$'
USER_RE='^([a-z_][a-z0-9_-]{0,31}|[0-9]{1,10})$'

# O que veio da linha de comando (vazio = não informado).
ARG_ENDPOINT=""
ARG_PORT=""
ARG_SUBNET=""
ARG_DATA_DIR=""
ARG_PANEL_USER=""
PURGE=0

# O que foi resolvido.
ENDPOINT=""
PORT=""
SUBNET=""
SERVER_ADDRESS=""
PREFIX=""
DATA_DIR=""
WG_DIR=""
PANEL_UID=""
PANEL_GID=""
PUBLIC_KEY=""

log()  { printf '\033[1;34m[skygp-wg]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[skygp-wg]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[skygp-wg]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Instalador do túnel WireGuard do painel (interface wg-tr69).

  sudo bash deploy/install-wireguard.sh --endpoint <host-ou-ip> [opções]
  sudo bash deploy/install-wireguard.sh --uninstall [--purge]

Opções:
  --endpoint <host-ou-ip>   endereço PÚBLICO deste servidor, o que as RBs vão discar
                            (nome ou IP). Obrigatório na primeira vez.
  --port <udp>              porta UDP do túnel (padrão: 51820)
  --subnet <cidr>           rede interna do túnel (padrão: 10.213.0.0/16). Prefixo de
                            /16 a /28, em faixa privada. O servidor fica com o
                            primeiro endereço. Mudar depois derruba as RBs já
                            configuradas.
  --data-dir <dir>          pasta de dados do painel (padrão: /var/lib/skygenpanel).
                            Na edição Docker é o caminho do volume no host:
                            docker volume inspect -f '{{ .Mountpoint }}' <volume>
  --panel-user <nome|uid>   usuário com que o painel roda (padrão: o dono da pasta
                            de dados). Na edição Docker: 1000.
  --uninstall               para e remove a interface, as unidades e o server.json.
                            A chave do servidor é PRESERVADA.
  --purge                   com --uninstall: apaga também a chave e a pasta
                            <data-dir>/wireguard. Depois disso toda RB precisa de
                            script novo.
  -h, --help                esta ajuda

Rodar de novo é seguro: a chave não é trocada, e o que não for informado vale o
que já estava gravado.
EOF
}

require_root() {
  [ "$EUID" -eq 0 ] || die "É preciso ser root. Rode de novo com: sudo bash deploy/install-wireguard.sh …"
}

require_systemd() {
  command -v systemctl >/dev/null 2>&1 \
    || die "O túnel roda como serviço do systemd, e esta máquina não tem systemctl."
  [ -d /run/systemd/system ] || die "O systemd precisa estar rodando como gerenciador de serviços."
}

# --- validação ----------------------------------------------------------------

# `a.b.c.d` -> inteiro em IP_INT. Recusa octeto acima de 255 e zero à esquerda.
IP_INT=0
ip_to_int() {
  local a b c d extra o
  IFS=. read -r a b c d extra <<<"$1"
  [ -z "${extra:-}" ] || return 1
  for o in "$a" "$b" "$c" "$d"; do
    [[ "$o" =~ $OCTET_RE ]] || return 1
    [ "$o" -le 255 ] || return 1
  done
  IP_INT=$(( (a << 24) | (b << 16) | (c << 8) | d ))
}

int_to_ip() {
  printf '%d.%d.%d.%d' $(( ($1 >> 24) & 255 )) $(( ($1 >> 16) & 255 )) $(( ($1 >> 8) & 255 )) $(( $1 & 255 ))
}

validate_endpoint() {
  local label
  [[ "$1" =~ $ENDPOINT_RE ]] \
    || die "Endpoint inválido. Use só o nome ou o IP público do servidor (letras, números, ponto e hífen), sem http://, sem porta e sem barra."
  # Só dígitos e pontos é um IP, e tem que ser um IP de verdade.
  if [[ "$1" =~ ^[0-9.]+$ ]]; then
    ip_to_int "$1" || die "Endpoint inválido: '$1' não é um endereço IPv4."
    return 0
  fi
  # Um nome: rótulos de até 63 caracteres, que não começam nem terminam com
  # hífen — a mesma regra com que o painel lê o server.json.
  case "$1" in
    .*|*.|*..*) die "Endpoint inválido: não pode começar nem terminar com ponto, nem ter dois pontos seguidos." ;;
  esac
  local IFS=.
  for label in $1; do
    [[ "$label" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]] \
      || die "Endpoint inválido: cada parte do nome tem até 63 caracteres e não começa nem termina com hífen."
  done
}

validate_port() {
  [[ "$1" =~ ^[1-9][0-9]{0,4}$ ]] && [ "$1" -le 65535 ] \
    || die "Porta inválida: use um número de 1 a 65535."
}

# Confere o CIDR e preenche SUBNET (normalizado), PREFIX e SERVER_ADDRESS.
resolve_subnet() {
  local cidr="$1" network prefix mask net_int
  [[ "$cidr" =~ $CIDR_RE ]] || die "Sub-rede inválida: use o formato 10.213.0.0/16."
  network="${cidr%/*}"
  prefix="${cidr#*/}"
  [[ "$prefix" =~ ^[1-9][0-9]?$ ]] && [ "$prefix" -ge 16 ] && [ "$prefix" -le 28 ] \
    || die "Sub-rede inválida: o prefixo precisa ficar entre /16 e /28."
  ip_to_int "$network" || die "Sub-rede inválida: '$network' não é um endereço IPv4."
  net_int="$IP_INT"
  mask=$(( (0xFFFFFFFF << (32 - prefix)) & 0xFFFFFFFF ))
  [ $(( net_int & mask )) -eq "$net_int" ] \
    || die "Sub-rede inválida: '$network' não é o começo de um /$prefix. Você quis dizer $(int_to_ip $(( net_int & mask )))/$prefix?"

  # Só faixa privada (10/8, 172.16/12, 192.168/16) ou CGNAT (100.64/10): uma
  # rede pública aqui desviaria para o túnel o tráfego do servidor para ela.
  local a=$(( (net_int >> 24) & 255 )) b=$(( (net_int >> 16) & 255 ))
  if ! { [ "$a" -eq 10 ] \
      || { [ "$a" -eq 172 ] && [ "$b" -ge 16 ] && [ "$b" -le 31 ]; } \
      || { [ "$a" -eq 192 ] && [ "$b" -eq 168 ]; } \
      || { [ "$a" -eq 100 ] && [ "$b" -ge 64 ] && [ "$b" -le 127 ]; }; }; then
    die "Sub-rede inválida: use uma faixa privada (10.x, 172.16–31.x, 192.168.x ou 100.64–127.x)."
  fi

  SUBNET="${network}/${prefix}"
  PREFIX="$prefix"
  SERVER_ADDRESS="$(int_to_ip $(( net_int + 1 )))"
}

validate_data_dir_syntax() {
  [[ "$1" =~ $DATA_DIR_RE ]] \
    || die "Pasta de dados inválida: caminho absoluto, só com letras, números, ponto, hífen, sublinhado e barra."
  case "$1/" in
    */../*|*/./*) die "Pasta de dados inválida: sem '.' nem '..' no caminho." ;;
  esac
}

# Lê um campo de texto ou número de um server.json já gravado (uma linha só,
# escrita por este instalador). Quem chama ainda valida o que veio.
json_field() {
  local file="$1" key="$2" value
  value="$(grep -o "\"${key}\":[[:space:]]*\"\\{0,1\\}[A-Za-z0-9+/=._-]*" "$file" 2>/dev/null | head -n 1)" || return 1
  [ -n "$value" ] || return 1
  value="${value#*:}"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value#\"}"
  printf '%s' "$value"
}

env_file_data_dir() {
  local line
  [ -f "$ENV_FILE" ] || return 1
  line="$(grep -m 1 '^SKYGP_WG_DATA_DIR=' "$ENV_FILE" 2>/dev/null)" || return 1
  printf '%s' "${line#SKYGP_WG_DATA_DIR=}"
}

# --- resolução dos parâmetros ---------------------------------------------------

resolve_data_dir() {
  local dir="$ARG_DATA_DIR"
  # Na reexecução sem --data-dir vale o que a instalação anterior gravou: é o
  # que faz `--uninstall` sozinho achar a pasta certa na edição Docker.
  [ -n "$dir" ] || dir="$(env_file_data_dir || true)"
  [ -n "$dir" ] || dir="$DEFAULT_DATA_DIR"
  dir="${dir%/}"
  validate_data_dir_syntax "$dir"
  DATA_DIR="$dir"
  WG_DIR="${DATA_DIR}/wireguard"
}

require_data_dir() {
  [ -d "$DATA_DIR" ] \
    || die "A pasta de dados '$DATA_DIR' não existe. O painel está instalado aqui? Na edição Docker, passe --data-dir com o caminho do volume (docker volume inspect)."
  local real
  real="$(realpath -e -- "$DATA_DIR")"
  [ "$real" = "$DATA_DIR" ] \
    || die "A pasta de dados '$DATA_DIR' é um link para '$real'. Passe o caminho verdadeiro em --data-dir."
}

resolve_panel_user() {
  local user="$ARG_PANEL_USER"
  PANEL_GID="$(stat -c '%g' "$DATA_DIR")"
  if [ -z "$user" ]; then
    PANEL_UID="$(stat -c '%u' "$DATA_DIR")"
    [ "$PANEL_UID" != 0 ] \
      || die "A pasta de dados pertence a root, então não dá para saber com que usuário o painel roda. Informe com --panel-user (na edição Docker: --panel-user 1000)."
    return 0
  fi
  [[ "$user" =~ $USER_RE ]] || die "Usuário do painel inválido: use o nome ou o número (uid)."
  if [[ "$user" =~ ^[0-9]+$ ]]; then
    PANEL_UID="$user"
  else
    PANEL_UID="$(id -u "$user" 2>/dev/null)" || die "O usuário '$user' não existe nesta máquina."
    PANEL_GID="$(id -g "$user")"
  fi
  [ "$PANEL_UID" != 0 ] || die "O painel não roda como root; --panel-user root não é aceito."
}

resolve_network() {
  local saved="${WG_DIR}/server.json" saved_subnet=""
  ENDPOINT="$ARG_ENDPOINT"
  PORT="$ARG_PORT"
  local subnet="$ARG_SUBNET"

  if [ -f "$saved" ] && [ ! -L "$saved" ] && [ "$(stat -c '%u' "$saved")" = "$ROOT_UID" ]; then
    [ -n "$ENDPOINT" ] || ENDPOINT="$(json_field "$saved" endpoint || true)"
    [ -n "$PORT" ] || PORT="$(json_field "$saved" port || true)"
    saved_subnet="$(json_field "$saved" subnet || true)"
    [ -n "$subnet" ] || subnet="$saved_subnet"
  fi

  [ -n "$ENDPOINT" ] \
    || die "Falta --endpoint: o endereço público deste servidor, que as RBs vão discar. Ex.: --endpoint painel.exemplo.com"
  [ -n "$PORT" ] || PORT="$DEFAULT_PORT"
  [ -n "$subnet" ] || subnet="$DEFAULT_SUBNET"

  validate_endpoint "$ENDPOINT"
  validate_port "$PORT"
  resolve_subnet "$subnet"

  if [ -n "$saved_subnet" ] && [ "$saved_subnet" != "$SUBNET" ]; then
    warn "A sub-rede mudou de $saved_subnet para $SUBNET: as RBs já configuradas ficam fora do ar até receberem script novo."
  fi
}

# --- pacotes --------------------------------------------------------------------

tools_present() {
  command -v wg >/dev/null 2>&1 \
    && command -v wg-quick >/dev/null 2>&1 \
    && command -v iptables >/dev/null 2>&1
}

install_packages() {
  tools_present && return 0
  log "Instalando wireguard-tools e iptables"
  if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y --no-install-recommends wireguard-tools iptables
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y wireguard-tools iptables
  elif command -v yum >/dev/null 2>&1; then
    yum install -y wireguard-tools iptables \
      || die "O yum não achou o pacote. Em CentOS/RHEL antigos, habilite o EPEL (yum install -y epel-release) e rode de novo."
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache wireguard-tools iptables
  else
    die "Gerenciador de pacotes não reconhecido. Instale à mão os pacotes 'wireguard-tools' e 'iptables' e rode de novo."
  fi

  if ! command -v wg >/dev/null 2>&1 || ! command -v wg-quick >/dev/null 2>&1; then
    die "O pacote wireguard-tools não ficou instalado (faltam os comandos wg e wg-quick)."
  fi
  command -v iptables >/dev/null 2>&1 \
    || die "O comando iptables não existe e não pôde ser instalado. As regras de isolamento das RBs dependem dele: instale o pacote 'iptables' e rode de novo."
}

check_kernel_module() {
  # Kernels a partir do 5.6 trazem o WireGuard. Em contêiner LXC ou kernel
  # antigo o módulo falta, e o erro do `wg-quick` depois é pouco claro.
  command -v modprobe >/dev/null 2>&1 || return 0
  modprobe wireguard >/dev/null 2>&1 \
    || warn "Não foi possível carregar o módulo 'wireguard' do kernel. Se a interface não subir, o kernel desta máquina não tem WireGuard (kernel antigo ou contêiner LXC)."
}

# --- chave ------------------------------------------------------------------------

ensure_key() {
  install -d -m 0700 -o root -g root "$WG_ETC_DIR"
  [ ! -L "$KEY_FILE" ] || die "'$KEY_FILE' é um link simbólico. Recusado."

  if [ -s "$KEY_FILE" ]; then
    log "Mantendo a chave do servidor que já existe (trocar derrubaria todas as RBs)"
  else
    log "Gerando a chave do servidor"
    # A chave sai do `wg genkey` direto para o arquivo, já criado como 0600
    # pelo umask: não existe o instante em que ela está legível por outro.
    ( umask 077; wg genkey >"${KEY_FILE}.new" )
    chmod 0600 "${KEY_FILE}.new"
    mv -f -- "${KEY_FILE}.new" "$KEY_FILE"
  fi
  chown root:root "$KEY_FILE"
  chmod 0600 "$KEY_FILE"

  local private
  private="$(<"$KEY_FILE")"
  [[ "$private" =~ $KEY_RE ]] \
    || die "'$KEY_FILE' não contém uma chave WireGuard válida. Se ele foi editado à mão, restaure o original."
  PUBLIC_KEY="$(wg pubkey <"$KEY_FILE")"
  [[ "$PUBLIC_KEY" =~ $KEY_RE ]] || die "O 'wg pubkey' não devolveu uma chave pública válida."
}

# --- configuração da interface ------------------------------------------------------

# Uma regra do iptables vira duas linhas: a que põe (só se ainda não estiver lá
# — um `down` interrompido não pode fazer a regra entrar duas vezes) e a que
# tira. `-w 5` espera a trava do iptables em vez de falhar quando o Docker ou o
# ufw estão mexendo nas regras na mesma hora. O `|| true` do PostDown existe
# porque o `wg-quick` para no primeiro comando que falha, e uma regra que já
# saiu não pode impedir a retirada das outras.
iptables_rule() {
  local table="$1" chain="$2" rule="$3" base="iptables -w 5"
  [ "$table" = filter ] || base="iptables -w 5 -t ${table}"
  printf 'PostUp = %s -C %s %s 2>/dev/null || %s -I %s 1 %s\n' "$base" "$chain" "$rule" "$base" "$chain" "$rule"
  printf 'PostDown = %s -D %s %s 2>/dev/null || true\n' "$base" "$chain" "$rule"
}

# Escreve a configuração em "$1". `%i` é o nome da interface, trocado pelo
# `wg-quick`.
#
# A ORDEM IMPORTA. Cada regra entra no TOPO da cadeia (`-I … 1`), então a última
# a entrar é a primeira a ser lida. Em FORWARD o resultado, de cima para baixo:
#
#   1. veio do túnel e é resposta        -> aceita
#   2. veio do túnel (qualquer outra)    -> descarta   (RB -> RB, RB -> internet)
#   3. vai para o túnel, vindo de fora   -> aceita     (contêiner do painel -> RB)
#
# A regra 3 tem `! -i %i` de propósito: sem isso, e numa ordem errada, ela
# aceitaria o tráfego de uma RB para outra.
render_conf() {
  local out="$1" private
  private="$(<"$KEY_FILE")"
  {
    printf '# Gerado por deploy/install-wireguard.sh. NÃO edite: rodar o instalador regrava.\n'
    printf '# As RBs (peers) não ficam aqui: quem aplica é o %s.\n' "$SYNC_NAME"
    printf '[Interface]\n'
    printf 'Address = %s/%s\n' "$SERVER_ADDRESS" "$PREFIX"
    printf 'ListenPort = %s\n' "$PORT"
    # Pelo `printf` embutido: a chave não aparece no argv de processo nenhum.
    printf 'PrivateKey = %s\n' "$private"
    printf 'SaveConfig = false\n'
    # A porta do túnel, para servidores cujo iptables fecha a entrada por padrão.
    iptables_rule filter INPUT "-p udp --dport ${PORT} -j ACCEPT"
    # Entrada: a RB não abre conexão para o servidor.
    iptables_rule filter INPUT "-i %i -j DROP"
    iptables_rule filter INPUT "-i %i -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"
    # Passagem: ver a ordem no comentário acima.
    iptables_rule filter FORWARD "! -i %i -o %i -j ACCEPT"
    iptables_rule filter FORWARD "-i %i -j DROP"
    iptables_rule filter FORWARD "-i %i -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"
    # O que sai pelo túnel vindo de outra rede (a bridge do Docker) sai com o
    # endereço do servidor no túnel — o único que a RB aceita.
    iptables_rule nat POSTROUTING "-o %i -j MASQUERADE"
  } >"$out"
}

# Grava a configuração; só mexe na interface se o conteúdo mudou.
write_conf() {
  local tmp
  [ ! -L "$CONF_FILE" ] || die "'$CONF_FILE' é um link simbólico. Recusado."
  tmp="$(umask 077; mktemp "${WG_ETC_DIR}/.${IFACE}.conf.XXXXXXXX")"
  render_conf "$tmp"
  chmod 0600 "$tmp"
  if [ -f "$CONF_FILE" ] && cmp -s -- "$tmp" "$CONF_FILE"; then
    rm -f -- "$tmp"
    chmod 0600 "$CONF_FILE"
    return 0
  fi
  # Se a interface está no ar, ela desce ANTES da troca: o `wg-quick down` lê o
  # arquivo para saber quais regras tirar, e tem que ler as que ele mesmo pôs.
  if systemctl is-active --quiet "wg-quick@${IFACE}" 2>/dev/null; then
    log "A configuração da interface mudou: reiniciando $IFACE (as RBs reconectam sozinhas)"
    systemctl stop "wg-quick@${IFACE}" || warn "Não foi possível parar wg-quick@${IFACE}."
  fi
  mv -f -- "$tmp" "$CONF_FILE"
}

# --- pasta de dados -----------------------------------------------------------------

write_data_tree() {
  local owner tmp
  # O data-dir é do usuário do painel: ele poderia ter deixado um link ou uma
  # pasta própria no lugar de `wireguard/`. Root não escreve por cima disso.
  [ ! -L "$WG_DIR" ] || die "'$WG_DIR' é um link simbólico. Remova-o e rode de novo."
  if [ -e "$WG_DIR" ]; then
    [ -d "$WG_DIR" ] || die "'$WG_DIR' existe e não é uma pasta. Remova-o e rode de novo."
    owner="$(stat -c '%u' "$WG_DIR")"
    [ "$owner" = "$ROOT_UID" ] \
      || die "'$WG_DIR' já existe e não pertence a root. Remova a pasta (rm -rf '$WG_DIR') e rode de novo."
  fi
  install -d -m 0755 -o root -g root "$WG_DIR"
  chmod 0755 "$WG_DIR"

  [ ! -L "${WG_DIR}/panel" ] || die "'${WG_DIR}/panel' é um link simbólico. Remova-o e rode de novo."
  install -d -m 0750 -o "$PANEL_UID" -g "$PANEL_GID" "${WG_DIR}/panel"
  # Sem -R: o que está dentro é do painel, e root não segue o que ele criou.
  chown "${PANEL_UID}:${PANEL_GID}" "${WG_DIR}/panel"
  chmod 0750 "${WG_DIR}/panel"

  [ ! -L "${WG_DIR}/server.json" ] || die "'${WG_DIR}/server.json' é um link simbólico. Recusado."
  tmp="$(mktemp "${WG_DIR}/.server.json.XXXXXXXX")"
  printf '{"version":1,"interface":"%s","publicKey":"%s","endpoint":"%s","port":%s,"subnet":"%s","serverAddress":"%s"}\n' \
    "$IFACE" "$PUBLIC_KEY" "$ENDPOINT" "$PORT" "$SUBNET" "$SERVER_ADDRESS" >"$tmp"
  chown root:root "$tmp"
  chmod 0644 "$tmp"
  mv -f -- "$tmp" "${WG_DIR}/server.json"

  # O painel lê `status` desde o primeiro minuto; vazio quer dizer "nenhuma RB
  # conectou ainda", e não "o túnel não foi instalado".
  if [ ! -e "${WG_DIR}/status" ] && [ ! -L "${WG_DIR}/status" ]; then
    : >"${WG_DIR}/status"
    chown root:root "${WG_DIR}/status"
    chmod 0644 "${WG_DIR}/status"
  fi
}

# --- o serviço de sincronização -------------------------------------------------------

install_sync() {
  [ -f "$SYNC_SOURCE" ] \
    || die "Não achei '$SYNC_SOURCE'. Rode o instalador de dentro da pasta do painel (deploy/install-wireguard.sh)."
  install -d -m 0755 "$SBIN_DIR"
  install -m 0755 -o root -g root "$SYNC_SOURCE" "$SYNC_BIN"

  printf '# Gerado por deploy/install-wireguard.sh. Sem segredo: só onde o painel guarda os dados.\nSKYGP_WG_DATA_DIR=%s\n' \
    "$DATA_DIR" >"$ENV_FILE"
  chmod 0644 "$ENV_FILE"

  cat >"${SYSTEMD_DIR}/${SYNC_NAME}.service" <<EOF
[Unit]
Description=TR69 Controle: aplica as RBs do painel no túnel WireGuard (${IFACE})
After=wg-quick@${IFACE}.service
# Sem server.json o túnel não está instalado: nem começa.
ConditionPathExists=${WG_DIR}/server.json

[Service]
Type=oneshot
# root: só root configura a interface. O que ele lê do painel é conferido linha
# a linha pelo próprio script (ver o cabeçalho dele).
User=root
EnvironmentFile=${ENV_FILE}
ExecStart=${SYNC_BIN}
# Um arquivo que trave a leitura não pode prender o serviço para sempre.
TimeoutStartSec=30
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
UMask=0077
EOF

  cat >"${SYSTEMD_DIR}/${SYNC_NAME}.path" <<EOF
[Unit]
Description=TR69 Controle: o painel mudou a lista de RBs do túnel

[Path]
# A pasta, e não o arquivo: o painel grava um temporário e renomeia por cima, e
# é a pasta que muda nessa hora.
PathChanged=${WG_DIR}/panel
Unit=${SYNC_NAME}.service

[Install]
WantedBy=multi-user.target
EOF

  cat >"${SYSTEMD_DIR}/${SYNC_NAME}.timer" <<EOF
[Unit]
Description=TR69 Controle: atualiza o estado das RBs do túnel a cada 30 s

[Timer]
# Duas funções: manter o arquivo status (último handshake) em dia, e ser a rede
# de segurança se um aviso de mudança da lista se perder.
OnBootSec=30s
OnUnitActiveSec=30s
AccuracySec=1s
Unit=${SYNC_NAME}.service

[Install]
WantedBy=timers.target
EOF
  chmod 0644 "${SYSTEMD_DIR}/${SYNC_NAME}.service" "${SYSTEMD_DIR}/${SYNC_NAME}.path" "${SYSTEMD_DIR}/${SYNC_NAME}.timer"
}

# --- firewall do sistema ----------------------------------------------------------------

# ufw e firewalld guardam as próprias regras; a porta é aberta neles ANTES de a
# interface subir, porque um `reload` deles pode refazer as cadeias do iptables.
ufw_active() {
  local status
  command -v ufw >/dev/null 2>&1 || return 1
  status="$(ufw status 2>/dev/null || true)"
  [[ "$status" == "Status: active"* ]]
}

open_host_firewall() {
  if ufw_active; then
    log "ufw ativo: liberando ${PORT}/udp"
    ufw allow "${PORT}/udp" >/dev/null || warn "Não foi possível liberar ${PORT}/udp no ufw. Faça à mão: ufw allow ${PORT}/udp"
  fi
  if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    log "firewalld ativo: liberando ${PORT}/udp"
    if firewall-cmd --permanent --add-port="${PORT}/udp" >/dev/null; then
      firewall-cmd --reload >/dev/null || warn "O firewalld não recarregou. Rode: firewall-cmd --reload"
    else
      warn "Não foi possível liberar ${PORT}/udp no firewalld. Faça à mão: firewall-cmd --permanent --add-port=${PORT}/udp && firewall-cmd --reload"
    fi
  fi
}

close_host_firewall() {
  local port="$1"
  [ -n "$port" ] || return 0
  if ufw_active; then
    ufw delete allow "${port}/udp" >/dev/null 2>&1 || true
  fi
  if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    firewall-cmd --permanent --remove-port="${port}/udp" >/dev/null 2>&1 || true
    firewall-cmd --reload >/dev/null 2>&1 || true
  fi
}

# --- subir -------------------------------------------------------------------------------

start_services() {
  systemctl daemon-reload
  # `enable --now` numa interface que já está no ar e não mudou não faz nada:
  # as RBs conectadas nem percebem a reexecução.
  systemctl enable --now "wg-quick@${IFACE}" \
    || die "A interface $IFACE não subiu. Veja o motivo com: journalctl -u wg-quick@${IFACE} -n 30"
  systemctl enable --now "${SYNC_NAME}.path" \
    || warn "Não foi possível ligar ${SYNC_NAME}.path."
  systemctl enable --now "${SYNC_NAME}.timer" \
    || warn "Não foi possível ligar ${SYNC_NAME}.timer."
  # Uma primeira passada já: aplica as RBs que o painel tenha gravado antes da
  # instalação e escreve o status.
  systemctl start "${SYNC_NAME}.service" \
    || warn "A primeira sincronização falhou. Veja: journalctl -u ${SYNC_NAME} -n 30"
}

print_summary() {
  cat <<EOF

  Túnel WireGuard do painel instalado.

    Interface:        ${IFACE}
    Endpoint:         ${ENDPOINT}
    Porta (UDP):      ${PORT}
    Rede do túnel:    ${SUBNET}  (servidor: ${SERVER_ADDRESS})
    Chave pública:    ${PUBLIC_KEY}
    Pasta de dados:   ${WG_DIR}

  AVISO — FALTA UM PASSO, FORA DESTA MÁQUINA:
    Libere a porta ${PORT}/UDP no firewall da NUVEM (security list, security
    group ou equivalente): regra de ENTRADA, protocolo UDP, origem 0.0.0.0/0,
    porta de DESTINO ${PORT}. O campo é porta de DESTINO; a de origem fica em
    branco ("todas"). Sem isso nenhuma RB conecta.

  Depois, no painel: Roteadores → Adicionar → "Pelo túnel do painel".

  Estado:   wg show ${IFACE}
  Logs:     journalctl -u wg-quick@${IFACE} -u ${SYNC_NAME} -n 50
EOF
}

install_tunnel() {
  require_root
  require_systemd
  resolve_data_dir
  require_data_dir
  resolve_panel_user
  resolve_network
  install_packages
  check_kernel_module
  ensure_key
  # A pasta de dados antes da interface: se ela for recusada, o instalador para
  # sem ter derrubado nada.
  write_data_tree
  write_conf
  install_sync
  open_host_firewall
  start_services
  print_summary
}

uninstall_tunnel() {
  require_root
  resolve_data_dir
  local port=""
  [ ! -f "${WG_DIR}/server.json" ] || port="$(json_field "${WG_DIR}/server.json" port || true)"
  [[ "$port" =~ ^[0-9]{1,5}$ ]] || port=""

  log "Parando o túnel"
  systemctl disable --now "${SYNC_NAME}.timer" "${SYNC_NAME}.path" >/dev/null 2>&1 || true
  systemctl stop "${SYNC_NAME}.service" >/dev/null 2>&1 || true
  # O `wg-quick down` (via systemd) derruba a interface e tira as regras de
  # iptables — por isso a configuração só é apagada DEPOIS.
  systemctl disable --now "wg-quick@${IFACE}" >/dev/null 2>&1 || true
  rm -f -- "${SYSTEMD_DIR}/${SYNC_NAME}.service" "${SYSTEMD_DIR}/${SYNC_NAME}.path" "${SYSTEMD_DIR}/${SYNC_NAME}.timer"
  rm -f -- "$SYNC_BIN" "$ENV_FILE" "$CONF_FILE"
  systemctl daemon-reload >/dev/null 2>&1 || true
  close_host_firewall "$port"

  # Sem server.json o painel entende que o túnel não está instalado.
  rm -f -- "${WG_DIR}/server.json" "${WG_DIR}/status"

  if [ "$PURGE" = 1 ]; then
    rm -f -- "$KEY_FILE"
    # `rm -rf` não segue link: se `wireguard` for um link, sai o link e só.
    rm -rf -- "$WG_DIR"
    log "Túnel removido, com a chave e a pasta $WG_DIR. Toda RB vai precisar de script novo."
  else
    log "Túnel removido. A chave do servidor ficou em $KEY_FILE: reinstalar com ela traz as RBs de volta sem script novo."
    log "Para apagar também a chave: --uninstall --purge"
  fi
  log "Lembre de fechar a porta UDP no firewall da nuvem, se não for mais usar."
}

need_value() {
  [ "$2" -ge 2 ] || die "$1 pede um valor. Use --help."
}

main() {
  local action=install
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --endpoint) need_value "$1" "$#"; shift; ARG_ENDPOINT="$1" ;;
      --endpoint=*) ARG_ENDPOINT="${1#*=}" ;;
      --port) need_value "$1" "$#"; shift; ARG_PORT="$1" ;;
      --port=*) ARG_PORT="${1#*=}" ;;
      --subnet) need_value "$1" "$#"; shift; ARG_SUBNET="$1" ;;
      --subnet=*) ARG_SUBNET="${1#*=}" ;;
      --data-dir) need_value "$1" "$#"; shift; ARG_DATA_DIR="$1" ;;
      --data-dir=*) ARG_DATA_DIR="${1#*=}" ;;
      --panel-user) need_value "$1" "$#"; shift; ARG_PANEL_USER="$1" ;;
      --panel-user=*) ARG_PANEL_USER="${1#*=}" ;;
      --uninstall) action=uninstall ;;
      --purge) PURGE=1 ;;
      -h|--help) usage; return 0 ;;
      *) die "Opção desconhecida: '$1'. Use --help." ;;
    esac
    shift
  done

  # Os valores informados são conferidos ANTES de qualquer outra coisa: um erro
  # de digitação não pode chegar a instalar pacote nem a mexer em arquivo.
  [ -z "$ARG_ENDPOINT" ] || validate_endpoint "$ARG_ENDPOINT"
  [ -z "$ARG_PORT" ] || validate_port "$ARG_PORT"
  [ -z "$ARG_SUBNET" ] || resolve_subnet "$ARG_SUBNET"
  [ -z "$ARG_DATA_DIR" ] || validate_data_dir_syntax "${ARG_DATA_DIR%/}"
  [ -z "$ARG_PANEL_USER" ] || [[ "$ARG_PANEL_USER" =~ $USER_RE ]] \
    || die "Usuário do painel inválido: use o nome ou o número (uid)."
  [ "$PURGE" = 0 ] || [ "$action" = uninstall ] || die "--purge só vale junto com --uninstall."

  case "$action" in
    install) install_tunnel ;;
    uninstall) uninstall_tunnel ;;
  esac
}

# Para os testes carregarem as funções sem instalar nada.
if [ "${SKYGP_WG_SOURCE_ONLY:-}" != 1 ]; then
  main "$@"
fi
