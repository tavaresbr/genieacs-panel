# RBs em rede privada: o agente do painel

Para o dono do provedor. **Aviso honesto:** esta função (agente 1.2.0 e instalador com `--routers`) ainda **não foi testada contra uma RB MikroTik real**. Foi testada só com testes automatizados e simulações. Faça o primeiro teste com uma RB sem cliente dependendo dela.

## Quando usar

Use o agente quando o painel **não consegue alcançar a RB pela internet**: a RB só tem IP privado, está atrás de CGNAT ou o provedor não quer abrir porta nenhuma. Se a RB já tem IP público (ou VPN) alcançável pelo painel, continue com a conexão direta.

Há outro caminho para RB sem IP público, que **não precisa de máquina na rede do provedor**: a própria RB liga para o servidor do painel por WireGuard. Veja [roteadores-tunel.md](roteadores-tunel.md).

## Como funciona

Você instala um programa pequeno (o agente) numa máquina Linux **dentro da rede do provedor**, que enxerga as RBs. O agente abre uma conexão **de saída** para o painel e fica esperando. Quando o painel precisa falar com uma RB, manda o pedido por essa conexão, e o agente chama a API REST (RouterOS 7) da RB e devolve a resposta. **Nenhuma porta é aberta** na rede do provedor. O mesmo agente pode atender também o GenieACS.

## Passo a passo

1. No painel, em **Roteadores → Agente**, gere a chave do agente (`sgpa_…`). Ela aparece uma vez só; guarde-a.
2. Numa máquina Linux (com systemd) da rede, rode o comando do instalador mostrado na tela, acrescentando `--routers` com o IP e a porta da API REST (HTTPS) de cada RB. Exemplo, com a chave num arquivo para não ficar no histórico do shell:

   ```bash
   echo 'sgpa_…sua chave…' > /root/chave-agente && chmod 600 /root/chave-agente
   curl -fsSL https://SEU-PAINEL/api/genieacs-agent/install.sh \
     | sudo AGENT_TOKEN_FILE=/root/chave-agente bash -s -- \
         --routers 10.10.0.1:443,10.10.0.2:443 --no-genieacs
   rm -f /root/chave-agente   # a chave já está no arquivo de ambiente do agente
   ```

   Sem `AGENT_TOKEN_FILE` o instalador pede a chave no terminal, sem eco. Tire `--no-genieacs` se o agente também deve atender o GenieACS.
3. Em **Adicionar roteador**, cadastre a RB com a conexão **"Pelo agente"** e o **IP interno** dela (o mesmo IP usado em `--routers`, com a mesma porta).

O **preparo da RB** não muda: use o gerador de script da tela **Adicionar roteador** (usuário de API, serviço `www-ssl` etc.) e rode o script na RB.

## Opções do instalador

| Opção | O que faz |
|---|---|
| `--routers host:porta[,host:porta…]` | Lista das RBs que o painel pode alcançar por este agente. Porta obrigatória; IPv6 como `[fd00::1]:443`. Sem curinga, CIDR, esquema (`https://`), caminho, `@` ou espaço: item inválido faz o instalador parar sem gravar nada. |
| `--routers-tls-strict` | O agente confere o certificado HTTPS das RBs. Sem isso vale o que o painel mandar, e o padrão do painel é **não** conferir, porque RB costuma ter certificado autoassinado. |
| `--no-genieacs` | Agente só de RBs: não pergunta nem grava o endereço do GenieACS. Exige `--routers` (ou uma lista já gravada). |
| `--uninstall` | Remove o agente, a unidade do systemd e o arquivo de ambiente. |

## O arquivo de ambiente

O instalador grava `/etc/skygenpanel-agent.env` (dono root, permissão 0600):

| Variável | Significado |
|---|---|
| `PANEL_URL` | Endereço do painel. |
| `AGENT_TOKEN` | A chave do agente. Nunca vai em linha de comando. |
| `GENIEACS_URL` | NBI do GenieACS. **Opcional** quando há `ROUTER_HOSTS` (agente só de RBs). |
| `ROUTER_HOSTS` | Lista exata `host:porta[,host:porta…]` das RBs liberadas. |
| `ROUTER_TLS_STRICT` | `1` obriga a conferência do certificado das RBs. |

Rodar o instalador de novo **mantém** o que já está no arquivo e não foi pedido de novo. `--routers` na reexecução **substitui** a lista inteira (não acumula): para tirar ou acrescentar RBs, rode com a lista nova completa. Lista vazia não é aceita. Para desligar `ROUTER_TLS_STRICT` depois de ligado, edite o arquivo e reinicie: `sudo systemctl restart skygenpanel-agent`.

## A barreira de segurança

- **A lista `ROUTER_HOSTS` é a barreira.** O agente só fala com `host:porta` que esteja nela, por correspondência exata. Um painel comprometido não consegue usar o agente para alcançar outra máquina da rede, porque a lista vive na máquina do provedor, não no painel.
- **Tabela fechada de chamadas.** O agente só executa um conjunto fixo de chamadas REST (consultas e as poucas ações que o painel usa). Qualquer outra é recusada, mesmo que o painel peça.
- **O que pode ser escrito e lido também é conferido, não só o caminho.** Criar cliente aceita só `name`, `password`, `service=pppoe`, `profile` e `comment`; trocar aceita só `disabled`, `profile` e `comment`. Credencial de VPN (`service` diferente de `pppoe`), rotas, endereços e troca de senha de quem já existe são recusados pelo agente. Toda consulta precisa de `.proplist`, e o campo `password` nunca sai: a senha PPPoE dos clientes não passa pelo painel.
- **TLS.** Sem `ROUTER_TLS_STRICT`, vale o que o painel pedir (HTTP puro ou certificado não conferido), o que expõe a credencial da RB a quem enxerga a rede interna. Com `ROUTER_TLS_STRICT=1` o agente recusa HTTP puro e confere o certificado; para isso a RB precisa de um certificado que a máquina do agente confie. Em rede de confiança o padrão serve; do contrário, use o modo estrito.
- **Prefira IP a nome** em `--routers`: com nome, quem controla o DNS interno controla o destino.
- A credencial da RB viaja em cada pedido, então a chave do agente (`sgpa_…`) vale tanto quanto a senha das RBs do provedor: trate como senha. Gerar a chave exige as permissões de configurar roteadores e de gravar configurações.

## Quando o agente está offline

O painel mostra o erro ("agente não conectado" ou equivalente) e **não faz nada** com aquela RB: nenhum cliente é suspenso nem religado. A **suspensão automática por inadimplência simplesmente não age sem dado** da RB; ela volta a agir quando o agente reconectar. Veja o estado do serviço com `systemctl status skygenpanel-agent` e o log com `journalctl -u skygenpanel-agent -f`. O serviço reinicia sozinho.

## Atualizar o agente

Rode o instalador de novo (o mesmo comando). Ele baixa a versão do agente que o painel serve e reinicia o serviço; a chave e as listas gravadas são mantidas. O painel só manda pedido de RB a agente **1.2.0 ou mais novo**.

## Só existe UM agente por provedor

A chave identifica o agente do provedor. **Gerar uma chave nova derruba o agente atual**: ele deixa de conectar até ser reinstalado com a chave nova. Se você tem várias redes privadas, use uma única máquina que alcance todas as RBs (por VPN, rota etc.) e liste todas em `--routers`.
