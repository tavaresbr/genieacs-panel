# RBs sem IP público: o túnel do painel

Para o dono do provedor. **Aviso honesto:** esta função ainda **não foi testada com um túnel WireGuard de verdade nem contra uma RB MikroTik real**. O instalador e o serviço foram testados só com testes automatizados, usando programas de mentira no lugar do WireGuard. Faça o primeiro teste com uma RB sem cliente dependendo dela.

## O que é e quando usar

Use o túnel quando a RB **não tem IP público** (só IP privado, ou está atrás de CGNAT) e o painel não consegue chegar nela pela internet.

Com o túnel, é a **RB que liga para o servidor do painel**. Ela abre uma conexão WireGuard de saída, e o painel fala com a RB por dentro dessa conexão. Você **não precisa** instalar agente, nem ter outro servidor, nem abrir porta na rede do provedor. A RB só precisa ter internet para sair.

Se a RB já tem IP público alcançável pelo painel, continue com a conexão direta. Se você prefere não instalar nada no servidor do painel e tem uma máquina Linux na rede do provedor, a outra opção é o agente: veja [roteadores-agente.md](roteadores-agente.md).

Requisitos: RB com **RouterOS 7** (o WireGuard não existe no RouterOS 6) e servidor do painel com Linux e systemd.

## Passo a passo

### 1. Rodar o instalador no servidor do painel

Isto é feito **uma vez**, por quem administra o servidor do painel, como root. `--endpoint` é o endereço **público** do servidor (nome ou IP): é para onde as RBs vão ligar.

**Painel instalado com systemd** (o instalador `deploy/install.sh`):

```bash
cd /opt/skygenpanel
sudo bash deploy/install-wireguard.sh --endpoint painel.suaempresa.com.br
```

**Painel em Docker** (`deploy/docker-compose.saas.yml`): o instalador roda no **host**, fora do contêiner, e precisa saber onde o volume de dados do painel fica no disco do host. Descubra o nome do volume e o caminho dele:

```bash
docker volume ls | grep paneldata
docker volume inspect -f '{{ .Mountpoint }}' deploy_paneldata
```

O segundo comando responde algo como `/var/lib/docker/volumes/deploy_paneldata/_data`. Use esse caminho em `--data-dir`, e `--panel-user 1000` (dentro do contêiner o painel roda como o usuário `node`, de número 1000):

```bash
sudo bash deploy/install-wireguard.sh \
  --endpoint painel.suaempresa.com.br \
  --data-dir /var/lib/docker/volumes/deploy_paneldata/_data \
  --panel-user 1000
```

No fim o instalador mostra um resumo com o endpoint, a porta e a chave pública do servidor.

| Opção | O que faz |
|---|---|
| `--endpoint <nome-ou-ip>` | Endereço público do servidor. Obrigatório na primeira vez. Sem `http://`, sem porta, sem barra. |
| `--port <udp>` | Porta UDP do túnel. Padrão: `51820`. |
| `--subnet <cidr>` | Rede interna do túnel. Padrão: `10.213.0.0/16`. Aceita de `/16` a `/28`, em faixa privada. O servidor fica com o primeiro endereço (`10.213.0.1`). Só mude se essa faixa já é usada na sua rede. |
| `--data-dir <pasta>` | Pasta de dados do painel. Padrão: `/var/lib/skygenpanel`. No Docker, o caminho do volume no host. |
| `--panel-user <nome-ou-número>` | Usuário com que o painel roda. Padrão: o dono da pasta de dados. No Docker: `1000`. |
| `--uninstall` | Remove o túnel (veja "Como desinstalar"). |

**Rodar de novo é seguro.** A chave do servidor não é trocada, e o que você não informar continua como estava. Se a porta ou a rede mudarem, a interface é reiniciada e as RBs reconectam sozinhas em alguns segundos; se nada mudar, as RBs conectadas nem percebem.

