# Changelog

TR69 Controle follows [Semantic Versioning](https://semver.org/). Release versions
are calculated from conventional commits since the previous release commit
(`chore(release): vX.Y.Z`); a `v*` Git tag counts too, when it names a newer version.
Releases are cut automatically: once CI passes on `main`, the Release workflow
(`scripts/auto-release.sh`) adds the next section here, bumps the version, tags
the release commit and publishes it on the Releases page.

## [1.127.0] - 2026-12-29

### New

- Atualizar o cadastro de quem já tem o CNPJ, e o endereço que faltava (`c0858c6d`)
- Comentário ao criar cliente PPPoE (`ceaca2af`)
- Editar o comentário do cliente e "nunca" em vez de 1970 (`537e61c9`)

### Fixed

- Colunas do cadastro vêm da lista fixa do modelo, não do corpo (`7c72acab`)

### Maintenance

- A rota de atualizar o cadastro entra no inventário de rotas por id (`c27b5e01`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/da73a6df7dc6...9552594ced0c)

## [1.126.0] - 2026-12-29

### New

- Cadastro completo do provedor pelo CNPJ (`72bbd87b`)
- Menu lateral por grupo e cards de integração compactos (`2000788e`)

### Fixed

- Grupo do painel na RB com a permissão `api` (`0f95df62`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/312c2b963ba2...368d20ee2403)

## [1.125.2] - 2026-12-29

### Fixed

- O script do túnel sempre remove o túnel antigo da RB (`2854ee32`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/708ae3e8cd10...8745570b8604)

## [1.125.1] - 2026-12-29

### Fixed

- Grupo do script da RB sem a permissão `ppp`, que não existe (`d2003624`)

### Maintenance

- Planos por cidade no formulário de cadastro, com valor e desconto (`0ac99a17`)
- Teste do catálogo de planos: senha de teste de baixa entropia (gitleaks) (`b748cb4a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/14deb0445ef1...c988c5971f3f)

## [1.125.0] - 2026-12-28

### New

- Barra de ações da ficha em grupos, com um seletor de contrato (`e475d413`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/cf2e6b104352...5e68125df125)

## [1.124.1] - 2026-12-28

### Maintenance

- Cadastrar cliente com documento e comprovante obrigatórios, preenchimento por CEP (`b7bc179d`)
- Anexos do cadastro: normaliza o que chega da requisição (CodeQL) (`937f45fc`)
- Anexos do cadastro: tira a miniatura da foto (CodeQL) (`99a4e74e`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/2b3c68e03b35...05c7d041a90f)

## [1.124.0] - 2026-12-28

### New

- Anexar comprovante de pagamento ao recebimento de título (`58798d48`)

### Fixed

- Corpo do upload sempre vira um Buffer próprio (`89c5c1e3`)

### Maintenance

- Senha do usuário leitor com valor de baixa entropia (`cdff2eb3`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/0483bfef669c...fbecc803721b)

## [1.123.0] - 2026-12-28

### New

- Aviso fixo por cliente, com pop-up obrigatório na ficha e na conversa (`233c6073`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/67aa1ad9e616...34c7b0673b3f)

## [1.122.0] - 2026-12-26

### New

- Túnel WireGuard do painel para RB sem IP público (`b1314613`)

### Fixed

- Achados do CodeQL no túnel (`6e8fae8f`)

### Maintenance

- Chave de teste do túnel montada em tempo de execução (`8bc9f304`)
- O programa de shell do teste do instalador vai em arquivo (`17158fde`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/8b667e27d194...32c8bd33c9f7)

## [1.121.1] - 2026-12-26

### Fixed

- Script de preparo colável, sem rebaixar o admin, e erro claro para IP privado (`7d150510`)

### Maintenance

- O e2e do agente espera a versão chegar ao banco (`e4f0183a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/914181c4c9c0...3808ddf8c0ba)

## [1.121.0] - 2026-12-24

### New

- Agente para MikroTik em rede privada (`44f7cb14`)

### Fixed

- Cabeçalho __proto__ da RB e escape no teste (alertas do CodeQL) (`cccf3363`)
- Monta os cabeçalhos da resposta da RB sem escrita por chave calculada (`bb03b720`)
- Conversas e entrada do chat (grupo D refeito) (`3550e582`)

### Maintenance

- A migração 0177 não precisa ser a última (`80b8cb88`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/d3ebd5b9868f...5504e13dd8b6)

## [1.120.1] - 2026-12-23

### Fixed

- Fila de saída — apagada não sai, eco confirma a linha certa, trava por provedor (`c4fbf159`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/4589d23e31bd...25fb496ebb77)

## [1.120.0] - 2026-12-23

### New

- Suspensão automática por inadimplência nos Roteadores (`e36f4568`)

### Fixed

- Bot e IA — rajada, teto por hora, cadastro do link e pedido de fatura (`12cbce5e`)
- Bot e IA — vínculo de terceiro, fatura repetida, senha na rajada e tetos (`7d568a70`)
- Alertas do CodeQL no grupo bot e IA (`cbd38373`)

### Maintenance

- Fatura repetida conta o envio sem confirmação (`echo_pending` e `maybe_sent`) (`5cda1ff4`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/b14081729241...a9cb2aa32dc0)

## [1.119.0] - 2026-12-23

### New

- Menu Roteadores para gerenciar clientes PPPoE de MikroTik (RouterOS 7) (`f77ccfb9`)
- Gerar script de preparo da RB no cadastro de Roteadores (`f4132862`)

### Fixed

- Roteadores satisfaz as guardas de dossiê, LGPD, rotação de chaves e egresso (`3198d14e`)

### Maintenance

- Telas propostas do menu Roteadores (MikroTik PPPoE) (`e4cb32bd`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/288251635d2a...33cf2a4b52b0)

## [1.118.0] - 2026-12-23

### New

- Mensagens de erro dizem o que fazer, por status e para a rede (`27bee3b1`)
- Avisos de falha das telas juntam a razão que a API traz (`ee9a7a23`)

### Fixed

- O painel ajusta o nome do arquivo antes de enviar (`f7b4f303`)
- Filtro por cidade com termo no teto e normalizado uma vez só (`456a163f`)
- Detalhe da trilha sempre em JSON válido dentro do teto (`80fa74e3`)
- Reenviar um endereço já guardado não é recusado (`ce29c1f0`)
- Revenda inativa na linha de base começa em silêncio ao ser ativada (`3e31e067`)
- Parte em espera não trava as outras conversas e texto retomado respeita o teto de tentativas (`3872f176`)
- Reenvio idempotente apaga o anexo subido de novo (`d381a28d`)
- Assinatura usa só letras do login como primeiro nome (`bf15f5e3`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/dbb47de3be2e...b14f3b7ae57a)

## [1.117.1] - 2026-12-23

### Fixed

- Mensagem não vai mais para a conversa errada; envio do atendente idempotente (`8e5d71c0`)
- Avisos por WhatsApp respeitam complemento, janela e não perturbe de cobrança (`9a8ed2f8`)
- Trilha da troca de senha sem "reseller:null" quando não há CPF/CNPJ (`9b4be29e`)
- Vaga vencida do teto por documento volta a valer mesmo se a limpeza falhar (`627eecde`)
- A assinatura leva só o primeiro nome tirado do login, e o teto da resposta acompanha o anexo (`00edacb6`)
- Texto automático volta a ser reenviado após falha sem confirmação, e o eco adota só a linha certa (`91adc72d`)
- Cidade dos contatos igual à do relatório e quedas por dia de calendário (`261d38f6`)
- IP da CPE sem link para faixas especiais, trilha de lote e validação de endereço (`d3192f3e`)

### Maintenance

- Data fixa 2027-01-01 passou a colidir com o período corrente da assinatura de teste (`98fc4f4c`)
- Mysql2 3.27.0 (aviso alto GHSA-f763-mv98-7rv9; mesma mudança do #701) (`d25e15bc`)
- Horário de segundo inteiro no teste de idempotência (TIMESTAMP do MySQL não guarda milissegundos) (`0923ddbe`)
- Contrato descreve a nova regra do envio sem confirmação (`03608fb4`)
- A falha de limpeza provocada por gatilho roda só no SQLite (`8d4a0e0d`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/571558c90ea2...4d5442c50385)

## [1.117.0] - 2026-12-22

### New

- IP da lista também em conexões WAN 5–8 e interfaces TR-181 5–6 (`13f0b9b0`)

### Maintenance

- Ficha do contato: botão Ver como revenda (diálogo compartilhado com Indicações › Revendas) (`4fe9c66c`)
- Chamados do assinante e aviso de falha na região (`272e5578`)
- Senha de teste do usuário somente-leitura com baixa entropia (gitleaks) (`7e62b646`)
- Contagem do limite de chamados neutra entre bancos (Postgres devolve texto) (`0fad1da7`)
- Períodos fixos de 2027 colidiam com o período corrente (`220e219a`)
- Limite de 3 em fila por contrato (corrida no MySQL) e teste do aviso sem milissegundos (`758d6717`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/eb0181c12cd2...dc9f7fda9e28)

## [1.116.0] - 2026-12-22

### New

- Corrigir cidades antigas em lote e agrupar grafias nos relatórios (`b351db4f`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/a0c0503e4839...8e368d579699)

## [1.115.0] - 2026-12-22

### New

- UF e cidade em listas, com as cidades de atuação no topo (`48a62af6`)

### Maintenance

- Atualizar mysql2 para 3.27.0 (GHSA-f763-mv98-7rv9) (`39094ee4`)
- Períodos fixos longe de hoje nos testes de cobrança (`7fa65812`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/5f29b5603396...3a24ce2cffa0)

## [1.114.2] - 2026-12-21

### Fixed

- Mídia não sai mais repetida — resposta do Evolution acima de 1 MiB e envio sem confirmação (`36b45b37`)

### Maintenance

- Mensagem abandonada no meio do envio para como não confirmada (`44fd1d3e`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/522e8ab943e5...f475d6cf82e7)

## [1.114.1] - 2026-12-21

### Fixed

- Inadimplência usa a cidade corrigida no cadastro do cliente (`d0fe12c5`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/09a6ab483a58...f556bee88a59)

## [1.114.0] - 2026-12-21

### New

- CEP primeiro no endereço; relatório de clientes usa a cidade corrigida no cadastro (`150b8794`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/38f76e6a2fe8...b9b6a2203f25)

## [1.113.0] - 2026-12-21

### New

- Preencher endereço assim que o CEP completo é digitado ou colado (`8e58fda4`)
- Enviar o firmware na própria janela de atualização em lote (`10b77de5`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/5881510fc6f1...23a597b345f4)

## [1.112.0] - 2026-12-21

### New

- Link na cidade da Base de clientes leva ao cadastro filtrado (`b37e2a6c`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/cf1bbbfb28e8...55962aacb314)

## [1.111.0] - 2026-12-20

### New

- Nome de quem mandou cada mensagem, no painel e (opcional) ao cliente (`8c793ee6`)
- Atalho para atualizar o firmware dos aparelhos do modelo filtrado (`b3a4413f`)
- IP do equipamento na lista e na tela, com link para IP:8080 (`9236b316`)
- Amplia os caminhos de IP na lista de equipamentos (`340e2235`)
- Gráficos de evolução em Recebimentos, Novos e cancelamentos e Quedas (`38329429`)

### Fixed

- Restrição da senha inicial passa a ser da sessão, não da conta (`d4b68cab`)
- Vínculo só por CPF não pausa régua, não marca queda e não vaza cidade/nome (`d3e83cb0`)
- Recebimentos com janela limitada, cobertura do SGP e correções da revisão (`7744ef42`)
- PDF enviado em grupo não sai mais 2-3 vezes (falha ambígua espera o eco) (`3eba2569`)
- Teto de conversas por documento por vagas, não por ordem de updated_at (`52182237`)

### Maintenance

- Portal da revenda: trocar a própria senha (`a0e41146`)
- Portal da revenda: avisos de comissão paga e cliente atrasado por WhatsApp (`b1165787`)
- Dossiê da LGPD: declara reseller_notices entre as tabelas sem dado de assinante (`d54685fb`)
- 'hoje' do teto de recibos no fuso do provedor, não em UTC (`b584eadd`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/c3d2fa7a0a89...6e5085b1f087)

## [1.110.0] - 2026-12-19

### New

- Do relatório de modelos e firmwares para os aparelhos (`0f4f8965`)

### Maintenance

- Portal da revenda: indicações em andamento (`f056d5ee`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/411a0b3c383b...ad01d48da49e)

## [1.109.0] - 2026-12-19

### New

- Período anterior no backend, CLAUDE.md com a regra dos subagentes (`ac88d53a`)
- Comparar com o período anterior nos resumos (`42ca7207`)
- Explicar o que a senha inicial bloqueia e guiar a criação da senha (`94c2d05f`)
- Endurece envio agendado e audita leitura de relatório com dado pessoal (`7b36e9b6`)

### Fixed

- Sessão da senha inicial vê só o básico e criar senha exige código (`6e88509e`)
- Mascara celular sem DDD, com espaços e endereço de rua no aprendizado (`77778382`)
- Conversa ligada só por CPF digitado não recebe código de pagamento nem libera (`28a25c31`)
- Agendados por e-mail também rodam em provedor sem SGP (`a17de4ea`)
- Ajustes de revisão em portal, relatórios agendados e testes do bot (`e7297c21`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/4fe5c3de6b2a...acc320d212cd)

## [1.108.0] - 2026-12-18

### New

- Avisos de pagamento do SGP em Recebimentos (`6529531d`)
- Aba Contatos do WhatsApp abre em Ativos, como o menu Contatos (`40c51649`)

### Maintenance

- Corrige PDF em branco e CSV vazio no relatório da revenda (`70ed1644`)
- Relatório da revenda (PDF e CSV) (`74c6cfe7`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/54fb47190973...105e60da625e)

## [1.107.0] - 2026-12-18

### New

- Enviar relatório por e-mail, semanal ou mensal (`84c882a4`)

### Changed

- Registro único dos relatórios com planilha (`91ed4b15`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/57214622669c...a2b4abb513d1)

## [1.106.0] - 2026-12-17

### New

- Filtros de cidade e plano e barras nos resumos (etapa 5) (`c1d348c6`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/5b6deefd2140...51690c78bd4f)

## [1.105.0] - 2026-12-17

### New

- Offline, modelos e firmwares, trocas, sem equipamento, novos e cancelamentos, quedas (`1502f8de`)
- Telas da etapa 2 (offline, modelos, trocas, sem equipamento, novos e cancelamentos, quedas) (`4b8d6419`)
- Eficiência da régua de cobrança e satisfação do atendimento (etapa 3) (`b2496f53`)
- Recebimentos e previsão de receita pela conta Asaas (etapa 4) (`bce364ee`)

### Maintenance

- Dependências: fixa o glob numa versão corrigida para zerar o npm audit do backend (`722e44f2`)
- O catálogo não tem mais relatório em breve; o slug inexistente é outro (`49f507d9`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/9c2e809caf22...b4b45d168c90)

## [1.104.0] - 2026-12-17

### New

- Filtros da lista viram quatro seletores (situação, equipamento, cadastro, cobrança) (`4602a2dd`)
- Permissão reports.read e rota-base (`4f790e6c`)
- Sinal óptico fora do padrão (`4515fa5e`)
- Base de clientes (`f216ae2f`)
- Inadimplência (`c101e028`)
- Menu, catálogo e telas dos relatórios (`4f285d75`)

### Fixed

- Guarda de sessão escrita em cada rota (`532a2c5f`)
- Busca da base de clientes com LIKE portátil (MySQL) (`33b719c7`)

### Maintenance

- Desenho do menu Relatórios (etapa 1) (`4afa7659`)
- Plano do menu Relatórios (etapa 1) (`86631cd8`)
- Mapa do painel (`0f008db5`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/2a6ca22b3ef8...e2734ff0bc97)

## [1.103.0] - 2026-12-16

### New

- Vários contratos do mesmo cadastro agem no painel, com selo de faturas por contrato (`20d95e9a`)
- Pedido de fatura olha todos os contratos do cadastro e pergunta qual (`68151294`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/eff1dc1a6fa3...7faf48fa941d)

## [1.102.1] - 2026-12-16

### Maintenance

- Entrar com CPF ou e-mail e senha inicial (5 primeiros dígitos do CPF) (`b493999d`)
- Portal CPF: migração 0169 em ordem, rota e colunas declaradas nos testes de cobertura (`fc73c582`)
- Portal CPF: rota própria /login/identity (CodeQL) e LIKE portátil no e-mail (MySQL) (`d5d74782`)
- Dependências: aplica as correções do npm audit que não quebram nada (`67a87a53`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/617f31638fbe...b0fadd41ec02)

## [1.102.0] - 2026-12-16

### New

- Cidade do cliente no Modulo SGP, abaixo do contrato selecionado (`08eb34ff`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/f1479f74ceaf...9cb9affffc07)

## [1.101.2] - 2026-12-15

### Fixed

- Equipamento sem contrato na consulta do SGP e ligado pelo login do cadastro sincronizado (`25235b94`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/c35fdf5f912b...987286e3689c)

## [1.101.1] - 2026-12-15

### Fixed

- Aviso ao indicador não carrega texto de terceiros e o link não revela telefone (`1fa5a472`)
- Bônus acompanha a fatura estornada, padrão de fatura seguro e teto do bônus (`e8c05ba0`)
- Login busca pelo documento e ganha limite por endereço (`d4d43b87`)
- Cabeçalho sem emenda de página, tráfego por provedor e permissão antes da logo (`71c33000`)

### Maintenance

- Troca de aparelho: histórico do aparelho não vaza troca de outro provedor (`8c2c5194`)
- Exportação do provedor: omite toda credencial, inclusive em JSON aninhado (`6ea8d2f5`)
- Rotação da SECRET_BOX_KEY: inclui FocusChat, Página do Messenger e bot do Telegram dos assinantes (`381d6ad7`)
- Troca e teste do banco: pedem a senha da própria pessoa, e a troca só o dono (`817f0a70`)
- Cadastro e troca de usuário: fecha duas brechas (`54b6dc0f`)
- Embedded Signup: o code só volta ao painel do próprio provedor (`a8c3e4eb`)
- Ponte da Meta: só número provado e ligado recebe a entrega (`7d2e2acf`)
- HEIC só é decodificado se o ispe do contêiner couber no teto de pixels (`24406e36`)
- Cobrança: token do webhook novo exige 32 caracteres; o antigo continua valendo com aviso (`7eba508f`)
- Embedded Signup: o state fica preso a quem o pediu (`bd7e9cd6`)
- Segurança: 2FA da plataforma em qualquer sessão, módulos por provedor da sessão, trava por endereço (`cf5bc8b2`)
- Túnel do GenieACS: limita a rede privada por lista da plataforma e recusa o próprio servidor (`fe11cb60`)
- Hub do agente: fecha a conexão que abusa e não lê frame grande que ninguém pediu (`cad04611`)
- Restore do backup: confina os caminhos do manifesto e roda o mysql sem comandos de cliente (`43bc2053`)
- Style-src só da própria origem e CSS externo nas páginas estáticas (SEC-07) (`c0de093d`)
- Embedded Signup: declara a conferência pública do popup nos testes de guarda (`aa3552b2`)
- Filas de saída: provedores em paralelo e sem passadas empilhadas (`08139b7b`)
- Install.sh: cria o .env já com permissão 600 (`cc6ae847`)
- Aprendizado da IA: mascara telefone, e-mail e CEP antes de enviar (`9fea5f4c`)
- Remove importação repetida do endereço do cliente (`e7c15196`)
- Rotação da SECRET_BOX_KEY passa a cobrir o documento do indicado (`f4eaf0fb`)
- Trava por conta: toda confirmação com requisição informa o endereço, e o 429 do 2FA leva Retry-After (`23099c49`)
- Cadastro público aceita nomes de provedor comuns (Giga.net, Net+, 100%) e segue barrando links com caminho (`ea5aece5`)
- Console da plataforma: login novo sem @ e remoção de operador com a mesma limpeza do painel (`842378ce`)
- Teste da remoção de operador importa o RefreshToken depois do harness (`7b641675`)
- Cadastro incorporado do WhatsApp: self-hosted aceita o painel aberto pelo Host do próprio pedido (`b1b1229e`)
- Guarda de pixels do HEIC sobe para 210 MP (fotos de 108 e 200 MP passam) (`7b316835`)
- Portal do assinante: confirmação de senha informa o endereço à trava de conta (`6719ef92`)
- Indicação: reserva do aviso vale em Postgres e MySQL (`9b043889`)
- Ajustes para a análise estática: campos do corpo conferidos como texto, nomes e leitura de tamanho (`2cef2574`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/805f940adea5...b7550ec277da)

## [1.101.0] - 2026-12-15

### New

- Inclui páginas estáticas no sitemap e no robots.txt (`d50f3cb7`)

### Fixed

- Ficha acha a ONT pelo login quando o numero do contrato no vinculo nao bate (`356df434`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/e7f4a69bc06f...9f91caad2643)

## [1.100.0] - 2026-12-15

### New

- Novo cliente avisa quando a TeiaH esta sem credito, recusou a chave ou nao respondeu (`a9cf4367`)

### Fixed

- Mensagem da TeiaH vai ao log sem quebra de linha (CodeQL log injection) (`e74b8160`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/7eaa9189c399...3a6f1a169608)

## [1.99.2] - 2026-12-13

### Fixed

- Um audio por vez no chat (o novo pausa o que tocava) e testes de rodadas anteriores movidos para onde o vitest os executa (`fcfd44f9`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/cf6a37ec6e79...d86df317b94f)

## [1.99.1] - 2026-12-13

### Maintenance

- Ver como revenda: painel da revenda somente leitura para o administrador (`27eab192`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/10ca2e0587c1...6e6dc4cbe203)

## [1.99.0] - 2026-12-12

### New

- Botao de copiar o nome do cliente no cabecalho da conversa (`c7b6fedd`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/ad033e039fc0...c02a7878acfc)

## [1.98.0] - 2026-12-12

### New

- Selo "Usando muito" nos aparelhos conectados (`50533b33`)
- Guarda a agenda do app do WhatsApp Business (wa_meta_contacts) (`e02d06e1`)

### Fixed

- Salvar 'deixar marcado o convite Indique e Ganhe' pela rota (`83d9afd3`)

### Maintenance

- Módulos: correções da análise de erros (`6242b18b`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/d317ffd3928b...aa45d451827c)

## [1.97.0] - 2026-12-12

### New

- Filtros no relatorio da revenda e CSV com clientes (`05372391`)
- Opcao de deixar marcado o convite Indique e Ganhe na janela de encerrar (`d8a3a3f5`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/f7e8b52e0496...65e35efd9a11)

## [1.96.2] - 2026-12-12

### Improved

- Modulo SGP da conversa abre mais rapido (etapas em paralelo, cache de 60 s, roteador enxuto e tempos por etapa) (`4ae69dcd`)

### Fixed

- PDF do relatorio da revenda saia em branco no tema escuro (`f4fe128b`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/4baac0b09b79...6aa93d7ee000)

## [1.96.1] - 2026-12-11

### Fixed

- Revenda sem ONT nao e deslogada pela visao geral (`c55575c7`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/2533310ad718...a987f00e4188)

## [1.96.0] - 2026-12-11

### New

- Título e Open Graph do link da revenda (Portal da Revenda) (`bee609c6`)

### Fixed

- ToastProvider na raiz do portal (tela em branco na revenda) (`77b4b405`)

### Maintenance

- Pré-visualização do link da revenda (`ccd94301`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/b75df4c0b075...b8e167adecdd)

## [1.95.0] - 2026-12-11

### New

- Link, extrato e relatório na área da revenda (`9d7682ec`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/3391604d1b64...401d70320e8c)

## [1.94.0] - 2026-12-11

### New

- Tornar revenda cliente criado só no painel (sem contrato) (`0f18546c`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/30ccd8c0af4e...419b5d7b79ff)

## [1.93.4] - 2026-12-10

### Maintenance

- Faturas pagas com comprovante e cartão Instalar como app (`86214626`)
- Portal faturas pagas: log do erro sem o valor cru (`32083d7f`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/55a26616fb3e...42a5cf69f762)

## [1.93.3] - 2026-12-10

### Improved

- Sino com cache de 30 s, espera calculada uma vez, indices das contagens e rastro dos blocos que falham; previa do convite exige whatsapp.send (`e8784010`)

### Fixed

- Foco e teclado nas janelas de encerrar e confirmar indicação, sino sem perder o foco e busca de indicações sem corrida (`4b0f74e0`)

### Maintenance

- Botão Cadastrar no SGP para cliente criado só no painel (`a66dddd4`)
- Cadastrar no SGP: login obrigatório, para a checagem de login repetido nunca ser pulada (`1e936b3c`)
- Pré-cadastro: checagem de login repetido em método próprio (`f732a7ab`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/ff0446f4b645...e72beffd30fb)

## [1.93.2] - 2026-12-10

### Fixed

- Teto contra spam no link, status travado depois de confirmar, auditoria dos links e da marca do portal (`f0b1e8b9`)

### Maintenance

- Cartão Indicação aparece também sem contrato, com explicação (`48411706`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/7d0f981b20cb...5c8d6e8d619d)

## [1.93.1] - 2026-12-10

### Fixed

- Encerrar uma vez só, janela de encerrar mantém o motivo em erro e o sino não remonta a caixa de entrada (`b54cbb61`)

### Maintenance

- Renovação da assinatura de teste em data futura (a fixa passou a contar como em atraso) (`19ffd577`)
- Renovação em 2037 (o TIMESTAMP do MySQL não passa de 2038) (`d1ba4be8`)
- Indicação: "Conferir e cadastrar" abre Novo cliente preenchido e confirma ao criar (`80551399`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/4b97ad861992...6152be78b492)

## [1.93.0] - 2026-12-10

### New

- "Novo cliente" como página (/contacts/new) (`4847aa82`)

### Maintenance

- Cadastro completo do indicado e fila "Aguardando conferência" (`f593fdd0`)
- Documento sem cadastro completo responde 409, não 404 (`1d766820`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/607633df17b8...01726c50f496)

## [1.92.0] - 2026-12-10

### New

- Link de indicação curto e limite para o link geral (`233a2199`)

### Maintenance

- Teste do bot do dono: vencimento relativo a hoje, não data fixa (`daf76a1d`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/0d5bef260ee0...6372003968f5)

## [1.91.0] - 2026-12-10

### New

- Formulário geral de indicação e link padrão do WhatsApp (`ea0508ee`)
- Registrar à mão quem indicou o cliente, na ficha do contato (`46f9f847`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/b78d8121144d...6d989efdfdd8)

## [1.90.1] - 2026-12-09

### Fixed

- PORTAL_BASE_DOMAIN sozinho não pode tirar o painel de endereço único do ar (`df295fce`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/689bf93cbfec...90865233b247)

## [1.90.0] - 2026-12-09

### New

- Entrada única da revenda e portal pronto para vários provedores (`52e8a458`)

### Fixed

- Classificar /revenda no SEO e tirar host de exemplo do código (`d8a8dc91`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/25e187883040...0ec8a6c3e3db)

## [1.89.0] - 2026-12-09

### New

- Marca do provedor no backend (nome, cor e logo) (`bcb8c339`)
- Marca do provedor no portal (nome, cor e logo) e a tela em Configurações (`745fbddc`)
- Aba Indique e ganhe do assinante (`777654bc`)

### Fixed

- Recusa corpo que não é buffer antes de olhar o tipo da imagem (`4a4d5588`)

### Maintenance

- Usa o dia de Brasília, como o servidor, para contar o atraso (`d7a6cc6e`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/d802d12fe065...2f5fea38bf3b)

## [1.88.0] - 2026-12-09

### New

- Mostra o endereço do portal nas credenciais da revenda e abre o login em modo revenda (`b68cf0f9`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/698047ed76ac...4dec42cfc434)

## [1.87.0] - 2026-12-08

### New

- Sino de avisos com atendimento, IA, campanhas, cobrança e descadastro, tudo clicável (`15baf92d`)
- Login da revenda no portal por CPF/CNPJ, sem depender de ONT (`5bfad83b`)

### Fixed

- Guarda da revenda decide pelo que o banco confirma, e cookies em Map (`0d4b1fa1`)
- Devolve o parser de cookies ao original e preserva as linhas do guarda (`1cc32277`)
- Lê só o cookie da sessão, sem montar objeto com os nomes do navegador (`df20ff3f`)

### Changed

- Uma só guarda de sessão, com a revenda como opção (`eced3e61`)

### Maintenance

- Sobe unzipper para 0.12.5 (GHSA-2756-j7rr-9464, via exceljs) (`01d203e9`)
- Mantém o log de falha da trilha na mesma linha (`e9566990`)
- Renomeia a chave da ação de redefinir credencial da revenda (`d82914ca`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/19a7f8d5c32c...ab83987e30bc)

## [1.86.0] - 2026-12-08

### New

- Aba Configurações em Indicações, com botão Editar (`bb7d2584`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/e41e523db19b...a570b01e643c)

## [1.85.1] - 2026-12-08

### Fixed

- Unzipper corrigido (GHSA-2756-j7rr-9464) via override (`24cd4d98`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/787ce4fd5dd1...f343abfe6705)

## [1.85.0] - 2026-12-07

### New

- Lembrete ao cliente atrasado (backend) (`aa6e56ee`)
- Botão Lembrar cliente no portal e modelo do lembrete nos padrões (`aacc2996`)

### Fixed

- Lembrete só marca skipped se a fila falhou; too_soon antes do SGP (`109242cd`)
- Modelo de lembrete inativo não trava o salvar; aviso acessível (`ebc31498`)
- Lembrete respeita a pausa da régua, deixa nota interna, limiter próprio e botão só com envio possível (`69521f8f`)
- Estado de carga dos modelos no cartão de padrões e docs do lembrete (`cd723c09`)
- Nota interna do lembrete não conta como atendimento humano (`251d1269`)

### Maintenance

- Desenho e plano da fase 2 (lembrete ao cliente atrasado) (`5bd21510`)
- Corrida do aviso de indicação e data sem frações no MySQL (`8cc90bdb`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/a7381e4da4b2...719813e9f545)

## [1.84.0] - 2026-12-07

### New

- Esquema das indicações com confirmação e das revendas (`883efbbd`)
- Regras puras de comissão e janela (`d21135d8`)
- Confirmar indicado e conceder mensalidade grátis (`bc9f6ebe`)
- Comissão por fatura paga (evento e conferência diária) (`d89b772f`)
- Gestão de revendas e acerto de comissões (`571a8c7e`)
- API do painel da revenda no portal (`9ff7dbfa`)
- Telas do operador (confirmar, conceder, revendas) (`166bec7b`)
- Aba Minha revenda no portal e documentação (`fc77b5d9`)

### Fixed

- Dossiê sem contratos dos clientes da revenda e retenção das tabelas de revenda (`9c758c60`)
- Um contrato confirma uma indicação só (índice único) (`0608f7af`)
- Comissão paga de novo após estorno, clawback retido e aviso de lista cortada (`aaeded52`)
- Leitura do valor no SGP com concorrência, prazo e prioridade aos atrasados (`6b2ef660`)
- Revenda por qualquer contrato, tiles sem filtro, validacoes (`76219d43`)
- Rótulo de prazo sem número fixo e ordem da aba de revenda (`c0e3d333`)
- Acerto da revenda confere o valor mostrado e edicao das taxas de uma revenda (`3fb73e8c`)
- Mesma pessoa, revenda suspensa e status won/rewarded fora do PATCH (`62dbff81`)
- Dia de Brasilia nas regras da revenda e padrao de fatura sem multa/juros (`70ef6edb`)
- Exclusao do cliente tambem apaga a indicacao pelo contrato confirmado (`e552096f`)
- Livro da revenda nao some em cascata e varredura de tenant cobre vinculo e livro (`6fd668d3`)
- Higieniza valores nos logs (CodeQL log injection) (`1d2b44f2`)
- Mais logs higienizados (CodeQL) (`41f2eda7`)

### Maintenance

- Id do insert portável entre bancos (`632015e2`)
- Data de fim dentro do limite do TIMESTAMP do MySQL (`e6210618`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/f41778526a93...f2efdf0de812)

## [1.83.0] - 2026-12-07

### New

- Encerrar exige motivo (nota interna) e permite enviar convite Indique e Ganhe (`88229b7f`)

### Maintenance

- Ajusta testes do inbox ao motivo de encerramento e placeholder de exemplo (`357d299d`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/41877d82d4d5...2ebf83f8fa36)

## [1.82.0] - 2026-12-07

### New

- Símbolo padrão e ícones do app passam a ser a logo C1 (`2fc31ab9`)

### Maintenance

- Programa de indicação (cliente e revenda), rascunho (`4882df07`)
- Decisões de comissão, janela de 24 meses e fases (`5548fe39`)
- Plano de implementação do programa de indicação (`70dff657`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/c60b4e115201...45bb0c212c94)

## [1.81.2] - 2026-12-07

### Fixed

- Usa a logo enviada no topo e no rodapé da página inicial (`57ff6945`)

### Maintenance

- Pacote da logo escolhida (C1) (`87f18550`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/c0b331ac9e15...5d7d43fd0bd2)

## [1.81.1] - 2026-12-07

### Maintenance

- Opções de logo para o novo padrão (`664ca629`)
- Logo sem .com.br nas opções (`2a195c7b`)
- Opção C com as cores da D (duas versões) (`ad477b65`)
- Artes da logo TR69 (C1 e C2): ícones, logos, favicons, PWA, OG e avatar (`1933b5e9`)
- Aba Não lidas também lista o cliente esperando resposta de atendente (`e28e651b`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/caab6eb2fbde...96c7bd88dc4a)

## [1.81.0] - 2026-12-06

### New

- Telas Meu Wi-Fi (força da senha) e Aparelhos conectados (`8aa4a422`)

### Fixed

- Erro de faturas aparece só na aba Início no celular (`2fd4cdf3`)

### Maintenance

- Instalador não trava mais em ambientes com rm-guard no PATH (`eaf911f1`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/078b95bfa811...8561d8a56da5)

## [1.80.0] - 2026-12-06

### New

- Diagnóstico automático no detalhe do equipamento e régua de sinal (`4b5a9cd5`)
- Portal do assinante em abas no celular — Início, Wi-Fi, Faturas e Ajuda (`e7bf1501`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/6b263b872b48...09e115c9d9e8)

## [1.79.0] - 2026-12-06

### New

- Portal do assinante — veredito da conexão no topo, em linguagem leve, com régua de sinal (`d2c22bbb`)
- Portal do assinante — veredito da conexão no topo, em linguagem leve, com régua de sinal (`be3fe350`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/f3b14be4262d...134e32a6109a)

## [1.78.0] - 2026-12-06

### New

- Redesenho fase 1 — tema cobalto/tinta, fontes, menu em grupos, busca Ctrl K, régua de sinal (`46defe02`)
- Redesenho fase 2 — faixa de atenção, tapete de ONTs por caixa, tendência de sinal (`f58a9b7b`)
- Configuração em 5 grupos na fileira de abas (`4f5db1be`)
- Redesenho fase 3 — etapas nomeadas no primeiro acesso, vitrine em tinta/cobalto, rótulos sem caixa alta (`165fe95a`)
- Redesenho fase 3 — etapas nomeadas no primeiro acesso, vitrine em tinta/cobalto, rótulos sem caixa alta (`0c43fcac`)
- Vitrine em layout claro — hero com tapete de ONTs, faixas em tinta, planos sobre névoa (`0c268630`)

### Maintenance

- Proposta visual de redesenho (mockups de todas as telas) (`cb750147`)
- Espera o link de senha de fato copiado em vez de um aviso genérico (`f78d7ca4`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/360a778a5694...30e03fc7601d)

## [1.77.2] - 2026-12-02

### Maintenance

- Módulos por pessoa: Quem pode usar (administrador) e Meu menu (cada pessoa) (`2b827439`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/def984c24980...a1c1220f0797)

## [1.77.1] - 2026-12-02

### Maintenance

- Ícones dos filtros da lista com cor e desenho novos (`3b4e85bd`)
- Opção Mostrar grupos (aba Grupos, autor por mensagem, sem bot/IA/régua em grupo) (`2fb1aac2`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/44801060b059...3e2ef6c6521d)

## [1.77.0] - 2026-12-02

### New

- Nome da agenda do app preenche conversa sem nome (B5) (`b2cf44be`)

### Fixed

- Ws 8.23.1 (GHSA-37g9-w4hg-h9qr) (`c0d6813a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/5983c0e384d7...401c0b2de9de)

## [1.76.0] - 2026-12-01

### New

- Importa o histórico do app da Meta sem reabrir nada (B4) (`64431c00`)

### Maintenance

- Mensagem nossa não dá nome ao contato; limpa conversas com o nome da empresa (`e6401dfe`)
- Ws 8.23.1 (aviso GHSA-37g9-w4hg-h9qr, auditoria de dependências) (`987bb9ab`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/c27326ad1470...3cdf4dc393db)

## [1.75.0] - 2026-12-01

### New

- Ponte da Meta trata o eco do celular e account_update (B2) (`16192e34`)
- Mídia do eco do celular baixada pela Graph (B3) (`cf528c92`)

### Fixed

- React-router 8.5.3 (avisos GHSA-2rq8-3rm6-2w8f, GHSA-qhgm-jj2j-75wj, GHSA-mjj8-rxh9-q8f5) (`62a0818d`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/13492d7883dc...8e9f1e487207)

## [1.74.4] - 2026-12-01

### Fixed

- Sobe react-router 8.3.0 -> 8.5.3 (npm audit) (`9e6a8bf6`)

### Maintenance

- Avisar leitura da conversa ao WhatsApp (ao abrir ou ao responder; desligado por padrão) (`b89273d9`)
- Tipo do modo de leitura no formulário do WhatsApp (corrige o build) (`de0078f8`)
- Migrações: 0158_wa_read_sent depois da 0157 (ordem crescente) (`2c587ee6`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/7ca2062dfcd3...0a827f5787c2)

## [1.74.3] - 2026-11-30

### Maintenance

- Módulos: SGP, Asaas, TeiaH e FocusChat no registro e página de configuração de cada módulo (`d5690b97`)
- Módulos: traduções dos 11 idiomas e teste da página do módulo (`23315928`)
- Teto por hora (provedor e conversa); mídia: cota de disco e limite de downloads; doc do token do webhook nos logs (`0a7d74fb`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/b7778bb313c0...11e1c6cfaacd)

## [1.74.2] - 2026-11-30

### Maintenance

- Avisos sem duplicar, campanha e distribuição condicionais, auditoria, limites de uso e validações (`75982fcf`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/4077c4d9aaf6...6f5a45fd1226)

## [1.74.1] - 2026-11-29

### Maintenance

- Webhook aceita mídia grande só com token, anexo com nome único, número da Meta de outro provedor recusado (`8d864158`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/b0627c9ce90e...1a9e6d06551e)

## [1.74.0] - 2026-11-29

### New

- Link do e-mail de contato na aba Sobre (`92b4edbd`)

### Maintenance

- Dados pessoais: CPF mascarado na lista de inadimplentes, chave da IA fora da exportação, links fora do histórico da IA (`60c6a2de`)
- Módulos fase 2: planos, contratação avulsa e matriz no Console (`326f3e24`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/0d2430aa909e...215975c95fc1)

## [1.73.0] - 2026-11-29

### New

- Busca por CPF na lista, sem expor o CPF (`ef3851f7`)
- Foto em Minha conta e na Trilha de auditoria (`36b96117`)
- Diálogo do painel no lugar do confirm() nas telas do provedor (`c910bf1b`)
- E-mail de contato nas páginas estáticas de privacidade e termos (`a7ac4a60`)

### Fixed

- Remover um número apaga a mídia dele do disco (`525ae2c0`)

### Maintenance

- Política, termos e exclusão de dados para o WhatsApp oficial (Meta) (`dc93a49e`)
- Consulta de contratos por CPF conta como tentativa e mascara o endereço; IA limita ferramentas por turno (`9477b497`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/da1ca8330bbb...f4977ee5ac94)

## [1.72.1] - 2026-11-29

### Maintenance

- Não perturbe vale na hora de sair, SAIR do cliente não é desfeito, registro pós-envio repetido, reenvio só do que nunca saiu (`bcd95592`)
- A falha semeada para o reenvio não tem external_id (só o que nunca saiu é reenviável) (`dd56c725`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/5622d1753346...53c37a13dbee)

## [1.72.0] - 2026-11-29

### New

- Link dos Termos de Serviço no portal do cliente (`57dd1e37`)

### Maintenance

- Limite diário de chamadas automáticas (dia no fuso do provedor) e campo na aba Chatbot (`b0c0d9a8`)
- O bot reserva a mensagem recebida antes de responder (vale entre processos) (`d7d5742f`)
- Configurações > Módulos: ligar e desligar recursos do painel (fase 1) (`e6ad61ff`)
- Módulos: troca de módulo por PUT /api/modules com o código no corpo (`707e00ac`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/ebbf9d68f483...237af66eddc8)

## [1.71.0] - 2026-11-28

### New

- Link dos Termos de Serviço no rodapé da landing (`d88f4452`)
- Ponte de eventos da Meta em modo sombra (B1) (`d7f053e2`)

### Fixed

- Ponte da Meta confere o token sempre e usa byteLength (`c8ba1f00`)

### Maintenance

- Aba Não lidas com contador (como no WhatsApp) no lugar da faixa de clientes esperando (`686c29aa`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/612a96ba5396...362112bbbe69)

## [1.70.0] - 2026-11-28

### New

- Link dos Termos de Serviço na aba Sobre e no cadastro (`42fd112f`)

### Maintenance

- Desenho da ponte de eventos da Meta para a coexistência (`e270c48c`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/de3cc1f2a690...e1f24f52542d)

## [1.69.4] - 2026-11-27

### Maintenance

- Mídia recebida confere os bytes; IA pausa após tempo esgotado (`ca889861`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/98166028e406...d3ff41c3902d)

## [1.69.3] - 2026-11-27

### Maintenance

- Código 2FA e aviso de Wi-Fi do portal passam por conversa sem contato; número de alertas não é marcado (`774b028f`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/b457f6918de6...9bd91f971f7b)

## [1.69.2] - 2026-11-27

### Maintenance

- "Encerrar sem enviar nada" — cliente só recebe cobrança ou resposta se escrever (`19e72028`)
- Rota allow-contact entra na varredura de ids (`9e9158e1`)
- Botões do Módulo SGP (Abrir no SGP, equipamento, chamado) em verde (`71e63122`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/f20355715509...85a8ab3c8e3d)

## [1.69.1] - 2026-11-25

### Maintenance

- Limite diário de mensagens automáticas e ritmos padrão mais lentos (`04767a0d`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/8678a91dba5b...4deb5d86c352)

## [1.69.0] - 2026-11-24

### New

- Cadastro guiado do número oficial no backend (Embedded Signup, fase 1) (`ca0c5af2`)
- Popup do Embedded Signup devolve o resultado ao painel (fase 2) (`f5ba2010`)
- Botão Conectar com a Meta e status da coexistência na tela (fase 3) (`36826b1b`)

### Fixed

- Guardas de escopo, varredura de ids e lista de compartilhamento (`c0598c8c`)
- Corrige os 4 alertas do CodeQL (regex polinomial e HTML) (`c0568520`)
- Build indisponível responde em JSON, não em HTML (`7ce4bf9e`)

### Maintenance

- Plano do cadastro guiado da API oficial (Embedded Signup) (`7b5ad290`)
- Cadastro guiado do número oficial na tela de verdade (`6c599609`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/f05c8e7507e6...07c63d468d4b)

## [1.68.0] - 2026-11-24

### New

- Página estática pública de Termos de Serviço (`dff6b3b4`)
- A página de status vira a de instruções de exclusão de dados quando não há código (`1013fc5b`)
- Link da página de exclusão de dados na aba Sobre (`36a855f1`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/86aa781f9d01...cb9e1c7ee03c)

## [1.67.0] - 2026-11-24

### New

- Avisos aos clientes pelo Telegram, além do WhatsApp (etapa 2) (`3ab08fb9`)
- Respostas automáticas do bot de clientes (etapa 3) (`1a827b87`)
- Card do Messenger em Configuração → Integrações (`c01e641f`)

### Fixed

- Logs do bot de clientes sem dado do cliente nem do erro (`21def6d6`)

### Maintenance

- Wait for message and unread count before reading the inbox (MySQL race) (`3211c2e0`)
- Botão "Ver consulta guardada" na ficha, sem custo e sem limite de data (`4fa7031a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/1113c44a1f5d...2c47e79e70f8)

## [1.66.0] - 2026-11-23

### New

- Callbacks de desautorização e exclusão de dados do Facebook (`bc209c67`)
- Botão Reenviar para a resposta que falhou (`c04e60fe`)
- Baixa e guarda o anexo recebido; imagem aparece na conversa (`b051e5f7`)

### Fixed

- O log da falha do anexo não imprime texto vindo de fora (`bfff10b5`)
- O log da falha do anexo só usa motivos fixos (`7a170f8f`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/62b656c1bbb9...5c6e286475e0)

## [1.65.0] - 2026-11-23

### New

- Caixa de atendimento do Telegram dos clientes (etapa 1) (`a8191b24`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/832d38b0cedd...89ddfa308d2d)

## [1.64.0] - 2026-11-23

### New

- Fila de reenvio das respostas (`af097e63`)
- Login do Facebook para conectar Páginas (`f1aa1b30`)

### Maintenance

- A segunda mensagem do teste de ordem leva created_at como o modelo grava (`1ab39c42`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/a2bc911dc783...9c2a601b2da2)

## [1.63.0] - 2026-11-23

### New

- Ícones no menu lateral e seção das Configurações na URL (?sub=) (`4dec4a32`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/1a09708d6c36...ab94e3359ba4)

## [1.62.0] - 2026-11-23

### New

- Menu lateral agrupado no console e submenu de Configurações com grupos (`d1d1a07b`)
- Confirmação à pessoa depois do vínculo por link (`c6248310`)

### Maintenance

- Testar em cada número e e-mail da lista e cartão com o estado dos canais (`e4a0e64c`)
- Alterações não salvas, intervalo em minutos e resultado completo da varredura (`256bba9b`)
- Afiliados considera só texto visível (o menu do celular repete 'Afiliados') (`0e7ee1d6`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/3a2a083efbc6...fb644c991225)

## [1.61.0] - 2026-11-23

### New

- Vínculo automático por link (?ref=) (`d608c9c1`)
- Prévia da última mensagem na lista de conversas (`451f3f60`)
- Link da política de privacidade na aba Sobre e no cadastro (`988ffae5`)
- Link do Messenger nas cobranças do WhatsApp ({{link_messenger}}) (`72f9ef19`)
- Card e aba do Telegram em Configuração → Integrações (`c53c17c2`)

### Maintenance

- Pedido de fatura só entrega a fatura dentro do prazo e pergunta se quer receber agora (`5b33bab4`)
- Log do erro da fatura antecipada passa por logSafe (CodeQL) (`2b360048`)
- I18n(telegram): traduz as chaves do bot de comandos em 10 línguas (`f54c5eed`)
- Declara o Messenger na lista de compartilhamento (`f0b72940`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/ab8518cb3aa1...a9d503e95edb)

## [1.60.0] - 2026-11-22

### New

- Tela do Messenger (caixa de entrada e Páginas conectadas) (`d1c21278`)
- Vínculo da conversa com o assinante (`deec2517`)

### Maintenance

- Registra a tela no plano (`b75cacc1`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/01e764f1a406...6cd48946f9c9)

## [1.59.0] - 2026-11-22

### New

- /reboot com confirmação por botão e auditoria (`39770403`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/a5c42b4b2197...71ebc77ae870)

## [1.58.0] - 2026-11-22

### New

- Fase 1 — webhook, entrada, envio, conexão de Página e LGPD (`00c7a529`)

### Fixed

- Só devolve desafio numérico na verificação do webhook (`06ef6e69`)

### Maintenance

- Declara o webhook e cobre as rotas com id na varredura de provedores (`4ebc2f7d`)
- Registra a retenção das conversas e mensagens (`c2460d45`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/fa8da78dfa89...00813edb35aa)

## [1.57.0] - 2026-11-22

### New

- Dados do responsável na política de privacidade estática (`e29e796b`)
- Bot de comandos da equipe via webhook (`cffb30d3`)

### Fixed

- Não registrar valores do usuário nos logs do bot (`ba5e6dbe`)
- Logs do bot sem nenhum dado de erro (`c70ecd43`)
- Declara a rota do webhook na cobertura de rotas e troca o DELETE por POST (`06e1ebd1`)

### Maintenance

- Fixa o instante do aparelho vivo no teste de histórico (`ab378dc5`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/c667e1ead895...9844a27db90d)

## [1.56.1] - 2026-11-21

### Maintenance

- Salva o resumo agrupado, nomeia o número inválido, recusa sem add-on e prende os limites das regras (`b67af595`)
- Plano de integração com Messenger (`c756c81d`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/c5901802de10...c035f539bd0b)

## [1.56.0] - 2026-11-21

### New

- Erro ao anexar mostra o status e o motivo do servidor quando não há código conhecido (`59f0619f`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/18dff8fb5014...fbf8caf348ba)

## [1.55.0] - 2026-11-20

### New

- 2FA por código de WhatsApp nas ações sensíveis (`efb8a92a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/ff3a6fc9f5ee...19a6f69074e8)

## [1.54.0] - 2026-11-20

### New

- Página estática pública de Política de Privacidade (`3aa72258`)

### Fixed

- Quedas em massa passam a ser detectadas mesmo sem canal de aviso pronto (`a020c91f`)

### Maintenance

- Contagem como número (Postgres devolve string) (`ee0fbe92`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/e21797706642...db9f0b377b77)

## [1.53.0] - 2026-11-20

### New

- Números de plantão e e-mails adicionados um a um (`30a1f14a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/43152b545886...7dbc73ea90ce)

## [1.52.0] - 2026-11-19

### New

- Aviso de cliente esperando com resumo do que ele quer e link (`f061eb09`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/46cc705b5534...5754351bfb42)

## [1.51.0] - 2026-11-19

### New

- Mensagem de timeout, setas nos grupos e menus, carregando/erro com tentar de novo (`0461e573`)

### Fixed

- Respostas atrasadas, foco do diálogo de encerrar, menu de número e ajustes pequenos (`a5efe02c`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/d174296a01f2...ffd01c26ac6c)

## [1.50.3] - 2026-11-19

### Fixed

- Abrir conversa no número certo (conectado, sem corrida) e menu de número com permissão de leitura (`153db258`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/b90c7a2a83e6...3d3707043635)

## [1.50.2] - 2026-11-18

### Fixed

- Fila por conversa, prazo total, pausa após chave/saldo, retry sem mídia, trava de preço mensal e base de conhecimento (`e58b95a8`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/b0d40da0f358...0e7fef156654)

## [1.50.1] - 2026-11-18

### Fixed

- Trava de rolagem compartilhada e teclado do iPhone mais robusto (`c914bfd0`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/5f994c1addac...2982de2280b9)

## [1.50.0] - 2026-11-18

### New

- Aviso de GenieACS fora em todas as telas e saúde por provedor no console (`95688c9b`)

### Fixed

- PIX e CPF não vão ao provedor de IA; texto da IA mascarado; log seguro; ação feita não se perde (`ed71038b`)
- Falha de conexão vira uma linha curta no log e aviso no painel (`1de7a6e8`)
- Erro logado pelo ACS fica numa linha só; teste escapa todo & (`ea07f054`)
- Linha inteira higienizada e prewarm cita o id do provedor, não o slug (`6405548c`)
- Higienização na forma que o CodeQL reconhece (`1ede271e`)

### Maintenance

- Corrige vulnerabilidades do npm audit (`c7aac0e6`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/a27f567177b0...25f8ba28af7d)

## [1.49.0] - 2026-11-18

### New

- A planilha leva o filtro do SGP, como a lista (`fec68e53`)

### Improved

- Filtro do SGP aplicado no servidor, antes da paginação (`19e26697`)
- Webhook responde antes do bot; processamento em fila por conversa (`10285fa0`)
- Uma leitura da frota por provedor com a projeção unida (`f0c67f22`)
- ACS filtra quem já tem a tag ($nin) (`ba78f4fd`)

### Fixed

- Bot responde cada mensagem de uma rajada; trava por answers_message_id (`6c07efc9`)
- Volta travada do bot não segura a fila da conversa para sempre (`d2644777`)
- Ação do operador lê a frota na hora; auto-tag cai na leitura inteira se o ACS ignorar o $nin (`bab7a4dd`)
- Conferência zerada também cai na leitura inteira (`10165aa1`)

### Maintenance

- Prazo da tarefa travada na fila de entrada (`6d08b097`)
- Espera da outra conversa por tempo, não por voltas do laço (`dccad588`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/971f72adfc7b...f2d1863fc3bf)

## [1.48.1] - 2026-11-18

### Fixed

- IPhone — volta ao topo ao fechar o teclado mesmo com a página travada (`fa09e267`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/ef2836743e75...e9dd9a6d4b90)

## [1.48.0] - 2026-11-18

### New

- Foto do usuário logado no menu lateral (`c6d3a357`)
- Tipo de problema ao abrir chamado e aviso ao cliente (`7c480f72`)

### Improved

- Leitura ao vivo só retoca os pontos e para com a aba escondida (`94018893`)
- Leituras periódicas param com a aba escondida (`6fb279c9`)
- Contrato do SGP vem com a página, sem baixar /sgp/links inteiro (`41802377`)
- Dicionário inglês também sob demanda, fora do chunk de entrada (`846b081f`)
- Leituras de frota compartilhadas, agendador com vagas por provedor (`50894587`)
- Índices compostos das consultas quentes (0141) (`7f54c0bc`)
- Estatísticas do planejador com PRAGMA optimize (`725fceff`)
- Lista "esperando agora" memorizada por provedor (~30 s) (`973d8066`)
- Coleta lê só o último dia e o rollup grava em lote (`ee66b703`)
- Lista de contatos e candidatos de webhook memorizados (`e7d372e0`)
- Vínculos e aparelhos afetados em lote (`b02dde6e`)
- Prévia da planilha lê as fichas em lote (`0cbdc304`)

### Maintenance

- React, DOM e roteador num chunk próprio (`eba5c9ce`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/1874285ca84b...0fc1b976a433)

## [1.47.4] - 2026-11-18

### Fixed

- Teclado do iPhone — base de altura, reavaliações atrasadas, rede de segurança e diagnóstico persistido (`f729c323`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/e503cfe2fbd1...682bc66432e4)

## [1.47.3] - 2026-11-18

### Fixed

- Caixa de escrever sem barra de preenchimento automático do iOS; histórico no ?wadebug=1 (`4ae816d8`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/2e13a9617b30...fda513c82b7e)

## [1.47.2] - 2026-11-17

### Fixed

- Teclado do iPhone não empurra mais a caixa de escrever (`20db6960`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/de10f87e363f...03a4e9c0d2ef)

## [1.47.1] - 2026-11-17

### Fixed

- Aba Assinaturas — crédito no desconto, prévia do estorno, recarga sem desmontar o painel (`a1dffd0b`)
- Trocar a chave do Asaas não muda o ambiente de carona (`ba789f43`)
- Conexão ilegível pode ser substituída inteira (`e9904d8c`)
- Passo do erro e vencimento da prévia batem com a tela (`596f80fd`)
- Retenção apagada não vira 0 e envio interrompido sem "0s" (`d56d9f41`)
- Reconsulta não apaga a edição e salvar descarta a prévia velha (`1d1d573a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/d5f9d21c4e58...3ef13c029f0c)

## [1.47.0] - 2026-11-16

### New

- Escolher o número do provedor ao clicar em Conversar (`352b9821`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/779ea42eb9f4...1c59a6420800)

## [1.46.0] - 2026-11-16

### New

- 2FA obrigatório para quem opera a plataforma (`bf8d779f`)

### Fixed

- Com o carimbo exigido, só vale a assinatura sobre <timestamp>.<corpo> (`329a243c`)
- O cadastro público não diz mais se um e-mail tem conta (`f600946d`)
- Só o cadastro da plataforma escreve no catálogo padrão da caixa (`72e89ff5`)
- O log do cadastro com e-mail tomado não leva nada do pedido (`ccfecf3d`)

### Changed

- As recusas do login em funções próprias (`1c54e49f`)
- O formulário conferido numa função própria (`4bb852ff`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/4ae64d6f87b8...c61e69e96213)

## [1.45.1] - 2026-11-16

### Fixed

- Sessões, NPS/convite, corridas de resposta e formatação (`babee8a7`)
- Cobrança removida não fica em aberto, e evento/página atrasados não desfazem o fechamento (`2cbab88e`)
- Trava de preço, segundo lead, add-on na classificação e copiloto na conversa certa (`67c48c30`)
- A trava de preço não libera o valor que o cliente chutou (`ef88ce74`)
- Prazo do S3 por inatividade, não pela transferência inteira (`8d26af03`)
- Dias do lembrete contados no calendário de São Paulo (`0ab20ca8`)
- Falha do provisionamento não derruba o resto da passada (`5707ad8d`)
- O upload do host espera a vez em vez de pular em silêncio (`53638e2c`)
- Execução tomada com UPDATE condicional (`3f1a83e4`)
- Backup interrompido no meio vira falha e o dia é tentado de novo (`cb92e3f6`)
- Não embrulhar resposta 204/205/304 do S3 num Response com corpo (`45f052d4`)
- Incidente de queda em manutenção não fecha com "normalizado" (`fdfedd48`)
- Queda em massa julga o cliente pelo último equipamento a informar (`fc317ab9`)
- RX do TR-181 (OpticalSignalLevel) em milésimos de dBm (`1eee6825`)
- Página da URL preservada e releitura após Solicitar Inform (`84f4b28c`)
- Solicitar Inform não empilha leituras na fila de ONT inalcançável (`e9ffc8c1`)
- Reimportar a planilha depois do Excel não corrompe CPF e WhatsApp (`d5bef87f`)
- Curingas do LIKE escapados em vez de removidos (`3b895e7e`)
- Reconciliação não engole o segundo bloqueio do mesmo contrato (`04e3f281`)
- Sinal e temperatura do assinante pela mesma leitura do painel (`407897b2`)
- Auto-indicação e duplicata comparam com e sem o nono dígito (`020a66d3`)
- Fila da ONT descontando a própria tarefa mesmo sem id na resposta (`4bab8c3f`)
- Leituras ganham teto de 30 s para a lista de conversas não parar de atualizar (`45437b38`)
- Falha do provisionamento no log sem quebra de linha (`15b72cb2`)
- O log da falha do provisionamento leva só o tipo do erro (`91aaf272`)
- O log da falha do provisionamento não leva nada do erro (`6a36bddb`)
- Chave da reconciliação pelo último evento do contrato, não por horário (`b73a5e83`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/12c194a7c02f...2a0311eaff14)

## [1.45.0] - 2026-11-16

### New

- Cliente urgente e irritado entra no alerta de espera na metade do tempo (`86a06b09`)

### Fixed

- Senha repetida trava a conta, instalação fechada no SaaS e mais (`b67e95a9`)
- Convite morre com a autoridade de quem o cunhou; servidor WhatsApp da caixa só pelo admin da plataforma (`87362c28`)
- Token de verificação da Meta da caixa só para o admin da plataforma (`57c18f49`)
- Aceite de convite não revela contas e ativar 2FA pede a senha (`5def020f`)
- O erro do envio da redefinição vai ao log só pelo código (`348bde88`)
- A rota escolhe entre conta nova e conta existente (`2593de3c`)
- Aviso de link sem endereço do painel sem o propósito do bilhete (`5c313f97`)

### Changed

- As recusas do aceite em funções próprias (`07ae627a`)

### Maintenance

- Split SGP, WhatsApp and Chatbot integration pages into tabs (`6792aa81`)
- Código de instalação de teste sem cara de segredo (`8c1c6d4a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/a51b633661bd...4001f006bac2)

## [1.44.0] - 2026-11-15

### New

- Painel Uso da IA (chamadas e tokens por tarefa) (`6f92216c`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/bdbe5113f1a9...abc7812d76fc)

## [1.43.0] - 2026-11-15

### New

- Classificar conversas sozinho (assunto, urgência e humor) (`4896d35a`)

### Fixed

- Log da classificação passa por logSafe (CodeQL: log injection) (`52edbf18`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/d9522256b47a...d9980da7a83d)

## [1.42.0] - 2026-11-14

### New

- A IA lê fotos e PDFs que o cliente manda (opt-in, só Claude) (`91f57544`)

### Maintenance

- Open settings on Integrações tab and list it first (`c3460f66`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/2ea0df63734b...87c227b69066)

## [1.41.0] - 2026-11-14

### New

- Copiloto do atendente: resumir a conversa e reescrever a resposta (`83214724`)

### Fixed

- O que um provedor faz com a equipe não derruba a pessoa nos outros (`714564ce`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/47a5fcf0d616...041f3dc29611)

## [1.40.0] - 2026-11-13

### New

- Apelidos de cada lugar em "Onde você atende" (`63cc51f6`)
- Logout revogável, troca de senha pelo assinante e aviso de troca de Wi-Fi (`18e0338e`)
- Base para o Claude: cache de prompt, uso por tarefa e modelo rápido (`428c8ac5`)

### Fixed

- Não registra o nome da ação no log de falha da auditoria (CodeQL) (`bb085df4`)
- Notificações do aparelho não ficam com quem saiu (`4b752d37`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/bb2afdd35a0e...92bc82870a07)

## [1.39.0] - 2026-11-12

### New

- Trava de preço inventado para quem ainda não é cliente (`c8223d8c`)
- Redes Wi-Fi visíveis configuráveis e senha admin do ONT mascarada no detalhe (`f6532ed3`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/b5bf202050ba...d675712faeb4)

## [1.38.0] - 2026-11-12

### New

- Busca de operadores e diálogo do painel no lugar do confirm() (`b5c7be0e`)
- Foto do operador (backend) (`497c0139`)
- Foto do operador (tela) (`bd512d34`)
- Botão para a IA sugerir (ou melhorar) a resposta de um item da base (`3b820f9a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/e874a8fd887f...6a0858ca67e6)

## [1.37.0] - 2026-11-12

### New

- Cidades em que cada plano está disponível (`f22318ab`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/40afc9df5809...80fc204206e5)

## [1.36.0] - 2026-11-12

### New

- Tela para editar o cadastro da equipe (CPF, contato, endereço, trabalho) (`39ccd57c`)
- Melhorias da aba Acesso da conta — confirmação no painel, sair dos outros, avisos (`f24b7558`)

### Fixed

- Editar plano ou item da base abre o formulário no próprio lugar (`91f04cef`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/0c1402b2cd59...bd3cb79b4dae)

## [1.35.0] - 2026-11-12

### New

- Sugestões da IA para a base de conhecimento, com aprovação (`8ce33815`)
- Sugestão com espaço a preencher entre colchetes não ativa sem edição (`92e1c070`)

### Fixed

- Log das sugestões não carrega texto de fora sem tratar (`f5b77156`)

### Maintenance

- Conta só as sugestões desta venda (`8a12180c`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/349c7bc142d5...d8eea2c3ac8f)

## [1.34.0] - 2026-11-11

### New

- Trava por conta, auditoria e reautenticação no portal do assinante (`7db53341`)

### Fixed

- Separa o sufixo key$ da regex de segredos (CodeQL) (`d033a05a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/6158d0fa2984...d77cd7acf59d)

## [1.33.0] - 2026-11-11

### New

- Cadastro da equipe (CPF, contato, endereço, trabalho) e edição de login (`0a7b2b6e`)

### Changed

- Consultas de segurança do login sempre rodam, o corpo só escolhe a recusa (`ac93478f`)

### Maintenance

- Senhas de teste de baixa entropia (gitleaks) (`c4e82393`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/3e0785fb4495...7b8813ea74b1)

## [1.32.0] - 2026-11-11

### New

- Resultado da venda ao encerrar e relatório Vendas da IA (`1c3a6c73`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/1b22e45c5a60...2e1feb38952a)

## [1.31.0] - 2026-11-10

### New

- Base de conhecimento e cobertura para a IA de vendas (`d847f95d`)

### Fixed

- PrepararFio volta a ser exportada (`ef1a4a03`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/5dc690e57c49...5e434d8f5950)

## [1.30.0] - 2026-11-10

### New

- Catálogo de planos que a IA de vendas pode oferecer (`2dfc192b`)

### Fixed

- Registra wa_sales_plans no manifesto de dados pessoais (`74cb266c`)

### Maintenance

- Admin chooses how the phone search works (off, already consulted, paid) (`09b2f313`)
- The phone scan now answers 409 when paid search is off (`e12f718e`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/e93e45efc406...e8cd57f049ba)

## [1.29.0] - 2026-11-10

### New

- Conversa de vendas mais humana para quem ainda não é cliente (`4f99038a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/5e9fa3b09eae...5276bef77cab)

## [1.28.17] - 2026-11-09

### Maintenance

- Cliente que fala numa conversa encerrada a reabre, inclusive com a nota da pesquisa (`4531725c`)
- Admin-only spend limit, worsening alert, reconsult, WhatsApp risk badge and CSV export (`515b2b48`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/beb4e2571bcf...bb102cbcea96)

## [1.28.16] - 2026-11-09

### Fixed

- Acesso da conta — estado do 2FA, retry nas sessões, IP loopback e plural (`b9883b19`)

### Maintenance

- Lista de conversas: tira a barrinha do número; fica só a faixa de tempo de espera (`521b34bc`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/bd7d9095561f...aca20ac79603)

## [1.28.15] - 2026-11-09

### Maintenance

- Faixa de espera: só a resposta de um atendente apaga; o robô não conta (`e4351692`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/bbf02bceda59...cd888001cfc7)

## [1.28.14] - 2026-11-09

### Maintenance

- Lista de conversas: a faixa lateral passa a ser o tempo de espera (verde, amarela, vermelha) e apaga ao responder (`c3a2a140`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/9244399863c1...2e5c299c2942)

## [1.28.13] - 2026-11-09

### Maintenance

- Pergunta se manda a pesquisa de satisfação (e permite encerrar sem mandar) (`0424302c`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/e8286a6a92a3...74d8bb2015f8)

## [1.28.12] - 2026-11-09

### Maintenance

- Segurança: código de instalação (SETUP_TOKEN) opcional no primeiro cadastro (`495e9969`)
- Selo de risco nos Contatos, relatório de consultas e Novo cliente pelo WhatsApp (`23f85d42`)
- Teste do selo de risco: senha de fixture em constante; marcação do commit anterior no .gitleaksignore (`26739ea9`)
- Relatório da TeiaH: só aceita data como texto AAAA-MM-DD (parâmetro repetido chega como lista) (`5bec1e84`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/5094c1a650f9...37c23b7708a1)

## [1.28.11] - 2026-11-08

### Maintenance

- Segurança: JWT_SECRET obrigatório; o segredo de desenvolvimento só com APP_ENV=development ou test (`2873c9e9`)
- JWT_SECRET obrigatório também nos links de mídia, recibo e sonda; testes ajustados (`397690e7`)
- Testes que carregam serviços sem o harness definem JWT_SECRET (`3abfbcdb`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/f150cfe5f8a2...0bf9cd64f5b7)

## [1.28.10] - 2026-11-08

### Maintenance

- Segurança: sessão de atendimento não cria nem altera operadores e convites (`25330637`)
- Teste da personificação sem senha com cara de segredo; ignora o achado do commit anterior (`cc4a133a`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/d877eb8ab71e...7ee82863f0a6)

## [1.28.9] - 2026-11-08

### Maintenance

- Endereço na ficha e no WhatsApp, e aviso de risco no Novo cliente (`92ac1282`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/d13eef7a76e6...bc21719f5ea8)

## [1.28.8] - 2026-11-07

### Maintenance

- Barra do celular: Contatos no lugar de Topologia (`4d72d3b1`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/9091707ba1b1...3e599d4d641d)

## [1.28.7] - 2026-11-07

### Maintenance

- Barra fixa de atalhos embaixo (Operação, WhatsApp, Topologia, Configuração e Mais) (`caa7b2ac`)
- Novo cliente: consulta do endereço da instalação na TeiaH, com relatório (`e4ef5e1b`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/6c7b6b3c6521...df7c942cbb59)

## [1.28.6] - 2026-11-07

### Maintenance

- Ficha do cliente: relatório da TeiaH (PDF) num pop-up, sem consulta nova (`d262f606`)
- Teste do relatório TeiaH: senha de fixture no padrão dos outros testes (gitleaks) (`16f05467`)
- Senha do usuário de teste do relatório TeiaH vira constante; falsos positivos dos commits anteriores no .gitleaksignore (`5554cbdc`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/7a295367d059...e91880d025fa)

## [1.28.5] - 2026-11-06

### Maintenance

- Botão "Dar baixa" passa a se chamar "Receber" (`a6578fac`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/fa9a79d6d40e...59e868eaaaef)

## [1.28.4] - 2026-11-05

### Maintenance

- Botão Dar baixa sempre visível para quem pode agir (`0317dc1b`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/b6c2572319f8...599cdf869b83)

## [1.28.3] - 2026-11-05

### Maintenance

- Dar baixa manual no título (dinheiro em mãos ou Pix fora do Asaas) (`7165adf7`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/3b8122833e29...d1c934a61328)

## [1.28.2] - 2026-11-04

### Maintenance

- Faixa de quem espera: 'Ver' lista só as conversas que esperam, com chip Esperando (`c18cc3bb`)
- Tornar um telefone o principal (vira o WhatsApp) (`9ce2c3a7`)
- Telefones não quebram palavras na ficha (`4d5bf090`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/e30c0a1d84d2...14dcaaed8c16)

## [1.28.1] - 2026-11-04

### Maintenance

- Filtro Cliente Asaas (`52b9565e`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/324a4d42655d...dcf8106ae062)

## [1.28.0] - 2026-11-04

### New

- Botões do Asaas na ficha do cliente (`323f7572`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/186d7a265415...b450597a771c)

## [1.27.0] - 2026-11-03

### New

- Cliente criado pelo painel nasce sem notificações do Asaas (`4eeae3f1`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/6c71a61a98cb...dbffd49b4384)

## [1.26.0] - 2026-11-03

### New

- Checklist completo com percentual, assistente retomável e progresso no console (`9f8350e9`)
- Login com cookie seguro e sessões por aparelho (0129) (`7a40d812`)
- Backup externo cifrado em S3 compatível e teste de restauração (`28798d48`)

### Fixed

- PR #464 CodeQL alerts and review findings (`633f1d29`)

### Maintenance

- App do provedor (PWA) com notificações push (0130) (`edd19b05`)
- Adapta testes de push e e2e do PWA/onboarding ao login por cookie (`d1fdcec9`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/f16b687b911e...1da71839064e)

## [1.25.0] - 2026-11-03

### New

- Cadastro de cliente também no Asaas (fase 4) (`2cdfd0af`)
- Webhook de pagamento da conta do provedor (fase 5a) (`c896ce96`)
- Régua e campanhas cobram também o Asaas (fase 5b) (`0735a1c6`)

### Maintenance

- Vincular à mão não é mais desfeito na hora pela regra de número antigo (`64b3950f`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/8cc534ff8ba2...d188d364de6c)

## [1.24.0] - 2026-11-03

### New

- Programa de afiliados com comissão recorrente e lote mensal por Pix (0124) (`ef75d6e8`)
- Add-ons pagos (0125) — catálogo, direito, cobrança e telas (`4ecb2ee0`)

### Fixed

- Correções da revisão — porta, cobrança e Pix (`09b47eb7`)

### Maintenance

- Segurança: recusa CORS_ORIGINS=* em produção, CSP opt-in de upgrade e JWT com algoritmo fixo (`7690e680`)
- Segurança: política de senha nova (10+, sem comuns, diferente do login) e limitador da troca de senha (`0214f9c3`)
- Segurança: webhook do SGP exige carimbo de tempo por padrão nas integrações novas (`b6b78a58`)
- Segurança: redação de credenciais no logger e no console embrulhado (`0ef1a613`)
- Varredura de segredos (gitleaks) e CodeQL, não bloqueantes (`01cd5b3b`)
- Relatório da auditoria de segurança (rodada D) (`8b7008be`)
- Página de status da plataforma (0126) (`6596180b`)
- Afiliados, add-ons e página de status no navegador (`3f62be28`)
- Gitleaks ignora a senha de teste do password-policy.test.js (`f5a69e87`)
- Segurança: corrige os 13 alertas do CodeQL no PR de afiliados (`7bee45b0`)
- Segurança: webhook só por header ou ?t=, nome do cliente tratado como dado na IA, 'sim' da liberação vale 5 min (`2b9654ee`)
- Segurança: sessão do afiliado por versão e logs sem quebra de linha (CodeQL) (`086ed44e`)
- Logs com JSON.stringify e ação de auditoria sem 'password' no nome (`bf647c4c`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/5777ee1b2692...70a272adb8bb)

## [1.23.0] - 2026-11-02

### New

- Avisos da IA: chave recusada, crédito de volta e resumo diário (`5105e8f9`)
- Avisos do SGP: fora do ar, credencial recusada e desbloqueio com erro (`e58de674`)
- Avisos de operação: GenieACS sem resposta, fila travada e régua que falha (`adf4730e`)
- Bot e ficha usam as faturas do Asaas (fase 3) (`fe13d55e`)
- Avisos da plataforma: backup atrasado e certificado perto de vencer (`5fbd82f5`)

### Maintenance

- Segurança: vínculo só por CPF fica não verificado; CPF e PIX não vão para a IA (`a13da37c`)
- Novo cliente: novo contrato para quem já está no SGP; CTO vai como splitter_port (`2a98d77f`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/fcc06f9adc59...df10ca35fe98)

## [1.22.1] - 2026-11-02

### Maintenance

- Auditoria das ações sensíveis do WhatsApp: liberar, vincular, chamado, telefone, régua, campanha, opt-out, modelos e configuração (`0dc8cdf9`)
- Let a server follow new releases on its own (`f205caf1`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/9648e04194d4...a2475fdd7354)

## [1.22.0] - 2026-11-02

### New

- Importação de clientes e cobranças do Asaas (fase 2) (`103732d7`)
- Avisa a equipe quando o crédito da IA acaba (`a289cece`)

### Fixed

- Conferir cobranças sumidas pelos ids vistos, não por timestamp (`b9e35a86`)

### Maintenance

- Segurança: o robô e a IA respeitam a conversa que o atendente desvinculou (`7ed3b694`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/148a0376ec7b...5dc0f292f97f)

## [1.21.0] - 2026-11-02

### New

- Atendimento dos donos de provedor pelo WhatsApp da plataforma (`27aa1c30`)
- Reajuste de preço do plano com data de vigência (0122) (`752ddbc3`)
- Avisa a equipe quando a IA registra um interessado em contratar (`23028592`)

### Maintenance

- Exportação para a contabilidade (XLSX/CSV, envio mensal ao contador) (`ef4a015c`)
- Pesquisa de satisfação dos provedores (NPS, 0123) (`33696799`)
- Revisão: reajuste, pesquisa pelo WhatsApp, bot e recibo pelo fragmento (`a5275999`)
- E2e: reajuste agendado, exportação contábil, Satisfação, NPS e recibo públicos (`ec52d62d`)
- Open the "what's new" modal with what is new (`ddcfe0e6`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/5111f28ec960...d83be1c00696)

## [1.20.0] - 2026-11-02

### New

- Novo cliente com contrato pelo pré-cadastro do SGP (`57ea9d29`)
- Conexão da conta Asaas do provedor (fase 1) (`daa665c7`)

### Maintenance

- Módulo SGP: opção de desvincular a conversa do contrato ou do cadastro (`2b32165b`)
- Edição de campanhas antigas com lista de contratos e traduções do Indique e ganhe (`dc1541ab`)
- Indique e ganhe: tira hosts de exemplo das traduções do endereço do link (`adddcfd6`)
- Histórico de alertas da plataforma, com reenvio (`1d4749b4`)
- Métricas mês a mês, gráficos e relatório mensal automático (`de2904b1`)
- Faturas do provedor: filtros, segunda via, recibo e CSV (`da2f1e19`)
- Qualidade e limite do número oficial na Meta (`84cdc9a6`)
- Status dos modelos da Meta atualizado sozinho, com o motivo da recusa (`518a474f`)
- Editar e apagar modelos da Meta pelo painel (`d90bebaa`)
- Opt-out de marketing ("parar promoções") (`c84b8506`)
- Teste do rascunho de edição com os campos novos do status do modelo (`4ced92b6`)
- Alertas, métricas e segunda via: correções da revisão (`fe36e895`)
- Tira a chave a mais da junção com o main (`9a7b9275`)
- Botão Abrir TeiaH no cartão da TeiaH, com o endereço do painel configurável (`6720506e`)
- Dependências: atualiza body-parser, nodemailer e ip-address (npm audit fix, só o lockfile) (`9eb3b0b2`)
- SEO, AEO e GEO (head, JSON-LD, texto sem JS, llms.txt e robôs de IA) (`80728bb2`)
- Lista de compartilhamento: schema.org do JSON-LD não é destino de dado (`d04a2cff`)
- Mensagens com botões, listas e modelos aparecem no balão; tipo desconhecido diz o nome (`5b89a090`)
- WhatsApp (iPhone): a tela não some ao digitar; a página destrava com o teclado aberto (`c86afa6d`)
- Graph API da Meta passa a usar v25.0 por padrão (`8b6054c2`)
- Painel inicial (aba Início) com a visão geral da plataforma (`fc74615b`)
- Testes no navegador: Playwright, seed de demonstração e Asaas de mentira (`9c4bb9b4`)
- Régua de cobrança configurável (0121) (`f38b3f6c`)
- Troca de plano: o console segue a regra do provedor, com prévia (`fec1c4db`)
- Régua de cobrança: correções da revisão (`73519848`)
- E2e: Início, troca de plano pelo console e régua de cobrança (`f8a0abfe`)
- Teste do painel Início: datas aceitas pelo MySQL (`7dfd03a6`)
- Show contract login in the contacts contract list (`b765a066`)
- Chat no celular: Voltar do sistema fecha a conversa, atualiza ao voltar ao app, alvos de toque maiores (`88e34e8b`)
- Chat no celular: rede de segurança contra a tela escura do teclado e modo de diagnóstico (?wadebug=1) (`efb89f80`)
- Show the contract login in the equipment status card (`e9307de7`)
- Módulo SGP: buscar pelo número do contrato e mostrar CPF/CNPJ e link do SGP no cadastro sem contrato (`fbe787e1`)
- Cut a release automatically every time CI passes on main (`39275f03`)
- Pré-cadastro: importar listas do SGP, vendedor/técnico/CTO, login sem duplicar e plano/vencimento sugeridos (`16d9d80b`)
- Módulo SGP: ações esperam o vínculo do contrato e o aviso diz o que fazer (`5990549a`)
- Show the contract login in the devices list (`083e21e3`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/27abbaba882d...188922bed5e1)

## [1.19.0] - 2026-10-23

### New

- Importador da TeiaH Valid para inadimplentes cancelados (`595ff4d0`)
- Preenche o campo aluguel (equipamento em comodato) (`e2b866b7`)
- Régua de cobrança automática, com parada no pagamento (`99b967b5`)
- Novo cliente pelo CPF/CNPJ, com cadastro no SGP (`488b8c7f`)
- Novo cliente preenchido pela TeiaH quando não está no SGP (`20db9880`)
- Botão "Usar modelos prontos" na régua automática (`0d0d6d76`)
- Colocar todos no mapa pelo endereço do SGP (`ccdd4e79`)
- Isento de cobrança no painel Plano e na aba Assinaturas (`f5d94304`)
- Isento de cobrança — manter o provedor ativo sem gerar fatura (`b56f7975`)
- Botão "Duplicar" nos modelos (`1719c99a`)
- Caixa mais próxima, ligar todos, viabilidade e sinal fraco por caixa (`951a7ccc`)
- Atualizar o token da Meta de um número oficial (`1e84134c`)
- Envio pelo painel e reatribuição dos sem dono no ACS compartilhado (`da02c76d`)
- Multa, juros e desconto por antecipação nas cobranças do Asaas (`a118810d`)
- Painel cadastra o webhook da Meta; token some da tela do provedor (`4836aa7e`)
- Provedor escolhe a API de IA (Claude ou compatível com OpenAI) (`1915dbd3`)
- Preencher mensagens com sugestões e melhorar texto com IA (`e1f2c7a9`)
- Link para comprar créditos do provedor de IA escolhido (`d3e1354f`)
- Campo opcional de workspace para chaves Anthropic sem workspace (`d5d7159c`)
- Logo e favicon do sistema em Configurações > Dados do SaaS (`e7277109`)
- Botão 'Enviar e-mail de teste' para provar o SMTP do deploy (`e4e81cea`)
- Search contracts and link from the synced contacts (`0fbc7bea`)
- Link an ONT to a contract from the contract list (`eda38dd9`)
- Reduzir e converter logo e favicon no envio (`3e631fb2`)
- Ícone da tela de início do celular (apple-touch-icon) (`2e979096`)
- Desbloqueio em confiança só depois do 'sim' do cliente (`cf78af7e`)
- Show every ONT of a contract, flag wrong links, swap/unlink from the contact (`da6a2c78`)
- A IA entrega quem quer contratar à equipe comercial (`5aae051e`)
- Group the open invoices by contract with a contract filter (`0fbd1a1b`)

### Fixed

- Provedor não define a senha de quem administra a plataforma (`48af97ad`)
- Dossiê e exclusão recortam a ONT pelo período de posse (`d5f72abb`)
- Token salvo do SGP só vai para o endereço salvo (`80990280`)
- A própria senha não se troca pela rota da equipe (`da8e6dc9`)
- Provedor suspenso derruba sessões, refresh e login (`b4c0c945`)
- Tipo e nome do anexo do WhatsApp saem do arquivo gravado (`508d2a69`)
- Erro 500 não expõe texto interno sem APP_ENV (`5a353007`)
- Segredos fora da imagem e do git, e sem valor de exemplo (`85abb2f9`)
- Muro da personificação compara o caminho sem caixa (`94822eeb`)
- Cortar window.opener da aba de personificação (`83b6aea5`)
- Guarda de egresso do SGP e do Asaas usa deploymentIsShared (`f19ab3a0`)
- Ler a senha do reset-password só do ambiente ou da entrada padrão (`f70b2564`)
- Teste de conexão de banco passa pelo portão de provedor único (`b1c3e409`)
- Mudar o segundo fator derruba as outras sessões (`3cdaf520`)
- Redefinir a senha do portal encerra a sessão aberta (`d8493c4e`)
- Bloqueio por conta após tentativas de senha e 2FA erradas (`95910f5b`)
- Tela diz que a conta está bloqueada, e não que a senha está errada (`5f84b276`)
- Cliente Evolution conecta ao endereço que conferiu (`1ff44d66`)
- Não mostrar dados de outro provedor ao trocar de painel (`8456fa81`)
- Régua usa o celular do contato sincronizado do SGP (`2165904a`)
- Isento de cobrança — fatura do período volta ao desligar e corrida com a emissão (`3eb395a2`)
- "Simular hoje" roda em segundo plano, com progresso (`65210645`)
- Consulta de viabilidade abre no meio das caixas (`89d0d4ec`)
- Fechar outros caminhos de dado entre provedores na aba (`b2fd0ce2`)
- Reconhecer o ACS compartilhado por IP/alias, não por texto (`f1856b22`)
- Diagnóstico não conta instâncias de outros provedores (`b9cffa8c`)
- No ACS compartilhado, cada provedor vê só o próprio firmware (`ab7ee458`)
- Correções da revisão — cupons, lembretes, NFS-e e receita (`030eefc5`)
- Pendências entre provedores (catálogo, conflito de login, cache de slug, avisos) (`a0db36d1`)
- Integração das quatro melhorias de cobrança (`215f74e4`)
- Correções das revisões — cartão, desconto, pró-rata e suspensão (`4d0a4266`)
- Notificações do WhatsApp e sessão entre abas por dono (`071ca0f4`)
- Chave salva só vale para o mesmo endereço (`6772faf5`)
- Corrige chamadas ao Claude e à OpenAI oficial (`3a5e38e7`)
- Choose the contract whose login matches the ONT's PPPoE login (`8121722f`)
- Rolar até o formulário ao clicar em Editar modelo (`e12e19a9`)
- Confirmação do desbloqueio compara por id de mensagem, não por horário (`068384fb`)

### Maintenance

- Configurações: salvar não para mais numa chave interna (`90ffa4d0`)
- Tell the operator when "Solicitar Inform" could not reach the ONT (`99e479e0`)
- Portal do cliente: andamento da sincronização de IDs (`9738763b`)
- Bot do WhatsApp, etapa 2: identificação por CPF/CNPJ e liberação em confiança (`c633c090`)
- Exportar em KML (`dcf634b9`)
- Só um owner troca a senha de um owner (`7cd2cb82`)
- Estado ao vivo dos pontos com PPPoE (`a699fce2`)
- Dashboard, dispositivos, auditoria, plano e gráficos (`47c45396`)
- Detalhe do dispositivo e cards (`de7c5a20`)
- Configurações (`5921b05c`)
- Casca do painel, CSS global e telas de acesso (`39a60d12`)
- Portal do cliente, mapa de rede e console da plataforma (`7ab4f446`)
- Clientes e portas livres por caixa (`9e25d464`)
- WhatsApp, contatos e detalhe do contato (`926dbdf3`)
- Aba Chatbot em Configurações: opções, mensagens e horário do bot (`aa8ca76c`)
- Viewport-fit=cover e margens de segurança (`71076b45`)
- Find active contracts whose ONT went silent for days, and move the link (`a30a5edd`)
- Interactive-widget=resizes-content (`deb811b3`)
- Alerta de rompimento: caixa pequena, mensagem completa e aviso no mapa (`ca08a712`)
- Aba Integrações com configuração do Asaas (`ad4a38d2`)
- O primeiro usuário é o dono; provedor sem dono ganha dono (`be291e4b`)
- Tabela de operadores cabe no desktop (`f4973115`)
- Cobrança: Asaas configurável pelo console, criação de cliente e ciclo da cobrança (`bcb568a0`)
- Aviso de queda em massa aos clientes afetados (`15b72ae7`)
- Tabelas mais baixas em telas estreitas (`5632253d`)
- CEP da fixture só com dígitos, como a coluna guarda (`43b41b11`)
- Portal do cliente: nome do provedor inteiro no cabeçalho (`607c499a`)
- Colocar cliente no mapa, ocupação das caixas, histórico de rompimentos e como chegar (`ddb8d8d5`)
- Gráfico de tendência: id do degradê por instância (`42031f91`)
- Relatório do chatbot do WhatsApp (`8cc1d150`)
- Aviso abaixo do cabeçalho e URL do webhook sempre completa (`f2712faa`)
- Sincronização de IDs: segundo clique não ouve "em andamento" à toa; histórico ao segundo no MySQL (`1c8004b1`)
- Modo túnel por provedor e a tabela de conexão (`fb90d464`)
- Fixar actions por SHA e auditar dependências do frontend (`19790272`)
- Fixar a imagem base node:22-alpine por digest e ligar o Dependabot (`f5c21b3e`)
- Plano do provedor: catálogo, troca de plano e pagar agora (tela) (`1a8edd51`)
- "Solicitar Inform" says since when an unreachable ONT has been silent (`d5a63980`)
- Plano do provedor: rotas de troca de plano e pagar agora, e correções da revisão (`27148f44`)
- Plano do provedor: tela do downgrade agendado (`054e7c97`)
- Configuração: aba "Painel e ACS" de volta para o provedor na SaaS (`0531ae16`)
- Plano do provedor: downgrade só na renovação (`ad6acc54`)
- Dependência ws: o servidor WebSocket do agente do GenieACS (`08e6338f`)
- Modais compartilhados, rodapé do console, abas do WhatsApp (`a08b6854`)
- Modo agente, o lado do painel (`4eb53c82`)
- Agente do GenieACS: o programa que o provedor instala na rede dele (`8efc76f3`)
- Tela do agente do GenieACS: modo Agente no console e nas Configurações (`51a3042c`)
- Cartão da conexão do GenieACS: o título é o rótulo do seletor (`a60ed292`)
- Instalador do agente do GenieACS (deploy/install-agent.sh) (`339452a6`)
- O painel serve o instalador e o programa do agente (`532fdddf`)
- Proxy e documentação do agente do GenieACS (`8aaaa54a`)
- Agente do GenieACS: as duas pontas juntas, e o que a integração mostrou (`e7c2e742`)
- "Sincronizar SGP" button on the device inventory (`c294a66b`)
- Plano do provedor: esconde ações recusadas e trata agendamento travado (`ce451a97`)
- Plano do provedor: fecha as brechas de cobrança da revisão final (`eeb667ac`)
- Manutenção programada: aviso automático, silêncio dos alertas e "concluída" (`8ae8cd4d`)
- Provedor com servidor próprio na SaaS (`568e871e`)
- "Solicitar Inform" as a batch action on the device inventory (`62c6c027`)
- Aba Assinaturas (tela) (`e1f30184`)
- Rotas da aba Assinaturas (`38ba71bb`)
- Console Assinaturas: ações conforme as regras do backend, datas de São Paulo (`c9a42a25`)
- Console Assinaturas: correções de cobrança da revisão (`dcf5d2c3`)
- Prazo do PUT sem milissegundos, como o MySQL grava (`18a634f4`)
- Módulo SGP: "Enviar na conversa" em cada fatura em aberto (`9b5e08b2`)
- O Módulo SGP não cobre mais a conversa (`4e16162b`)
- Console Assinaturas: botão Estornar (tela) (`a21de376`)
- Sino na linha das abas, sem o título (`e5cabfd6`)
- Console Assinaturas: estorno de pagamento (`5074c6b5`)
- Console Assinaturas: estorno recusado por estado divergente no gateway (`21616935`)
- Correções da revisão (`6549023d`)
- Colocar no mapa: abrir na casa do cliente, pelo endereço do SGP (`287635c7`)
- Página pública com planos do banco, cadastro com plano e leads (`651e7358`)
- PLATFORM_EXTRA_HOSTS: domínio de marketing servindo como o ápice (`31c50dbd`)
- PLATFORM_EXTRA_HOSTS também sem TENANT_BASE_DOMAIN (endereço único) (`0835e8f6`)
- Página pública: hero com ilustração do painel, faixa de números, rodapé completo (`73206fec`)
- Respostas rápidas na conversa com "/" (`35e9296f`)
- Comentário do serviço de modelos: validação pela categoria final (`2d81b7d0`)
- Intervalo entre mensagens automáticas para não bloquear o número (`ef23294c`)
- Cobrança automática não enche a caixa de entrada (`b3619d6f`)
- Comparar last_message_at em segundos inteiros (MySQL) (`dc8de7cd`)
- Nome do assinante abre o cadastro na régua de cobrança (`d2817f0a`)
- Nodemailer 10.0.13 (GHSA-g57g-f23g-4646, GHSA-v53p-9fqp-m79j) (`829851c9`)
- Configurações → Dados do SaaS, usados no site (`8ae53ed1`)
- Dados do SaaS: preencher o cadastro pelo CNPJ (`f0f26d84`)
- Datas das faturas do SGP no padrão brasileiro (`99399681`)
- Módulo "Nova campanha" (avisos para grupos de clientes) (`46a6188c`)
- Variável que faltou, detalhe da campanha e não cobrar quem já pagou (`b6cf2b0f`)
- Número preso em "conectando" não bloqueia mais a resposta (`effa8414`)
- Configuração: aba Integrações com cards (SGP, TeiaH, WhatsApp, Chatbot) (`a91e847b`)
- Alerta de número de WhatsApp caído: faixa no painel e aviso à equipe (`e5c40be7`)
- Pesquisa de satisfação no WhatsApp ao encerrar a conversa (`75652d37`)
- Número oficial da Meta pela integração WHATSAPP-BUSINESS do Evolution (`7ec8ea4d`)
- WhatsApp oficial: modelos aprovados da Meta fora da janela de 24 h (`abd7f7c6`)
- WhatsApp oficial: links para criar o app, gerar o token e gerenciar modelos na Meta (`a5185316`)
- Configurações: formato da data para todo o painel e o portal (`d8ef25d6`)
- Filtro "Sem telefone" (`8805d71b`)
- Distribuição de conversas do WhatsApp entre atendentes (`b1a03b12`)
- Quedas em massa: filtros de período, situação, ponto do mapa e aviso (`6bba945a`)
- Teclado do iPhone não cobre mais a caixa de escrever (`75c1f7a0`)
- Relatório de tempo de resposta do WhatsApp (`6e0ae7c9`)
- Relatório de receita no console: MRR, recebido, estornado, em aberto, por plano e CSV (`b899ed17`)
- Isenção de cobrança com data de fim (0091) (`e436229f`)
- NFS-e pelo Asaas: fila, emissão pelo agendador, webhook e console (`7fceb5d1`)
- Cupom de desconto na assinatura (migração 0093) (`ecd57c88`)
- Régua de lembretes de cobrança (antes, no vencimento e em atraso) (`ea1a52c0`)
- Modelos da Meta com mídia no cabeçalho e botão de URL dinâmica (`fc73ffcd`)
- WhatsApp oficial: relatório de modelos da Meta enviados por mês (`10c075a0`)
- Alertas técnicos: sub-abas "Quedas em massa" e "Configuração" (`da992c06`)
- WhatsApp oficial: criar modelos da Meta pelo painel (`2663ac48`)
- Prazo no segundo inteiro no teste de expiry_warned_for (MySQL arredonda ms) (`9cd29e1f`)
- Gravar e enviar áudio, e ouvir áudio na conversa (`f4cd4f57`)
- Etiquetas nas conversas do WhatsApp (`1e5387e9`)
- Etiqueta automática pelo bot (`482198c1`)
- Aviso de conversa esperando atendente (`23d1e1b7`)
- Notificação no navegador para mensagem nova no WhatsApp (`4f539ace`)
- Sino do navegador: cursor por id da mensagem, não por hora (`254cb611`)
- Régua de cobrança: pausa ao receber comprovante e reconfere o SGP antes de enviar (`3c69f119`)
- Não perturbe: buscar cliente e escolher os tipos de comunicação (`52171059`)
- Importar a agenda do WhatsApp conectado (`c7d5dde9`)
- Atendimento por IA no WhatsApp (API compatível com OpenAI, como a z.ai) (`d8919928`)
- Teste da caixa de entrada: folga de 1 minuto contra o arredondamento do TIMESTAMP no MySQL (`707c5aa5`)
- Teste da espera: folga para o segundo arredondado do MySQL (`0753c5fe`)
- Filtro "Importados" para separar quem veio de importação (`25ad4516`)
- Número de contatos em cada filtro (`d31686fd`)
- Estabilizar a fila de espera no MySQL (`d3adec1b`)
- Mostrar por que o provedor recusou (status e mensagem) (`d4f68296`)
- Npm audit fix no frontend (source-map-js e brace-expansion) (`e4bec78e`)
- Tabela cabe no tablet sem rolar de lado (`789f0e90`)
- Console → Integrações: a Asaas dividida em balões (`424ed079`)
- Suspensão automática por inadimplência (0102) (`2ce853d6`)
- Inventário de dados pessoais e mapa do painel, com o teste que os mantém (`2bf43aa0`)
- Fatura de pró-rata na subida de plano no meio do período (0101) (`cfff4ddc`)
- Cartão recorrente nas assinaturas (migração 0100) (`a4213d32`)
- O navegador não preenche mais a chave, e a tela mostra o fim dela (`5e416714`)
- WhatsApp no celular: cabeçalho da conversa em uma linha com o teclado aberto (`d26efb92`)
- A tela do mapa do painel, e o robots.txt que mantém o painel fora das buscas (`8e6acf4f`)
- Migrar para o Tailwind CSS 4 (`853be190`)
- Telas do WhatsApp e do Inventário cabem em notebook (`f6c10a9e`)
- Caixa de entrada: marca piscando em quem falou e não teve resposta (`55e81bba`)
- Mensagem com texto sem espaço não corta mais a conversa (`7cc8f4f2`)
- Espaçamentos que a migração para o Tailwind 4 mudou (`90478deb`)
- Abas e tabelas que escondiam conteúdo em notebook (`6f974eae`)
- Cobrança por excedente: preço por unidade acima do teto, pico de uso por período e excedente na fatura da renovação (0104) (`63bae603`)
- Plano anual com desconto: ciclo de cobrança mensal ou anual (0103) (`43519702`)
- O IP do lead, que era gravado e nunca lido, e um prazo para os pedidos antigos (`7cffe696`)
- Indicação de provedores e créditos na fatura (migração 0105) (`d4ebf132`)
- Retenção no cancelamento: motivo, desconto ou pausa, e cancelamento no fim do período (0106) (`411748ec`)
- Corrige achados da revisão de anual, excedente, indicação e retenção (0103–0106) (`24bb9a92`)
- Id da cobrança inserida pelo returning (Postgres) (`e838a398`)
- Cor da situação financeira: verde em dia, amarelo vence hoje, vermelho atrasado (`1b2465c4`)
- Import the contacts exported from Google Contacts (Gmail) (`ef0b3c69`)
- Régua de cobrança: abrir em "Histórico e resultados" (`d1ee43a7`)
- Alinha Situação com a aba Contatos (Ativos/Suspensos/Cancelados/Sem contrato) (`b7deed60`)
- Google contacts import: read phone books the way Brazilian ones are written (`4afb68b9`)
- Contacts import: send the file gzipped, so a 1 MB proxy limit does not stop it (`1776106a`)
- Campo de resposta: botões só com ícone quando o campo é estreito (`dbfd3be2`)
- Botão "Modelos" na caixa de mensagem da conversa (`b983403d`)
- Abas da caixa de entrada numa linha só, com ícones no celular (`5c10da7c`)
- Busca, categoria e tipo de cobrança com o número de cada filtro (`1731ed6b`)
- Botão Sincronizar na ficha do cliente (SGP + TR-069) (`68502b7f`)
- Nome do cliente na conversa leva ao cadastro dele (`9b544412`)
- Contrato selecionado no Módulo SGP abre o cadastro no SGP (`92602e1a`)
- WhatsApp no celular: compositor compacto com o teclado aberto (`242c4f0b`)
- Botão Receber em cada título da ficha (baixa no SGP) (`616fa633`)
- Número do contrato na lista de conversas abre o cadastro no SGP (`7dd3db7e`)
- Contrato no cabeçalho da conversa abre o cadastro no SGP (`eb37bb5d`)
- Baixa com resposta vazia do SGP conta como feita (`7a88c966`)
- Ficha do cliente: botão Equipamento no topo (`ae485ca6`)
- Página do equipamento: nome do cliente leva à ficha (`56488225`)
- Página do Embedded Signup da Meta (coexistência) servida pelo painel (`f54adf10`)
- Escolher o número de WhatsApp que envia (`bec0f44b`)
- Escrever e melhorar o texto com IA (`7863a11a`)
- Lista de mensagens que a z.ai aceita (corrige 400 · 1214 no Sugerir (IA)) (`a1be6376`)
- Ritmo de envio próprio (padrão, lento, muito lento) (`4a8fd860`)
- Detalhe do equipamento (nova varredura) e rótulo da LGPD (`f3651f8b`)
- Painel, inventário, auditoria, plano, quedas e manutenções (nova varredura) (`5fc8b871`)
- Configurações (nova varredura) (`7b894659`)
- Casca, telas de acesso e página pública (nova varredura) (`00de2a1c`)
- WhatsApp e contatos (nova varredura) (`570d2a86`)
- Detalhe do equipamento: breakpoint dos seletores do histórico em rem (`22dcd3c5`)
- Portal do cliente, mapa de rede e console da plataforma (nova varredura) (`a5cccc97`)
- Voltar para a lista clicando em "Conversas" ou em "WhatsApp" no menu (`5b29a044`)
- Alertas técnicos: juntar vários alertas em um resumo a cada 5/10/15/30 min (`f12de3fa`)
- Editar rascunho ou campanha agendada (`1a335d90`)
- Varredura por id: cobre PUT /whatsapp/broadcasts/:id (`b61eb7a1`)
- Indique e ganhe: link por cliente, página pública e lista de indicações (`654ed7a8`)
- Histórico da régua: filtro "Falhou" (entrega que falhou) (`73f2aa6c`)
- Cliente trocou de número no cadastro: a conversa antiga sai do contrato (`d7c57cc5`)
- Troca de número: a verificação começa pela consulta barata (`411896e4`)
- Importar contatos do Focus Chat (`8461fd30`)
- Coluna Equipamento e filtros com/sem equipamento (`612a0c92`)
- Histórico da régua: botão Exportar (CSV do filtro atual) (`829fcf33`)
- Dois testes de cobrança deixam de quebrar quando o job atravessa 00:00 UTC (`34f15560`)
- Teste ponta a ponta da cobrança no sandbox do Asaas (npm run e2e:asaas-sandbox) (`4df81972`)
- Manual de cobrança no painel: aba Ajuda no console e "Como funciona" no Plano (`340b1030`)
- Alertas para o admin da plataforma (0112) (`38ac0a6b`)
- Painel de inadimplência no console: lista e ações em massa (`1400827d`)
- Máscara no número de telefone da lista (`fa6b4871`)
- Alertas e inadimplência: correções da revisão e manuais alinhados (`d2e36c69`)
- Política de privacidade do site em /privacidade, com aviso na coleta (`dd927e72`)
- Ficha do cliente: cartão Status do serviço (ONT, TR-069) (`51207e36`)
- Registro de retenção: os prazos num lugar só, e o documento gerado dele (`e4aebaf3`)
- Inventário: são 14 as tabelas globais (`e8b9dc13`)
- Mensagem sem texto deixa de aparecer só como "Anexo" (`3635e66f`)
- Botão "Ligar" na conversa (`d4438cad`)
- Manter os filtros ao voltar para a página (`a3070056`)
- Anexo de operador, lista de compartilhamento e modelo de aviso ao assinante (`0870469d`)
- Lista de contatos: botão Abrir no SGP em cada linha (`0092b5cc`)
- Novo cliente pela TeiaH: completar o endereço (varredura da resposta, CEP e Receita) (`fae4a89a`)
- Conversas do WhatsApp: número com máscara e botão copiar no cabeçalho (`4eba3bdd`)
- Módulo SGP lista todos os contratos do cliente, mesmo sem ONT (`6f10e407`)
- Lista do WhatsApp: filtros de atendente e etiqueta num botão Filtros, com chips (`9ad52e09`)
- Selo de não lidas e faixa de espera viram atalhos clicáveis (`394bfbbc`)
- Conversa do WhatsApp: links no texto das mensagens ficam clicáveis (`9db3f130`)
- Conversa do WhatsApp: menu da mensagem com Responder, Copiar e Encaminhar (`bab409cf`)
- Conversa do WhatsApp: Reagir e Apagar nas mensagens (`36f1a08c`)
- Varredura de ids: casos de reação e exclusão de mensagem (`a789eddc`)
- Dados de pagamento em mensagens separadas para copiar e colar (`09cb756b`)
- Composer do WhatsApp no celular: nota, ações e Enviar numa linha só (`b47c531e`)
- Links de compra de créditos não são destino de dados (`abd4e15d`)
- TeiaH na ficha: score, mãe, endereços, telefones e e-mails; adicionar à ficha (`ff155aad`)
- Cabeçalho da conversa no celular em duas linhas (`dfe430e8`)
- Buscar telefones na TeiaH dos ativos sem telefone, com prévia e Aplicar (`1e109a23`)
- Não consultar de novo o que foi consultado há menos de 30 dias (`553281f1`)
- Trocar o WhatsApp solta a conversa do número anterior (`97b44cb3`)
- Abrir conversa: só reaproveita a conversa no número atual do cliente (`fd71e369`)
- Conversa do WhatsApp: a mensagem nova sempre leva ao fim da conversa (`e8913651`)
- Data do auto_suspended no fuso de Brasília (`db06182d`)
- Novo cliente no SGP: mostra o motivo da recusa e não preenche logradouro que é só o tipo (`0ed8af0c`)
- Erros do SGP: mensagem por status (400, 404, 429, 5xx) com o que fazer, nos 13 idiomas (`4ab648a6`)
- Preencher o endereço pelo CEP na edição e guardar outros endereços (`e4b03a69`)
- Teclado do iPhone: o cartão da conversa termina logo acima do teclado (`ba36dfe1`)
- Inventário cita o provedor de IA do atendimento (`2e337722`)
- Máscara no número do contato no módulo SGP (`967cc6fd`)
- WhatsApp (celular): só o cartão da conversa rola, o resto fica fixo (`77dadbba`)
- Módulo SGP da conversa: achar e vincular o cadastro do cliente sem contrato (`047e43d1`)
- Partes de uma resposta do robô saem na ordem mesmo se a primeira falhar (`3d845a17`)
- Apagar e reagir a mensagem entram na trilha de auditoria (`126a3cb2`)
- Régua de cobrança: PIX e linha digitável saem em mensagens separadas, para copiar e colar (`2597ca18`)
- Definir um dos outros endereços como o principal (`43c5b423`)
- Anexos do WhatsApp: nginx com teto de 17 MB na rota e aviso claro quando o proxy recusa por tamanho (`c4406689`)
- Módulo SGP: o nome do cadastro sem contrato abre a ficha do contato (`58833714`)
- Contrato vinculado sem nome herda o nome do cliente do SGP (`d1da6346`)
- Refuse a shallow clone, and check a release before writing any of it (`92ebb6d0`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/72362c25a7a2...92ebb6d0faf4)

## [1.18.0] - 2026-09-26

### New

- Filter SSIDs by enabled/disabled on the device WiFi tab (`51e145f`)
- Contatos dos assinantes do SGP na caixa de entrada (`9eeb119`)
- Contatos de assinantes do SGP sem ONT no painel (`570a711`)
- Remember WiFi filter and add it to the customer portal (`87f9e14`)
- Filter device invoices by open / cancelled / other (`64030f1`)
- Sincroniza todos os clientes do SGP para os contatos do WhatsApp (`87d4f1d`)
- Usa /api/ura/clientes/ como listagem padrão de clientes (`5ff2bc3`)
- Open the WiFi tab on "Ativas" by default (`a3aca17`)
- Reorder the menu and give Plano its own icon (`92de914`)
- Escolher o centro do mapa clicando no mapa (`5e422ad`)
- Show the build commit next to the version; wrap invoice filter on mobile (`7980c92`)
- Show the session's provider (name and slug) in the menu header (`15e49f4`)
- Centro do mapa editável nas Configurações (`2403c9d`)
- Clearer WiFi password gap; console header says platform administrator (`d32cd46`)
- Endereço principal do provedor com ponto no mapa (`dee80bd`)
- Aba Geral própria para o endereço principal do provedor (`6164f82`)
- Cadastro completo do provedor na aba Geral (`f0ae6cf`)
- Preencher o cadastro do provedor pelo CNPJ (`04a80f7`)
- CEP, localizar no mapa, sede na Topologia e CNPJ no onboarding (`924f69c`)
- Remove an ONT from GenieACS from its device page (`d1f9977`)

### Fixed

- Know which networks are on, and stop counting unknown as disabled (`8b96264`)
- Torna a sincronização de contatos do SGP fácil de achar (`3143fc1`)
- Trocar tiles escuros do CARTO por OSM com filtro escuro (`2ce62cd`)
- Consulta de CNPJ com três fontes em cascata e motivo no log (`303e17c`)
- Longitude fora de ±180 ao arrastar para outra cópia do mundo (`5662fea`)
- Centro padrão em Brasília, não Jacarta (`6d01127`)
- Stop the old ONT from taking the account back after a swap (`0cebf6b`)
- Salvar da aba Geral grava só a aba, sem sincronizar IDs (`42469dc`)

### Maintenance

- O servidor que respondeu sem dizer o sabor não é "Respondeu ()" (`77d5af9`)
- O que o prazo zero custa, dito onde a decisão é tomada (`f0d036a`)
- O prazo da trilha deixa de ser uma constante no agendador (`2e647b6`)
- Apagar os mapeamentos de segurança WiFi, que nunca foram ligados (`46632e9`)
- Teto próprio para quem enfileira, e outro para quem enfileira em bloco (`13f9ca1`)
- O prazo da trilha ganha campo na tela (`e94e475`)
- Os números do painel que faltavam viram recorte da lista (`bc6f8f7`)
- Keep an unstable ONT pair dismissed while it keeps trading the login (`fc4fdce`)
- Dotenv 17→18, express-rate-limit 7→8 (`0538004`)
- O minuto gasto do envio passa a atravessar o processo (`c760bcb`)
- Reach the SGP contract for ONTs whose login the panel could not match (`c682609`)
- O provedor que sai leva os dados dele: exportação pelo console (`66513f1`)
- Há quanto tempo, e não desde quando (`17eb206`)
- Tag each ONT in GenieACS with its contract, customer ID, store and technician (`5b029b1`)
- O módulo SGP vem para o lado da conversa do WhatsApp (`9fa3514`)
- Show the ONT's WAN and LAN MAC on the device page (`24569d4`)
- Três leituras escritas duas vezes, e a segunda cópia errava (`8e95363`)
- A 2ª via e o número do assinante, a partir do módulo SGP da conversa (`410649f`)
- A fila ociosa do WhatsApp deixa de visitar provedor sem nada a enviar (`e20208a`)
- Liberação em confiança pela rota que o SGP atende: /api/ura/liberacaopromessa/ (`638df1d`)
- Código morto sai; e uma função "morta" era a que a tela devia usar (`3b556fe`)
- Read Nokia optics and WAN VLAN by name, and show what GenieACS holds (`b55e76f`)
- Fatura cancelada deixa de contar como "em aberto" (`6e4554c`)
- Drop a pasted Postman {{url}} from endpoint paths (`75e72b6`)
- SGP contacts: own deadline for the listing, background sync (`28a833e`)
- Botão "Abrir no SGP" no lugar de "Abrir roteador" no módulo SGP (`29d2881`)
- Cada número do WhatsApp tem a sua cor na caixa de entrada (`6924c9e`)
- Read the temperature from DeviceInfo.TemperatureStatus (`339f93f`)
- SGP contacts: read more listing shapes, keep partial runs, time each page (`850c415`)
- Save the contacts section's settings through PUT /config (`acd5b7e`)
- O topo da página de WhatsApp cabe numa linha (`27e10f9`)
- Read the PPPoE login off ZTE ONTs that never reported it (`234993d`)
- Contacts entry below the device inventory (`4544666`)
- O que o operador faz na ONT passa a deixar linha na trilha (`d13b984`)
- Read Nokia optics from X_ALU_OntOpticalParam (`5d6f892`)
- Reset de fábrica da ONT, confirmado pelo número de série (`65104b8`)
- Botões "Abrir no SGP" e "Chamar no WhatsApp" na tela do equipamento (`0c43a91`)
- Ping e traceroute pela ONT, no modelo de dados que ela fala (`f96037d`)
- Tela do equipamento: botões do topo em ordem alfabética (`89bad19`)
- Full SGP client record, editable in the panel (`7830723`)
- Reset de fábrica: exigir a senha do operador duas vezes (`4a7a82b`)
- Firmware da ONT pelo painel, com os arquivos do GenieACS (`253b0d9`)
- Export and import the base as a CSV spreadsheet (`604ca0e`)
- Boas-vindas: checklist "Primeiros passos" e conclusão guardada no provedor (`965880b`)
- Retry SGP link/contact upserts the database dropped for deadlock (`6252600`)
- Separar a configuração da plataforma da configuração de cada provedor (`3f6e87e`)
- Reiniciar vários equipamentos de uma vez (`f7fbe78`)
- Firmware em lote, com cada ONT conferida contra o arquivo (`ec4a478`)
- Assistente de boas-vindas: tela inicial, progresso, SGP, WhatsApp e resumo (`ec200ee`)
- Bot de autoatendimento: menu numerado, pedir atendente e liga/desliga (`99445ba`)
- Esconder "Painel e ACS" e "Parâmetros TR-069" do provedor na SaaS (`f04eead`)
- Login em duas etapas com app autenticador (`ae9d3cb`)
- O dono exige o login em duas etapas da equipe, e a equipe destrava quem perdeu tudo (`1ed75a1`)
- Send an open invoice to the client over WhatsApp (`2b7dc83`)
- Planilha do inventário: o recorte da lista de equipamentos em CSV (`fde9268`)
- Open the menu entry on the active subscribers (`8b9e76a`)
- Enviar o slug de confirmação ao apagar um provedor (`c3cd766`)
- Inventário: buscar pelo nome do assinante e pelo contrato SGP (`9ec1a01`)
- Alertas técnicos também por e-mail (`3d15c00`)
- Client record: one masked field per phone in the edit form (`44553e3`)
- Alertas técnicos também pelo Telegram, com o bot do próprio provedor (`dcf7b0b`)
- Configuração: aba "Sobre" com as informações do painel (`9207a0b`)
- Renomear o produto para "TR69 Controle" (`5029851`)
- Client record: open the client's WhatsApp conversation from the record (`ada0c00`)
- Separa provedores que dividem o mesmo GenieACS por tag de equipamentos (`2b41c6d`)
- Editar membro da equipe e mandar o link de senha pelo WhatsApp (`f7e8966`)
- Open the conversation on the number the client record shows (`d5414f5`)
- Marca sozinho as ONTs novas com a tag do provedor pelo prefixo PPPoE (`1576fe6`)
- Mais tipos de arquivo, colar print, arrastar e vários anexos de uma vez (`3a557f2`)
- Provedor sem tag num GenieACS compartilhado não vê mais a frota alheia (`fc3d942`)
- Contacts list: show the number the client record shows for ONT contracts (`204857f`)
- "Está funcionando?" vira um sino no canto superior (`d0fc752`)
- Link de senha e convite com endereço mesmo sem domínio-base (`0106a55`)
- Client record: open a WhatsApp conversation with any of the client's numbers (`4d1d4c6`)
- Corrige "Abrir o painel" do console num deploy de host único (`996e335`)
- WhatsApp no celular: lista ou conversa, botões em ícone, caixa de escrever enxuta (`6d05fe2`)
- Sessão de atendimento da plataforma com acesso total ao painel do provedor (`aaf0406`)
- Botões da conversa só em ícone também no notebook (`9870b95`)
- Sincronização de IDs de cliente: motivo real e frotas grandes (`ee53b8d`)
- Buscar endereço e adicionar ponto no lugar achado (`be67f72`)
- Portal do cliente: contato do provedor (`b4a076b`)
- Importar KML/KMZ (`5843707`)
- Find the previous release by its release commit, not by a tag (`a7185a5`)
- Exclude every release already cut, and run through a symlinked path (`793edcc`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/2771df9a8985...793edcc6cf0f)

## [1.17.0] - 2026-09-22

### New

- Let the bell ask the ONT for the optical object itself (`413dd6a`)
- Add Arabic, and make the layout direction-aware (`327b2a6`)

### Fixed

- Read the subscriber and the optical RX off the ONT itself (`f5ed5ee`)
- Block IPv4-mapped IPv6 in the SSRF guard (`a157a76`)
- Confine a request-supplied attachment path to the provider's outbox (`b6dda33`)
- Give every safeFetch a deadline (`9d0a617`)
- Cap the Evolution response body before it is buffered (`c3624df`)
- Authenticate an attachment upload before buffering its body (`875ac72`)
- Find the optical reading by its name, not by a guessed path (`c8297c8`)
- Count every provider, not the active ones, before sweeping the legacy area (`1b851af`)
- Refuse a database switch once a second provider exists (`0253f6b`)
- Require TLS for the Evolution server (`3f09a7b`)
- Honour NODE_ENV in the secret-box guard, and give a rotation a read window (`67cd4c7`)
- Keep the tenant insert guard across a chained builder (`60c2b89`)
- Put the name resolution under the request deadline (`d9a84be`)
- Translate the SGP blocked-host refusal into Hindi (`02ae65f`)
- Link by the login the ONT reports, not the one an account holds (`e347d7b`)

### Changed

- Delete the unreachable copy of the Evolution target check (`fb58445`)

### Maintenance

- Atualizar o plano de SaaS multi-tenant contra o que existe (`7f42926`)
- Onda 13: o plano de controle, e o contrato de quem tem a chave (`eea5421`)
- Resolve the provider from the host, and refuse a token replayed on another's (`bd1d13c`)
- Close the three SSRF holes before the ACS URL becomes customer data (`b31543b`)
- Onda 13: a tela do plano de controle, e a navegação que ela ainda não tem (`46f4258`)
- Onda 13: recusar catálogo duplicado dentro de um provedor (`262139e`)
- Onda 13: vincular alguém a um provedor, do plano de controle (`33a17ed`)
- Onda 13: quem tem a chave do plano de controle (`c9c960b`)
- Onda 13: o registro de provedores, e nascer igual a um do boot (`b0bbcbf`)
- Finish the session half of Phase 2, now that a host names a provider (`f78e174`)
- Show the membership row is already the revocation, instead of adding a counter (`2374450`)
- Arm a SQL sentinel under APP_ENV=test, so every test is a scoping test (`c07043c`)
- Onda 13: a sessão diz se a pessoa tem a chave (`518b0fc`)
- Onda 13: as costuras entre as quatro faixas (`e39b51f`)
- Pin the resolved IP for GenieACS, and let the login screen learn the name (`9a31863`)
- Onda 14: o contrato do provedor por subdomínio (`d3db129`)
- Give each provider its own GenieACS, with a credential and a ceiling (`546bfc2`)
- Onda 16: o portão da Fase 8 — 404 e não 403, varrido sobre as 24 rotas por id (`5e10de4`)
- Prove the switch guard let a lone provider through without opening a socket (`b136a5b`)
- Record the handful of actions that leave no trace in the data (`c1e1043`)
- Hand a provider its own data back, without handing over its secrets (`a530c85`)
- Onda 17 (backend): papéis reais, e a guarda dizendo o que a rota faz (`2b5ddf7`)
- Stop the outbound-limit tests from depending on the machine's resolver (`3e21b17`)
- Onda 17 (frontend): quatro papéis na tela, e a guarda perguntando o que a pessoa alcança (`9742d03`)
- Onda 18: o convite, e o buraco que a onda 17 deixou no papel de owner (`f4d6d65`)
- Onda 17 (teste): o alcance de cada papel, provado por HTTP (`9baa307`)
- Onda 19 (backend): a credencial com que o painel se apresenta à NBI (`46a82e1`)
- Onda 19 (frontend): a credencial da NBI na tela, e o campo de segredo sem ambiguidade (`6d2e789`)
- Onda 20: a trilha das ações sensíveis (`3b1a821`)
- Onda 21: levar o cadastro embora, e o "flake" da suíte finalmente diagnosticado (`aa738da`)
- Onda 22: apagar um provedor, com um registro que sobrevive a ele (`a92da4e`)
- The checklist has no open line left, and say what the order of delivery became (`e76ddac`)
- Pin the DNS case to a name, so an IP literal cannot mute it (`912188c`)
- Login por e-mail (backend), em três passos e sem dia de virada (`7d2d51f`)
- Decide "is this production?" in one place, and honour both variables (`afd3c21`)
- Make suspending a provider take effect without a restart (`5a93d35`)
- Record who was put into an ISP's team, and who took them out (`e887306`)
- Fecha o espaço de nomes nas três portas que faltavam (`c01c3fd`)
- Login por e-mail (painel), sem dia de virada na tela (`4918578`)
- Add Hindi to the panel, the portal and the API (`bb7c250`)
- Fase 5: planos, limites e o ciclo de vida da assinatura (`0d11989`)
- Close both SSRF holes, on one table and one pinned transport (`f284343`)
- Add the Hindi string for the blocked-host SGP error (`352597f`)
- Give Hindi the key that landed while it was being written (`4750a99`)
- Print which tests failed, and keep the stream that says so (`676aca6`)
- Frontend do login por e-mail, e o merge com a main que o CI já testava (`1dbf9e8`)
- Fase 6: the provider's own frontend — name, sign-up, onboarding, plan (`e09e577`)
- Segundo merge com a main, e a lacuna de i18n que era dela (`2a1f2a8`)
- Drop the duplicate Hindi blocked-host key (`e39a7a4`)
- Put the clock, the operator's choice and the generated password back in charge (`69d57b2`)
- Fase 4: o conector do GenieACS, e o fim das sete cópias (`f8e2596`)
- Fase 7: operate the hosted edition — logs and metrics per provider, front door, deploy (`cfadc49`)
- Fase 4: o painel deixa de ser atualizado para quem não está olhando (`43d4058`)
- Avalia a devices_summary e fecha o muro de escala (`958dae3`)
- Compile the backend's native dependency in its own image stage (`34ea59d`)
- Make the email switch one switch, and the operators screen speak every language (`12252a5`)
- Give the new switch cases their own file, and the old one its tests back (`38518c5`)
- Fase 8: count the doors, and answer for every one of them (`7e7908d`)
- Give the backend's postinstall the file it needs to decline (`1151b26`)
- Fase 5: o portão comercial, e onde ele NÃO pode ficar (`116e277`)
- Fase 5: os limites, e o convite por onde eles escapariam (`76982ca`)
- Fase 5: o extrato comercial, e a coluna que precede o gateway (`943ed3b`)
- A porta da assinatura sai de cima do 401 (`bf5d6a0`)
- Impersonation, with its own audience and a ticket to carry it across hosts (`2c174fb`)
- Send the invite by email, where a deployment has somewhere to send it (`556552b`)
- Credit a payment reference once, and seed only the provider being born (`e4c93ac`)
- Ask Postgres for the index by name, not by scanning every schema (`35459df`)
- Give the frontend a test runner, and the first tests worth having (`eab6a93`)
- The screens the invite and the impersonation were missing (`d1a0654`)
- Tell Postgres the parameter is text (`9cb7dad`)
- RLS no Postgres: implementado, e desligado por padrão (`f693f33`)
- Read the provider before filtering the menu by it, and never show a black page again (`0952fb4`)
- Let the webhook's own pass settle an SGP event before the test reads the link (`6a23298`)
- Redefinir a senha por e-mail, e provar o endereço antes de mandar (`d6bd503`)
- O webhook do Evolution deixa de ser suposto (`4192351`)
- A volta: o painel se chama pela porta da frente (`30761f4`)
- Gerenciar planos, acesso e a trilha pelo console — as telas que faltavam (`c3d63eb`)
- Console da plataforma em russo, chinês e japonês (`62565c7`)
- Console da plataforma em espanhol, francês, alemão e italiano (`faebc44`)
- Console da plataforma em coreano, árabe e híndi — os treze fechados (`29811d9`)
- A tela pedia um host e o código exigia um caminho (`e8cccf0`)
- O cadastro do console se administra pela tela, e o último não sai (`d470a90`)
- O campo mostra o que ficou gravado, não o que foi digitado (`dc73f94`)
- O fallback do SPA resolve sob root, e não por caminho absoluto (`621363a`)
- A trilha do provedor ganha tela, e os dados do provedor ganham botão (`b9c7ba6`)
- O painel do provedor abre em outra aba, e o console fica onde estava (`eab385b`)
- O período pago vence, como o teste já vencia (`0067d7f`)
- E a tela para de prometer o que o painel já não cumpre (`d8da7f9`)
- A personificação abre sempre em outra aba, e a sessão dela é só da aba (`117a930`)
- O provedor ganha cadastro fiscal, e ele sai junto quando o provedor sai (`c733bda`)
- O cadastro manda a prova do endereço, e a poda deixa de ser promessa (`51d27b3`)
- O cadastro de um provedor deixa de ser definitivo (`c08224e`)
- A campanha parava de garrar no dia em que alguém revisava o rascunho (`5866a8d`)
- O eco do próprio envio era lido como falha, e a mensagem saía de novo (`8922e4e`)
- Duas credenciais que saíam por onde não deviam (`d4a4749`)
- O teto de assinantes valia só na varredura, e o pagamento repetido não se via (`c4a7883`)
- Os documentos param de mentir, e a guarda de egresso para de depender do .env (`97b9de5`)
- Um provedor bloqueava os outros, e a tela mentia em três lugares (`25d0202`)
- O lote do webhook não tinha prazo, e o anexo sem linha ficava no disco (`1b8b284`)
- A personificação vale para qualquer provedor, e não só para o primeiro (`79d4dc5`)
- Um provedor novo passa a ter como receber a primeira conta (`da5cd2f`)
- O GET que aposentava conta de assinante sem trilha e sob personificação (`98ec89b`)
- O painel avisa antes de bloquear (`691d95b`)
- A ação nova da trilha não tinha frase, e o portão local não olhava o frontend (`6e1d8da`)
- O endereço da plataforma roteia o console, e recusa sessão de provedor (`6d757d5`)
- O assinante ganha os dois direitos que a LGPD lhe dá (`0df18dc`)
- A trilha e a exclusão passam a dizer quem, e a exclusão passa a levar o disco (`a16c864`)
- O prazo corria na fila, o teto era do processo, e havia uma porta sem muro (`272d860`)
- O backup deixa de ser um parágrafo do runbook (`c2f136a`)
- O pagamento de um provedor deixa de ser um botão (`890db55`)
- A sessão do console existe, e ela não pertence a provedor nenhum (`a730cf4`)
- O console ganha casca própria, e o painel de um provedor não a empresta (`5fe7471`)
- O eco da nossa própria mensagem virava uma segunda bolha na conversa (`ce25127`)
- O console deixa de ser servido no host de um provedor (`7e78cc6`)
- A retenção passa a valer para provedor suspenso, que guardava para sempre (`4b80c84`)
- A rotação da SECRET_BOX_KEY passa a ter a metade que faltava (`c6feb69`)
- O painel passa a pedir o dinheiro, e não só a recebê-lo (`39f8068`)
- O proxy que o SaaS exige deixa de ser exercício do leitor (`1db6a92`)
- A conta que opera a plataforma não é membro de provedor nenhum (`416d5a4`)
- Desde quando o provedor está suspenso, que ninguém conseguia responder (`288e127`)
- Os dois documentos voltam a dizer a verdade sobre o que existe (`4fa5cb3`)
- O valor pago deixa de ser enfeite do extrato (`8c3da7d`)
- O endereço de um provedor novo, em um comando (`2721dd7`)
- Dois testes da cadência paravam de correr contra o relógio (`09ae84b`)
- O relógio parado tem de parar no presente, não em 1970 (`fd35c76`)
- O script achava o arquivo de ambiente de um só dos dois deploys (`2ea605d`)
- O script deixa de exigir um nginx já preparado para o desafio (`55128ed`)
- O prazo do teste da fila tinha 40 ms para uma ida ao banco (`cdca88d`)
- No host único, o que é anônimo apontava para o primeiro provedor (`abdb3ea`)
- O login pergunta onde entrar, e a porta não veste o primeiro provedor (`e576d48`)
- O SQLite sai do modo em que um leitor tranca um escritor (`b0fb165`)
- O provedor bloqueado passa a ter onde pagar (`73d5e98`)
- A plataforma ganha o próprio provedor (`848403e`)
- A barra lateral diz qual chapéu se está usando (`8b4902e`)
- O console passa a mostrar a saúde do deploy (`b37fea5`)
- O console passa a criar a conta de um provedor administrado (`fa7b6aa`)
- O onboarding sugere o GenieACS do provedor (`a9edb5b`)
- O runbook da migração ganha o caminho de quem não tem curinga (`d195034`)
- O catálogo padrão de equipamentos é o da plataforma (`880eed1`)
- A sonda de configuração ganha credencial própria, senão ela mentiria (`d640274`)
- Testar a integração com o Evolution, com zero números conectados (`912c962`)
- O caminho do webhook nas linhas gravadas antes da garantia existir (`38abcf5`)
- O diagnóstico passa a dizer quando os dois lados não batem (`1599d6d`)
- O webhook que a tela dizia saudável e não entregava nada (`ff7a116`)
- A faixa do cliente no topo da tela do aparelho (`7cfc5c3`)
- Liberação em confiança e Abrir chamado também no topo (`03655f6`)
- Os números do painel levam à lista que eles contam (`f397f01`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/v1.16.0...v1.17.0)

## [1.16.0] - 2026-09-10

### New

- Record device signal and uptime over time (`b9125dc`)
- Chart a device's readings on its page (`928d790`)
- Carry a subscriber's SGP link onto the ONT that replaced theirs (`f5ba01b`)
- Add an in-repo QR encoder with golden vectors from an independent oracle (`afb21d6`)
- Draw the Pix QR code and give Pix its own field (`68808c3`)
- Open a support ticket in the ERP from an ONT's page (`bb8b570`)

### Fixed

- Complete the Russian dictionary (`27500c9`)
- Truncate the inform to whole seconds before storing it (`6f85f9b`)
- Drop the Russian keys the last two merges each added (`39ce403`)

### Maintenance

- I18n: traduzir para russo as chaves da onda 7 (`5077277`)
- Onda 8: contrato, configuração e traduções compartilhadas (`af2aa4d`)
- Onda 8: sgp_links por provedor (`1a8944c`)
- Onda 8: retenção do histórico e o botão que a varredura nunca teve (`ff2af73`)
- Onda 8: subárvore de mídia por provedor, e a varredura por provedor (`dafb791`)
- Onda 8: remover as duas chaves de backend sem consumidor (`207e54c`)
- Onda 8: o botão de limpeza varre só o provedor que o apertou (`b2ffcf6`)
- Onda 8: cobrir o upgrade de sgp_links num banco que já tem linhas (`40551a2`)
- Onda 9: base compartilhada — recuo, índices e o contrato (`eb4d5ef`)
- Onda 9: a saúde tem de distinguir recuo de fila parada (`a77ecb2`)
- Onda 9: reenviar é devolver a linha à fila (`d0df4bc`)
- Toda mensagem recebida era arquivada no primeiro provedor (`a84d687`)
- Onda 9 (faixa A): a fila recua em vez de queimar as tentativas (`e27e36d`)
- Onda 9: a campanha também espera, e a costura do lote (`9b9d668`)
- Onda 10: as quatro migrações por provedor (`07e569b`)
- Onda 10: o mapa por provedor (`1ccbe2e`)
- Onda 10: provisionamento por provedor (`e0f7b9e`)
- Onda 10: o log de eventos do SGP por provedor, e a entrega que se identifica (`207f4c2`)
- Onda 10: as datas de instalação por provedor, e a varredura de Customer ID em laço (`5472e17`)
- Onda 10: o reaper de boot passa a rodar por provedor (`e607404`)
- Onda 10: o agendador inteiro passa a rodar por provedor (`ad3844f`)
- Onda 11: a migração do catálogo de equipamentos (`76a0c01`)
- `whereLike` quebra no MySQL contra coluna utf8mb4 (`ca3f0f2`)
- Onda 11: as credenciais de WiFi do assinante, por provedor (`ea2bb6d`)
- Onda 11: o catálogo de equipamentos por provedor (`f8a80fa`)
- Onda 11: validada nos três bancos antes de empurrar (`9caa1cd`)
- Onda 12: a ponte de vínculo, e o contrato do que o token carrega (`2b2c9b1`)
- Onda 12: a espinha de autenticação — o token nomeia o provedor (`eefcb15`)
- Onda 12: /api/users passa a ser a equipe de um provedor (`cb04538`)
- Onda 12: fechar a brecha do vínculo encerrado, e reconciliar com a faixa B (`b6a7ff0`)
- Onda 12: dizer que a guarda do último admin não é alcançável pela rota (`b02f965`)
- Onda 12: `users` e `tenant_users` são do deploy, e agora está escrito (`134a319`)
- Cover the upgrade path of the last three tenancy steps (`2fe76d1`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/v1.15.0...v1.16.0)

## [1.15.0] - 2026-09-09

### New

- Add provisioning and SGP event storage (`7490fae`)
- Read the PPPoE password and normalize SGP events (`b4067b6`)
- Add the write primitives provisioning composes (`8a8d18a`)
- Apply the SGP contract profile to a CPE (`4ca67f2`)
- Ingest SGP events by webhook and by reconciliation (`fb0d246`)
- Add Italian (`c7107e4`)
- Add the activation and SGP event surfaces (`6f74052`)
- Lay the foundation for the Evolution API integration (`b76cace`)
- Run the backend on PostgreSQL, and prove it in CI (`d10daa1`)
- Add the Evolution HTTP client and the wave 1 message keys (`c7766dd`)
- The Evolution instance lifecycle (`314df6d`)
- Inbound handlers and the outbox worker (`efa7042`)
- Make customer accounts belong to a provider (`4dbe6b7`)
- The dunning renderer, the SGP phone, and the wave 2 surface (`2bc7817`)
- Conversation reads and the subscriber resolver (`67c2e3c`)
- Technical alerts, and the rules that keep them readable (`6cf7f82`)
- Technical alerts, and the message bodies they were missing (`7090e0d`)
- The billing cadence — templates, campaigns and the flush loop (`ab71cb7`)
- O bot de autoatendimento (`8a0dff5`)
- The settings tab, the number cards and the QR pairing (`36fa2e1`)
- The portal URL on the settings form, and a delete warning that says what to do (`73eee6e`)
- The inbox route, and the vocabulary its screen will need (`22a813e`)
- The mechanism that scopes a query to one provider (`bc24934`)
- Scope the three tables that delete without a where clause (`bf53a7b`)
- The operator's inbox screen (`0b2c487`)
- The two refusals the inbox could provoke but not name (`8a87dde`)
- Make subscriber accounts answer only to their own provider (`061616f`)
- The two screens where a campaign's text is decided (`f92c3b4`)
- The alerts screen, where four thresholds are four different units (`a4009d8`)
- Give the WhatsApp inbox and send queue a provider (`088e951`)
- The billing cadence and the campaigns list (`f02b1f5`)
- Campaigns and the alert cooldown belong to a provider (`1c3c5a8`)
- One page, six tabs — the operator's whole WhatsApp surface (`4bf39f4`)
- The shared ground for wave 5 — a message's origin, and the words for the rest (`b57f2cf`)
- Closing a thread, and finding one (`3dd452a`)
- Let an operator correct a subscriber's number (`97137a2`)
- Give the configuration pair a provider (`c542636`)
- The shared ground for wave 6 — attachments, and where each audience fetches them (`5c3f809`)
- The operator's file — upload, allowlist, and a composer that carries it (`392c43a`)
- A stored attachment becomes one somebody can open (`2930786`)
- A real page back through a thread (`d3e959e`)
- Add Korean and repair the Traditional Chinese drift (`69e0f5b`)
- The shared ground for wave 7 — a retention window and one honest health read (`c373702`)
- Add Russian, and undo the zh-TW duplication two merges caused (`9151ccd`)
- Give each provider its own caches, and release the two jobs that can go (`a0d9527`)
- The attachment sweep — the first thing here that deletes (`640a71e`)
- One read that answers "is this working?", and a strip that says it (`718bf28`)
- The sweep tells the strip, and the strip stops scanning (`21609c1`)

### Fixed

- Close the gaps found in the second codebase analysis (`756a29a`)
- Make MySQL usable and JWT_SECRET rotatable (`689efbe`)
- Derive the copied-table list from the schema, and refresh the plan (`9bc490c`)
- Three ways the alerts and the templates lied, and the codes that hid it (`4f77c28`)
- The alerts form was about to speak the campaign's sentence (`5a00cd0`)
- The reason a build refused, and a timestamp typed as a lie (`977ceda`)
- The bot's ceiling counts the bot, and nothing else (`d12dc3f`)
- The dedupe belt was also mistaking a campaign for an answer (`e2867fb`)
- The panel could not serve itself from a path containing a dot (`3f3376f`)
- One error map for everybody, and a file with nothing in it (`9c1062c`)
- The limiter next to its sibling, and a disk path the browser never needed (`8f235a6`)
- Twenty-one keys that were declared twice, and the check that would have caught them (`af09eb2`)
- Wire the retention window the config was only pretending to have (`06ec4c3`)
- MySQL keeps whole seconds, and three health tests were asserting milliseconds (`8efb5ca`)
- Complete the Russian dictionary (`37f0b90`)
- Point the comparison links at this repository (`e0d3ff1`)

### Maintenance

- Deepen the multi-tenant plan with verified code findings (`7b3e05f`)
- Drop the stale note about hardcoded portal messages (`bdd16e7`)
- Cover activation and SGP event handling (`5241ad2`)
- Document activation and event handling (`e9fc591`)
- Merge branch 'main' and translate the new strings into Italian (`305c27f`)
- Name the migration that creates the tables (`011c107`)
- Add German as a fifth interface and API language (`f16fdc1`)
- Ignore the harness agent worktrees (`f7575b2`)
- Add French as a sixth interface and API language (`e395bcb`)
- I18n: French for everything this branch added (`5ce9880`)
- Add Japanese as a seventh interface and API language (`fdc12b3`)
- I18n: the vocabulary for the screens of wave 4 (`f69408c`)
- Add Simplified Chinese as an eighth interface and API language (`030dff3`)
- Add Traditional Chinese as a ninth interface and API language (`32d137c`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/v1.14.0...v1.15.0)

## [1.14.0] - 2026-09-08

### New

- Issue an independent password for each customer account (`ac6157c`)
- Integrate subscriber contracts and billing from SGP (`675f2dc`)
- Add multi-language support with pt-BR, en and es (`ab7b32b`)
- Translate network map and customer portal (`61d9831`)
- Translate the settings page (`5d4574f`)
- Translate the device detail page and document languages (`74744a3`)
- Translate the API responses (`2cf15ca`)
- Surface contract state across the device fleet (`00dd64b`)
- Reconcile the ONT fleet against SGP contracts (`a88e62d`)

### Maintenance

- Add the multi-tenant SaaS conversion plan (`7071b38`)

[Full comparison](https://github.com/tavaresbr/genieacs-panel/compare/v1.13.1...v1.14.0)

## [1.13.1] - 2026-07-26

### Fixed

- Bootstrap legacy CLI updates (`5e2c9d5`)

[Full comparison](https://github.com/skydashnet/genieacs-panel/compare/v1.13.0...v1.13.1)

## [1.13.0] - 2026-07-26

### New

- Added explicit Customer ID synchronization when settings are saved, with immutable identity preservation and accurate generated, preserved, and pending counts.
- Added writable WAN parameter discovery across ZTE, Huawei, CMCC, and FiberHome conventions, including name, VLAN, PPPoE credentials, service list, connection mode, NAT, and interface bindings.

### Changed

- Migrated the frontend to React 19 and React Router 8.
- Raised the supported runtime to Node.js 22.22 and updated both install and CLI update flows to replace older runtimes automatically.

### Fixed

- Fixed disabled or read-only WAN fields when the ONT reports writable parameters.
- Fixed misleading WAN task responses when no values changed.
- Fixed Customer ID preservation counts when a stable SoftwareID and PPPoE identity moves to a new GenieACS device ID.

### Security

- Removed the affected React Router 7 dependency line and verified zero production dependency vulnerabilities.

[Full comparison](https://github.com/skydashnet/genieacs-panel/compare/v1.12.0...v1.13.0)

## [1.12.0] - 2026-07-25

### New

- Expand customer operations and device management (`6bf6a8e`)

### Maintenance

- Redesign project readme (`feea67e`)
- Add product screenshots and community badges (`97ef8d6`)

[Full comparison](https://github.com/skydashnet/genieacs-panel/compare/v1.11.0...v1.12.0)

## [1.11.0] - 2026-07-24

### New

- Added customer self-service controls for changing the SSID and WiFi password reported by each ONT.
- Added encrypted recovery of the last password changed through the portal, with explicit eye controls for on-demand reveal.

### Fixed

- Normalized GenieACS boolean variants so enabled WiFi radios no longer appear disabled in the operator panel or customer portal.

### Security

- Bound every portal WiFi mutation and password reveal to the authenticated customer account, with dedicated rate limits and no client-supplied device target.
- Protected saved WiFi passwords with AES-256-GCM and kept decrypted values out of overview responses and process caches.

[Full comparison](https://github.com/skydashnet/genieacs-panel/compare/v1.10.2...v1.11.0)

## [1.10.2] - 2026-07-24

### Fixed

- Bind overview cache independently of request context (`d940608`)

[Full comparison](https://github.com/skydashnet/genieacs-panel/compare/v1.10.1...v1.10.2)

## [1.10.1] - 2026-07-24

### Fixed

- Deduplicate global toast notifications (`f10067e`)

[Full comparison](https://github.com/skydashnet/genieacs-panel/compare/v1.10.0...v1.10.1)

## [1.10.0] - 2026-07-24

### New

- Added an isolated customer portal on port 5891 with safe ONT and WiFi status.
- Added immutable, database-backed Customer IDs bound to SoftwareVersion and PPPoE identity.

### Fixed

- Loaded the map engine and topology concurrently, bundled Leaflet CSS locally, and centered existing assets at zoom 15.

### Security

- Hardened session revocation, route isolation, origin checks, rate limits, CSP, and deployment secrets.

[Full comparison](https://github.com/skydashnet/genieacs-panel/compare/v1.9.2...v1.10.0)

## [1.9.2] - 2026-07-24

### Improved

- Render cached charts without Recharts (`321ab4b`)

[Full comparison](https://github.com/skydashnet/genieacs-panel/compare/v1.9.1...v1.9.2)

## [1.9.1] - 2026-07-24

### Fixed

- Keep desktop sidebar anchored while scrolling (`9eef4fd`)

[Full comparison](https://github.com/skydashnet/genieacs-panel/compare/v1.9.0...v1.9.1)

## [1.9.0] - 2026-07-24

### New

- Add Git-derived version and changelog UI (`ffae6ab`)

[Full comparison](https://github.com/skydashnet/genieacs-panel/compare/v1.8.5...v1.9.0)

## [1.8.5] - 2026-07-24

### New

- Rebuilt the panel as a lightweight Vite single-page application.
- Added production installer and self-updating `skygenpanel` management CLI.
- Added branded navigation, responsive operator UI, and selectable map layers.
- Added full physical topology management for HTB, OLT, ODC, ODP, ONT, and fiber cables.
- Added typed WiFi configuration tasks compatible with installer virtual parameters.
- Added fleet analytics and the GenieACS fault queue.

### Fixed

- Prevented blank screens caused by GenieACS metadata objects reaching React.
- Preserved the Leaflet map and viewport across topology refreshes.
- Removed stale Next.js artifacts during updates.
- Hardened production headers, dependency bootstrapping, and static asset delivery.

[Full history](https://github.com/skydashnet/genieacs-panel/commits/main)