### 2. Liberar a porta UDP no firewall da nuvem

O instalador libera a porta no próprio servidor (iptables, e também `ufw` ou `firewalld` se estiverem ativos). Mas **o firewall da nuvem fica fora do servidor**, e só você consegue abrir.

No painel do seu provedor de nuvem (security list, security group, "firewall" ou nome parecido), crie uma regra de **entrada**:

- Protocolo: **UDP**
- Origem: `0.0.0.0/0` (as RBs podem vir de qualquer lugar)
- **Porta de DESTINO: `51820`** (ou a que você escolheu)
- Porta de origem: deixe em branco ("todas")

Atenção ao campo: é a porta de **destino**. Pôr o número no campo de porta de **origem** é o erro mais comum, e com ele nenhuma RB conecta.

### 3. No painel: adicionar a RB e colar o script

1. Abra **Roteadores → Adicionar roteador**.
2. Na conexão, escolha **"Pelo túnel do painel (RB sem IP público)"**.
3. Preencha o nome, o usuário e a senha que o painel vai usar na RB (o botão de gerar senha cria uma que serve) e salve.
4. O painel mostra o **script**. Copie.
5. Na RB, abra o **WinBox → Terminal**, cole o script e aperte Enter.

O script aparece **uma vez só**, porque contém a chave do túnel e a senha. Copie antes de fechar e não envie para ninguém. Se perder, use "Gerar novo script" (veja "Problemas comuns").

### 4. Testar a conexão

Volte ao painel e clique em **Testar conexão**. A tela da RB mostra o endereço dela no túnel e o **último contato**. Depois de colar o script, espere até um minuto: o painel atualiza esse dado a cada 30 segundos.

## O que o script faz na RB, linha por linha

O script é curto e não mexe em nada que já existe na RB, além do que está aqui:

| Linha | O que faz |
|---|---|
| `/ip address remove [find interface=wg-tr69]` | Remove o endereço do túnel antigo, se houver. Sem túnel antigo, não faz nada. |
| `/interface wireguard remove [find name=wg-tr69]` | Remove a interface do túnel antigo, se houver. |
| `/ip firewall filter remove [find comment="tr69-painel"]` | Remove a regra de firewall que o script anterior criou, se houver. |
| `/interface wireguard add name=wg-tr69 private-key=…` | Cria a interface do túnel na RB, com a chave dela. |
| `/interface wireguard peers add interface=wg-tr69 public-key=… endpoint-address=… endpoint-port=… allowed-address=10.213.0.1/32 persistent-keepalive=25s` | Diz para onde ligar (o servidor do painel) e que **só o endereço do servidor** pode falar por esse túnel. O `persistent-keepalive` mantém a conexão aberta mesmo atrás de CGNAT. |
| `/ip address add address=10.213.x.y/32 network=10.213.0.1 interface=wg-tr69` | Dá à RB o endereço dela dentro do túnel. É um `/32`: a RB enxerga só o servidor, não as outras RBs. |
| `/ip firewall filter add chain=input action=accept in-interface=wg-tr69 src-address=10.213.0.1 protocol=tcp dst-port=80 comment="tr69-painel" place-before=0` | Deixa o painel chegar no serviço web da RB **pelo túnel**. Se a RB não tem nenhuma regra de firewall, esta linha dá erro e pode ser ignorada. |
| `/user group add name=tr69 policy=read,write,api,rest-api` | Cria um grupo com permissão limitada para o painel: ler, escrever e usar a API. Sem WinBox, SSH nem troca de senha. |
| `/user group set [find name=tr69] policy=read,write,api,rest-api` | Se o grupo já existia, acerta as permissões dele. |
| `/user add name=… group=tr69 password=… address=10.213.0.1/32` | Cria o usuário do painel. Ele **só consegue entrar vindo do servidor, pelo túnel**. |
| `/user set [find name=…] group=tr69 password=… address=10.213.0.1/32` | Se o usuário já existia, a linha anterior dá "already exists" e esta põe nele a senha que o painel gravou. |
| `/ip service set www disabled=no port=80 address=10.213.0.1/32` | Liga o serviço web (WebFig e API REST) da RB na porta 80, **aceitando só o painel**. |

Dois pontos de atenção sobre a última linha:

- **O WebFig da RB passa a aceitar só o painel.** Se você abria o WebFig pelo navegador (de dentro da rede ou de fora), ele deixa de abrir. Isso é de propósito: o serviço web fica fechado para todo mundo, menos para o painel.
- **O WinBox continua funcionando normalmente.** O script não toca no serviço `winbox`, nem no SSH, nem no seu usuário de administrador.

O painel fala com a RB por HTTP na porta 80, mas **dentro do túnel**, que é criptografado. Nada passa aberto pela internet.

O script sempre começa removendo o túnel antigo da RB (o endereço e a interface `wg-tr69` e a regra de firewall `tr69-painel`) antes de criar o novo. Por isso pode ser colado de novo sem problema, e funciona numa RB que já teve o túnel. Ele só remove o que é do painel. Se você digitar uma senha no formulário antes de usar "Gerar novo script", o painel grava essa senha e o script também a aplica ao usuário do painel na RB; sem senha digitada, o script novo só refaz o túnel.

## Segurança

- **As RBs ficam isoladas entre si.** No servidor, tudo que chega pelo túnel é descartado, a não ser que seja resposta a algo que o painel pediu. Uma RB não consegue abrir conexão para o servidor, nem para outra RB, nem usar o túnel para sair para a internet.
- **Um provedor não alcança a RB de outro.** Cada RB tem um endereço só dela no túnel, e o painel só fala com o endereço reservado para aquela RB. Além disso, cada RB só aceita o endereço do servidor.
- **O painel não guarda a chave privada da RB.** Ele gera a chave, mostra uma vez dentro do script e grava só a parte pública.
- **A chave privada do servidor nunca sai de `/etc/wireguard`.** Só o root lê esse arquivo. O painel roda sem root e não tem acesso a ela: ele só escreve a lista de RBs (chave pública e endereço) num arquivo, e um serviço pequeno do sistema confere essa lista linha por linha antes de aplicar. Mesmo que o painel fosse invadido, ele não conseguiria a chave do servidor nem mudar a rede do servidor além de incluir ou tirar RBs do túnel.
- **O script é segredo.** Ele traz a chave do túnel daquela RB e a senha do usuário do painel. Trate como senha.

## Problemas comuns

**"A RB ainda não se conectou ao túnel" (sem handshake).** Quase sempre é a porta UDP fechada no caminho:

1. **Firewall da nuvem.** Confira o passo 2, principalmente se o número está no campo de porta de **destino**, protocolo **UDP**.
2. **Firewall do próprio servidor.** Rode `sudo iptables -L INPUT -n --line-numbers | head` e veja se existe a linha `udp dpt:51820` com `ACCEPT` perto do topo. Se o servidor usa outro firewall (nftables próprio, script da hospedagem), libere a porta UDP nele também.
3. **O túnel está no ar?** `sudo wg show wg-tr69` mostra a interface e as RBs. `sudo systemctl status wg-quick@wg-tr69` mostra se subiu. Se a interface não sobe, veja o motivo com `sudo journalctl -u wg-quick@wg-tr69 -n 30`.
4. **O endpoint está certo?** O endereço em `--endpoint` precisa ser o endereço público do servidor, que a RB consegue alcançar. Confira no resumo do instalador ou na tela de adicionar roteador.
5. **A RB tem internet e a hora certa?** O WireGuard precisa de saída UDP e de um relógio razoável. Na RB, veja `/interface wireguard peers print`: o campo `last-handshake` mostra se ela conseguiu falar com o servidor.

**Há handshake, mas "Testar conexão" falha.** O túnel subiu, mas o painel não chega no serviço web da RB. Confira na RB se o serviço `www` está ligado na porta 80 (`/ip service print`) e se a regra `tr69-painel` existe e está **acima** das regras que descartam (`/ip firewall filter print`). Na edição Docker, confira também se o instalador foi rodado no host (e não dentro do contêiner).

**"already exists" (ou "failure: already have…") ao colar o script de novo.** É normal. Quer dizer que aquela linha já tinha sido aplicada. As outras linhas rodam do mesmo jeito.

**Perdi o script, ou troquei a RB.** No painel, abra a RB, clique em **Editar** e use **"Gerar novo script"**. O script anterior deixa de valer, e a RB fica sem contato com o painel até você colar o novo. O script novo já remove o túnel antigo da RB.

**A RB aparece no painel, mas o túnel não a reconhece.** O serviço que aplica a lista roda a cada 30 segundos e sempre que o painel muda a lista. Veja o que ele diz com `sudo journalctl -u skygenpanel-wireguard-sync -n 30`. Uma mensagem de "linha ignorada" quer dizer que o painel escreveu algo que o serviço recusou; mande essa mensagem para o suporte.

**Mudei `--subnet` e as RBs caíram.** É esperado: cada RB guarda o endereço antigo. Gere um script novo para cada uma, ou volte a rede anterior rodando o instalador com o `--subnet` antigo.

## Como desinstalar

No servidor do painel:

```bash
sudo bash deploy/install-wireguard.sh --uninstall
```

Isso para o túnel, tira as regras de firewall que o instalador pôs, remove os serviços e avisa o painel de que o túnel não existe mais. **A chave do servidor é preservada**: se você instalar de novo com o mesmo endpoint, as RBs voltam a conectar sem precisar de script novo.

Para apagar também a chave (aí **toda RB vai precisar de script novo** se você reinstalar):

```bash
sudo bash deploy/install-wireguard.sh --uninstall --purge
```

Lembre de fechar a porta UDP no firewall da nuvem. Na RB, para tirar o que o script pôs:

```
/interface wireguard remove [find name=wg-tr69]
/ip firewall filter remove [find comment="tr69-painel"]
/ip service set www address=""
```

A última linha devolve o WebFig a quem acessava antes; se você não usa o WebFig, prefira `/ip service set www disabled=yes`. O usuário e o grupo `tr69` podem ser removidos em **System → Users**.

## Para quem administra o servidor: o que o instalador deixa

| Onde | O que é |
|---|---|
| `/etc/wireguard/wg-tr69.key` | Chave privada do servidor (root, 0600). Gerada uma vez. Entra no seu backup do servidor por sua conta: o backup do painel **não** a copia. |
| `/etc/wireguard/wg-tr69.conf` | Configuração da interface e as regras de iptables (root, 0600). Gerada pelo instalador; não edite. |
| `wg-quick@wg-tr69.service` | Sobe a interface no boot. |
| `/usr/local/sbin/skygenpanel-wireguard-sync` | Lê a lista de RBs do painel, confere e aplica. |
| `skygenpanel-wireguard-sync.path` e `.timer` | Chamam o serviço acima quando a lista muda e a cada 30 segundos. |
| `/etc/skygenpanel-wireguard.env` | Só o caminho da pasta de dados. Sem segredo. |
| `<pasta de dados>/wireguard/server.json` | Chave **pública**, endpoint, porta e rede. O painel lê. |
| `<pasta de dados>/wireguard/panel/peers` | A lista de RBs, escrita pelo painel. |
| `<pasta de dados>/wireguard/status` | Último contato de cada RB. O painel lê. |

As regras de iptables entram quando a interface sobe e saem quando ela desce. Elas vão no topo das cadeias `INPUT` e `FORWARD`, e uma de `MASQUERADE` na tabela `nat`, todas restritas à interface `wg-tr69` (mais a liberação da porta UDP).
