# Mapa do painel

Toda tela, o endereço dela, a permissão que ela exige e de quem ela é. Levantado das rotas
(`frontend/src/app.tsx`), do menu (`frontend/src/components/sidebar.tsx`) e das permissões
(`backend/src/config/permissions.js`).

Serve para três coisas: treinar quem vai operar, receber provedor novo sem passear a esmo, e
responder "onde fica X" sem abrir o código.

**Os três mundos deste produto**, porque a mesma URL pode ser coisas diferentes:

| Mundo | Quem entra | Como se chega |
| --- | --- | --- |
| **Painel do provedor** | operadores de um ISP | o endereço do painel, com sessão de provedor |
| **Console da plataforma** | quem está em `platform_admins` | `/platform` — no ápice do domínio-base, ou dentro do painel onde não há domínio-base |
| **Portal do assinante** | o cliente final do ISP | porta/host do portal, sessão própria |

---

## 1. Público — sem sessão

| Endereço | Tela | Observação |
| --- | --- | --- |
| `/` | **Vitrine** | só existe no ápice da plataforma; em host único a raiz leva ao console |
| `/signup` | Cadastro de provedor | aceita `?plano=` vindo da vitrine |
| `/login` | Entrada | a do console e a do provedor são rotas distintas no mesmo caminho |
| `/privacidade` | Política de privacidade | texto em `frontend/src/pages/privacy.tsx`, dados em `frontend/src/lib/privacy.ts`; nas duas árvores públicas |
| `/setup` | Primeira instalação | só enquanto não há nenhum usuário |
| `/invite` | Aceitar convite de equipe | por token |
| `/forgot-password`, `/reset-password` | Recuperação de senha | exige e-mail verificado |
| `/verify-email` | Confirmação de e-mail | por token |
| `/impersonate` | Resgate do bilhete de personificação | abre a sessão do provedor a partir do console |

As quatro primeiras são as únicas que fazem sentido para um buscador; as outras são
transacionais e dependem de token.

**E o que um buscador alcança de verdade é decidido por host.** `GET /robots.txt` e
`GET /sitemap.xml` (`backend/src/services/seoFiles.js`) respondem conforme o endereço seja o
ápice da plataforma ou não: no ápice, `Disallow: /` com exceção de `/`, `/signup`, `/login` e `/privacidade`,
mais o `Sitemap:`; em qualquer outro host — painel de provedor, deploy de endereço único,
portal do assinante — `Disallow: /` e nada de mapa. Num deploy sem ápice, portanto, o efeito é
só um: **manter o painel fora dos buscadores**.

---

## 2. Painel do provedor — os nove itens de menu

Na ordem em que aparecem. A coluna *permissão* é a que a tela exige para **abrir** — a mesma
que guarda a rota no backend.

| # | Item | Endereço | Permissão | O que é |
| --- | --- | --- | --- | --- |
| 1 | **Operação** | `/dashboard` | `devices.list` | saúde da rede |
| 2 | **WhatsApp** | `/whatsapp` | `whatsapp.read` | conversas, campanhas e alertas |
| 3 | **Inventário de equipamentos** | `/devices` | `devices.list` | ONT e CPE |
| 4 | **Contatos** | `/contacts` | `whatsapp.read` | assinantes do SGP |
| 5 | **Topologia da rede** | `/network-map` | `map.read` | pontos físicos |
| 5a | **Contas a receber** | `/finance/receivables` | `finance.manage` | bloco **Financeiro**, o que entra: cobranças da conta Asaas do provedor e lançamentos manuais, numa lista só, com a baixa de cada um. Cartões Em aberto, Vence hoje, Em atraso e Recebido no mês (clicar filtra a lista), filtros por situação, período de vencimento, origem (Asaas ou manual) e busca por cliente, CPF/CNPJ ou descrição, e exportação em CSV. "Nova conta a receber" cria lançamento manual (com "Já foi recebida"); só o manual se edita, exclui ou tem o recebimento desfeito. Sem Asaas configurado a tela mostra só os manuais e avisa; com ele, há "Ver boleto/fatura", "Atualizar do Asaas" (`asaas.config`) e a baixa da cobrança (`asaas.act`, com a gravação no Asaas permitida). Cobrança cujo CPF/CNPJ não tem contato fica só para leitura |
| 5b | **Contas a pagar** | `/finance/payables` | `finance.manage` | bloco **Financeiro**, o que sai: despesas com fornecedor, categoria, vencimento, forma de pagamento e observação, sem repetição, todo mês ou parcelada (2 a 60), com um anexo (PDF ou imagem, até 10 MiB). Pagar registra data e valor (quitação inteira, sem saldo parcial) e dá para desfazer; na conta mensal, paga ou vencida, nasce a do mês seguinte. Cartões Em aberto, Vence hoje, Em atraso e Pago no mês, filtros por situação, período, categoria e busca, e exportação em CSV. Excluir conta de uma série pergunta "Só esta" ou "Esta e as próximas" |
| 6 | **Trilha** | `/audit` | `audit.read` | quem fez o quê |
| 6a | **Relatórios** | `/reports` | `reports.read` | catálogo de relatórios com exportação em CSV: inadimplência, base de clientes, sinal óptico fora do padrão, offline há dias, modelos e firmwares, trocas de aparelho, clientes sem equipamento, novos e cancelamentos e quedas e incidentes, eficiência da régua de cobrança, satisfação do atendimento, recebimentos e previsão de receita (leem a conta Asaas; os recebimentos mostram à parte os avisos de pagamento do SGP). Base de clientes e inadimplência filtram por cidade e plano, e os resumos têm barras. Recebimentos, régua, satisfação, quedas e novos/cancelamentos têm "Comparar com o período anterior" nos resumos. Cada relatório abre em `/reports/<id>`. Na página do catálogo, "Enviar por e-mail" agenda um relatório em CSV, toda segunda ou dia 1, para o e-mail de um dono ou administrador (precisa de SMTP configurado) |
| 7 | **Plano** | `/plan` | `settings.read` | assinatura e uso — **só na edição hospedada** |
| 8 | **Provedores** | `/platform` | chave de plataforma | **só para administrador de plataforma** |
| 9 | **Configuração** | `/settings` | `settings.read` | ACS e fabricantes |

**Bloco Financeiro.** As duas telas (5a e 5b) formam um bloco próprio no menu, entre **Atender** e
**Controlar**, que só aparece para quem tem `finance.manage` (`owner` e `admin`); sem a permissão,
o endereço digitado também é recusado. Tudo passa por `/api/finance` (`backend/src/routes/finance.js`):
`/api/finance/payables` e `/api/finance/receivables` (`?format=csv` devolve a planilha, até 20 000
linhas; acima disso a planilha é recusada e a lista de contas a receber avisa que foi cortada). As
contas são do provedor (`finance_payables`, `finance_receivables`) e as cobranças são as da conta
Asaas **dele** (`asaas_charges`), nunca a cobrança da plataforma. Lançamentos, baixas manuais,
anexos, planilhas e a atualização do Asaas entram na Trilha (`finance.*`); a baixa de cobrança do
Asaas entra como na ficha do cliente (`contact.updated`) e, como lá, pede `contacts.edit` e
`asaas.act`. A conta do mês seguinte das mensais nasce na baixa (ou já no lançamento, se vier paga);
a rotina diária cobre as vencidas.

Telas fora do menu, alcançadas de dentro de outra:

| Endereço | Chega-se por | Permissão |
| --- | --- | --- |
| `/devices/detail?id=…` | clique num aparelho | `devices.list` |
| `/contacts/new` | botão "Novo cliente" em Contatos (o mesmo formulário, agora como página com endereço próprio) | `contacts.edit` |
| `/contacts/:key` | clique num contato | `whatsapp.read` |
| `/onboarding` | automático, no primeiro acesso sem ACS configurado | `settings.write` |
| `/sitemap` | o pé da barra lateral | nenhuma — todo papel abre |

`/sitemap` é este documento virado tela: os mesmos grupos, com link para cada item e para as
quinze seções da Configuração (`/settings?tab=…`). Lista só o que a sessão aberta alcança, então
um `viewer` vê três telas ali.

### 2.1 A tela do aparelho — cinco abas

`Visão geral` · `WAN` · `WiFi` · `Clientes` · `Avançado`

A faixa do topo (cliente, contrato, plano, situação) e os botões de *Liberação em confiança* e
*Abrir chamado* ficam **fora** do seletor de abas, então acompanham as cinco. O bloco
*Integração SGP*, com faturas e desvincular, mora dentro de **Visão geral**.

### 2.2 Configuração — quinze abas

| Aba | É de |
| --- | --- |
| Geral | o provedor |
| Painel e ACS | o provedor (o GenieACS dele, com credencial própria) |
| Parâmetros TR-069 | o provedor |
| Portal do cliente | o provedor |
| Integração SGP | o provedor (o ERP dele) |
| TeiaH Valid | o provedor |
| Integrações | o provedor |
| Ativação automática | o provedor |
| Chatbot | o provedor |
| WhatsApp | o provedor (a conexão Evolution dele) |
| Acesso da conta | a pessoa (senha, e-mail) e a equipe |
| Perfis de fabricante | o provedor — herdado do catálogo padrão da plataforma |
| Mapeamentos WiFi | o provedor — idem |
| Banco de dados | **o deploy** — escondido na edição hospedada |
| Sobre | versão e notas |

---

## 3. Console da plataforma — onze abas

Tudo atrás de dois guardas: sessão válida **e** estar em `platform_admins`. Quem não está
recebe **404**, não 403 — de propósito, para que um token de provedor não consiga distinguir
um deploy hospedado de um self-hosted sem console nenhum.

| Aba | O que decide |
| --- | --- |
| **Provedores** | criar, suspender, corrigir cadastro, personificar; a caixa da plataforma fica fora da lista |
| **Planos** | o catálogo que a vitrine mostra e que os provedores assinam |
| **Assinaturas** | o estado de cada provedor |
| **Receita** | o que entrou |
| **Cupons** | desconto |
| **Leads** | quem pediu contato na vitrine |
| **Acesso à plataforma** | quem tem a chave do console |
| **Trilha da plataforma** | ações sobre provedores |
| **Configurações** | do deploy |
| **Saúde do deploy** | edição, dialeto do banco, endereços, o que está configurado — nunca o valor |
| **Catálogo padrão** | de onde o provedor novo herda o catálogo de equipamentos. As linhas moram na caixa da plataforma, e só quem está em **Acesso à plataforma** as altera — `admin` da equipe da caixa sem a chave só lê (`403 platform_admin_only`) |

Dentro da linha de um provedor, cinco painéis: equipe, plano, cadastro, gateway de pagamento
e GenieACS.

---

## 4. Portal do assinante

Aplicação à parte, com porta e sessão próprias (`portalApp`). O cliente final entra com o ID
de cliente e a senha do portal, e alcança o que é dele: dados da conexão, troca de senha do
WiFi e faturas quando o SGP está ligado.

**Chamados e aviso de falha (assinante).** A aba Início mostra se há queda na região da ONT (`GET /api/customer/outage`, do incidente aberto que o painel já detecta: só área, início e previsão) ou "Tudo certo", com o atalho "Estou sem internet — abrir chamado". A aba **Chamados** (`GET`/`POST /api/customer/tickets`, só sessão de assinante; o contrato vem da ONT da sessão, nunca do navegador) tem um assistente de 3 passos (assunto, detalhes, enviado com protocolo) e a lista dos chamados do assinante; máximo de 3 abertos por contrato. Cada chamado é gravado em `portal_tickets` (texto do cliente e telefone: sem prazo, sai pela exclusão do art. 18, vai no dossiê), abre a ocorrência no SGP quando "Chamados no SGP" está ligado (falha do SGP não impede o chamado), deixa uma nota interna na conversa do assinante e se liga ao incidente de queda em andamento. Na equipe, WhatsApp › **Chamados do portal** (`GET /api/whatsapp/portal-tickets`, `whatsapp.read`) lista com a situação da ONT; **Responder no WhatsApp** abre a conversa e **Marcar resolvido** (`POST /api/whatsapp/portal-tickets/:id/resolve`, `whatsapp.send`, com auditoria sem o texto do cliente) avisa o assinante, respeitando o opt-out. Desligável em Configurações › Portal (`portalTickets`, ligado por padrão).

**Indique e ganhe (assinante).** A aba "Indique" do portal mostra o link pessoal do assinante (`GET /api/customer/referral/mine`, só sessão de assinante; o contrato vem da ONT da sessão) com **Compartilhar**/**Copiar** e a lista de quem ele indicou, **só pelo primeiro nome e pela situação** (nunca telefone, contrato nem a nota do operador). A aba só aparece quando há como montar o link, isto é, com endereço do portal configurado (`<slug>.PORTAL_BASE_DOMAIN` ou o salvo em Indicações › Configurações). A confirmação e a recompensa continuam sendo do operador, em WhatsApp › Indicações.

**Formulário geral de indicação.** `<portal>/indique` (sem token) é o link geral do convite de fim de conversa no WhatsApp: quem indica, mesmo sem ser cliente, deixa nome e WhatsApp e informa o amigo (`POST /api/customer/referral` sem `t`). Em Indicações › Configurações, "Link geral" em branco usa esse formulário; preenchido, vale o que foi salvo. Essas indicações aparecem na lista com "Sem contrato" no lugar do indicador. O link pessoal é curto (`/indique?t=2.<provedor>.<contrato>.<assinatura>`, uns 70 caracteres; os links antigos continuam valendo) e o "Link geral" salvo precisa ter até 120 caracteres: um endereço de formulário do SGP, com tokens, é recusado — deixe em branco para usar `<portal>/indique`.

**Indicação lançada à mão (ficha do contato).** Quem tem `campaigns.manage` registra, no cartão "Indicação" da ficha (ou no campo "Indicado por" de Editar cadastro), a revenda ou o cliente que indicou um cliente que não veio pelo link (`POST /api/whatsapp/referrals/manual`; busca em `GET /referrals/referrers`, revendas primeiro; leitura em `GET /referrals/by-contract`). O diálogo mostra a consequência antes de confirmar: revenda vincula o cliente com as taxas dela (comissão, prazo, bônus); cliente deixa 1 mensalidade grátis devida. Só a checagem de data de criação do contrato é ignorada; continuam recusados a auto-indicação, a mesma pessoa (CPF/CNPJ) e o contrato já vinculado. A indicação nasce com a nota "Lançada manualmente por <quem>" e a trilha grava `whatsapp.referral_manual`. Desfazer o vínculo não está nesta tela. Cliente criado só no painel (sem contrato no SGP) mostra o cartão "Indicação" com o aviso de que a indicação é ligada ao contrato; o registro só fica disponível depois que o cliente tem contrato.

**Portal do assinante — faturas pagas e "Instalar como app".** A aba Faturas ganha o seletor "Em aberto | Pagas": `GET /api/customer/billing/paid` (sessão de assinante; contrato da ONT da sessão; 404 `billing_disabled` com o portal de faturas desligado) devolve as 12 últimas pagas só com `id, description, amount, dueDate, paidAt` (nada de linha digitável, código de barras, pix ou link). Cada uma abre o **Comprovante** montado no navegador (compartilhar texto, imprimir/salvar PDF); o SGP não tem recibo próprio. Na aba Início, o cartão "Instalar como app" usa o PWA (`lib/pwa.ts`): botão quando o navegador guardou o pedido de instalação, dica "Compartilhar › Adicionar à Tela de Início" no iPhone, some se já instalado ou dispensado (`localStorage`).

**Cadastrar no SGP (ficha de cliente criado só no painel).** Na ficha com a etiqueta "Criado no painel", quem tem `contacts.edit` + `sgp.act` vê o botão **Cadastrar no SGP** (também no cartão Indicação sem contrato). O diálogo lista o que falta na ficha (CPF/CNPJ, rua, bairro, cidade, CEP, UF) com atalho para Editar; completa, pede plano, vencimento, login (com checagem de uso), senha e vendedor/técnico (`POST /api/contacts/:key/sgp`, pré-cadastro do SGP). Os dados do cliente são os da própria ficha; se o SGP já tem o CPF/CNPJ a rota recusa (409 `already_in_sgp`). Com o id devolvido pelo SGP a **mesma ficha** é re-chaveada (`panel:<hex>` → id do SGP, `source` passa a `sgp`; edições, notas, conversas e a chave `c:<id>` ficam), sem segunda ficha; sem id, nada muda e a próxima sincronização junta pelo documento. Trilha: `contact.sgp_created`. O Asaas é separado (Configurações › Asaas › "Permitir gravar clientes" + botão "Criar no Asaas").

**Planos por cidade no formulário de cadastro.** Em Indicações › Configurações, o bloco **Planos por cidade** (`campaigns.manage`) define, para cada cidade, quais planos do SGP o formulário de cadastro oferece, com nome amigável, descrição curta, valor, desconto e um destaque ("mais escolhido") por cidade. O desconto é do provedor, igual para todas as revendas. O catálogo fica em `Setting` (`referral_plan_catalog`) e é lido/salvo em `GET|PUT /api/whatsapp/referrals/plan-catalog` (auditoria `whatsapp.referral_plan_catalog_updated`). No formulário público, a cidade (do CEP ou digitada, comparada sem acento nem caixa) mostra só os planos dela, em cartões com o valor riscado e o valor com desconto, e o quadro "Você escolheu". Cidade fora do catálogo: aviso e envio bloqueado; o servidor também recusa (`city_not_served`, `plan_not_available`). Sem nenhuma cidade configurada, o formulário continua oferecendo todos os planos do SGP.

**Cadastrar cliente pela revenda (anexos obrigatórios e CEP).** Em "Minha revenda", o botão **Cadastrar cliente** abre o mesmo formulário do link de indicação com `&cadastro=1` (cadastro completo, todos os campos obrigatórios). O formulário preenche o endereço pelo CEP (`GET /api/customer/referral/cep/:cep`, público, por IP; rua, bairro, cidade e UF só onde o campo está vazio) e exige **frente e verso do documento e o comprovante de endereço**. A regra é do servidor e vale para todo cadastro completo (com CPF/CNPJ): sem os três anexos a resposta é 400 `attachments_required`; o formulário simples (nome e telefone) não mudou. Cada arquivo sobe antes, um a um (`POST /api/customer/referral/attachments?t=&kind=doc_front|doc_back|address_proof`, corpo cru, jpeg/png/webp/pdf, até 8 MB; o navegador reduz fotos grandes) e o envio final referencia os ids. Os arquivos ficam **cifrados** em disco, nunca no log, e o anexo solto some em 2 h. Na fila de conferência (Indicações › Aguardando conferência), quem tem `campaigns.manage` vê os três chips e **Ver** (`GET /api/whatsapp/referrals/:id/attachments/:attId`, cada consulta grava `whatsapp.referral_attachment_viewed` na trilha, sem nome nem dado do cliente). Os arquivos são apagados 30 dias depois de a indicação sair de "novo" (confirmada, premiada ou perdida) e na exclusão do art. 18; o dossiê do titular lista só os metadados.

**Cadastro completo do indicado e fila de conferência.** O mesmo link de indicação (pessoal ou `<portal>/indique`) aceita, opcionalmente, o cadastro completo: CPF/CNPJ, CEP e endereço, plano e vencimento (as listas vêm da pré-venda do SGP) e o aceite de uso dos dados (`POST /api/customer/referral` com `document`; sem `consent: true` a resposta é 400). O documento é guardado **cifrado** e aparece mascarado na lista; o completo só sai em `GET /api/whatsapp/referrals/:id/document` (`campaigns.manage`), e cada consulta grava `whatsapp.referral_document_viewed` na trilha. Pedidos com cadastro e situação "Novo" aparecem em Indicações › **Aguardando conferência** (contador em `counts.awaiting`); **Recusar** move para "Perdido". Se o CPF/CNPJ ou o telefone já é de um cliente, a linha mostra "ATENÇÃO: já é cliente" só para a equipe (o indicado recebe a mesma resposta de sempre). O **aceite de ofertas** é uma caixa separada e opcional (`marketing_consent`): o aceite do cadastro vale só para análise, cadastro e contato da instalação; propaganda exige o segundo aceite. Os dados são mantidos (sem apagamento automático por padrão).

**Conferir e cadastrar.** Na fila "Aguardando conferência", o botão **Conferir e cadastrar** abre `/contacts/new?pedido=<id>` (exige `campaigns.manage`): nome, WhatsApp, endereço, plano e vencimento do pedido preenchem o formulário e o CPF/CNPJ dispara a consulta do passo 1 sozinho (o documento vem de `GET /api/whatsapp/referrals/:id/document`, que grava a trilha). Ao criar o cliente, se ele tem exatamente um contrato, a indicação é confirmada na hora (`POST /referrals/:id/confirm`: vínculo de revenda ou mensalidade devida). Se a confirmação for recusada (auto-indicação, mesma pessoa, já vinculado) ou o contrato ainda não chegou do SGP, o cliente fica criado e o pedido continua na fila para confirmar à mão.

**Marca do provedor.** Em Configurações › Portal, o provedor define o **nome**, a **cor principal** (`#RRGGBB`) e o **logo** (PNG, JPEG ou WebP até 256 KB; SVG não, porque sai da mesma origem e pode carregar script). Fica em `app_state['portal_brand']`, por provedor, e o portal lê sem sessão em `GET /api/customer/brand` (e `/brand/logo`), para a tela de login já sair com a marca do host. Sem nada salvo, o portal mostra a marca do sistema como sempre. Edição pelo painel: `GET/PUT /api/settings/portal-brand` e `PUT/DELETE /api/settings/portal-brand/logo`.

Não compartilha sessão com o painel, e a origem é verificada (`portalOriginGuard`).

Proteções do login e das ações sensíveis:

- **Trava por conta**: 10 tentativas erradas em 15 minutos travam o ID por 15 minutos
  (`AccountLockout`, a mesma regra do painel). O operador destrava ao redefinir a senha do portal.
- **Ver a senha do Wi-Fi salva** pede a senha do portal de novo (`POST /api/customer/wifi/:index/password`).
- **Trilha**: travas, trocas de Wi-Fi, revelações de senha e pedidos de liberação em confiança
  entram na tela Auditoria (autor `system`, com o ID do cliente). Nunca senha nem SSID.
- Respostas do portal saem com `Cache-Control: no-store`.
- **2FA opcional** (Configurações › Portal): código de 6 dígitos por WhatsApp nas ações sensíveis; quem não pode receber segue sem ele e a dispensa fica na Auditoria.
- **Entrar com CPF ou e-mail.** O assinante entra com o CPF/CNPJ ou o e-mail do cadastro (`POST /api/customer/login/identity` com `identifier`); o código `CSG-…` continua valendo. Senha inicial: os **5 primeiros dígitos do CPF/CNPJ**, calculados na hora (nada é guardado), valendo só até o cliente criar a própria senha ou o operador gerar outra (colunas `initial_password_off`/`initial_password_used`). Enquanto ela está em uso o portal mostra a faixa "Crie a sua própria senha" e **bloqueia ver/trocar o Wi-Fi** (`403 own_password_required`). Mais de um contrato no mesmo CPF: depois de a senha conferir, o cliente escolhe o contrato (`POST /login/choose`, passe assinado de 5 min). Mesma trava de tentativas do login por código; a resposta não distingue CPF existente de inexistente. Configurações › Portal liga/desliga a senha inicial (`portalInitialPassword`, ligada por padrão); a trilha registra `portal_customer.initial_login`. Só entra quem já tem conta de ONT no portal (vínculo `sgp_links.account_id`).
- **Sair** encerra a sessão no servidor (cookie copiado deixa de valer). O assinante **troca a própria senha** no portal; o aviso por WhatsApp na troca de Wi-Fi é opcional (Configurações › Portal).

### Programa de indicação e revendas

**Operador (WhatsApp › Indicações, `/whatsapp`, rotas `/api/whatsapp/referrals*` e `/api/whatsapp/resellers*`)** — duas abas:

- **Clientes que indicam**: cada indicação nasce pendente; o operador a **confirma** (liga o indicado a um contrato do SGP, `POST /referrals/:id/confirm`) e, quando a regra é cumprida, a recompensa fica **Concedida** (`POST /referrals/:id/grant`). Autoindicação e quem já era cliente não valem.
- **Revendas**: a lista de revendas, suspender/reativar (`PATCH /resellers/:id`), encerrar (`DELETE /resellers/:id`, reversível) e **Marcar como pago** (`POST /resellers/:id/pay`).
- **Ver como revenda** (botão em cada linha, inclusive suspensa): abre, só para leitura, o painel que a revenda vê no portal (`GET /resellers/:id/portal-preview`, exige `campaigns.manage`). Não cria sessão de revenda, não envia lembrete e grava na trilha `whatsapp.reseller_previewed` (sem dados de clientes).
- **Configurações**: os padrões para novas revendas (bônus, comissão, prazo e o modelo do lembrete; `PUT /resellers/defaults`). Aparecem só para leitura; o botão **Editar** libera os campos, e **Salvar** ou **Cancelar** fecha a edição, para ninguém trocar um valor por acidente.
- Em **Contatos**, o perfil tem **Tornar revenda** (`POST /resellers`), que libera a aba no portal daquele cliente. O contrato precisa ter **CPF/CNPJ válido no SGP**: ele é o usuário do login da revenda. Cliente **criado só no painel** (sem contrato nem cadastro no SGP) também vira revenda: a chave é a da ficha (`c:<id>`) e o CPF/CNPJ vem do cadastro da ficha (preencha em Editar); sem ele o painel recusa. Ao criar, o painel mostra **uma vez** o CPF/CNPJ e a senha gerada (botão Copiar); em **Revendas**, **Nova senha** / **Gerar senha** (`POST /resellers/:id/password`) troca a senha, derruba as sessões abertas e mostra a nova. Só o hash fica guardado, e a trilha registra a geração sem a senha. O diálogo também traz o **endereço do portal** (`<slug>.PORTAL_BASE_DOMAIN/?revenda=1`, que abre já em "Sou revenda"); como publicar o portal e a entrada única `/revenda` (a revenda digita o código do provedor e vai ao portal dele; `GET /api/public/portal-address`) está em `docs/saas-operations.md`. Quando o contato já é revenda, a ficha mostra **Ver como revenda** (a mesma visão somente leitura de Indicações › Revendas, para quem gere campanhas).
- A **pré-visualização do link** (WhatsApp, Telegram) vem do HTML do portal: com `?revenda=1` o título é "Portal da Revenda · <provedor>"; sem, "Portal do Cliente · <provedor>" (`services/portalHead.js`). O WhatsApp guarda a pré-visualização em cache: um link já compartilhado demora a mudar; para forçar, acrescente `&v=2` ao endereço.
- O **portal da revenda** ("Minha revenda") mostra: saudação e condições dela (bônus, % e prazo), o **link de indicação** (copiar, compartilhar, QR code), as **indicações em andamento** (quem ela indicou e ainda não virou cliente: só primeiro nome, data e se é novo ou em contato), os clientes vinculados, o **extrato de comissões** (até 200 lançamentos: bônus, comissão e estorno, com situação) e o relatório (**Imprimir / Salvar PDF**, que imprime uma cópia do relatório mesmo na visão "Ver como revenda", e **Baixar CSV**, com título, totais, filtro, clientes vinculados e extrato). Uma barra de **filtros** (atalhos A receber / Recebido / Clientes em atraso; período — este mês, mês passado, 3 meses, ano ou datas; tipo do lançamento; situação do lançamento; situação do cliente; busca por nome) vale para a tela, o PDF e o CSV; o período usa a data do pagamento para o que já foi pago e a do lançamento para o resto, e os totais são recalculados sobre o filtro (tudo no navegador, sobre os 200 lançamentos). O cabeçalho usa nome e logo do provedor (Configurações › Marca do portal). Revenda sem contrato indica pelo mesmo link: o formulário público acha o cadastro pela chave da ficha. A revenda que entra só com CPF/CNPJ pode **trocar a própria senha** no fim da página (a atual é conferida na mesma trava do login; as outras sessões caem e a do aparelho segue; sem 2FA, que é por conta de ONT). A revenda também é **avisada por WhatsApp** (conta de cobrança, mensagem livre) quando o acerto de comissão é pago e quando clientes dela passam a atrasar (uma mensagem por revenda, um aviso por atraso, varredura a cada 6 h); desligável em Configurações › Portal ("Avisar a revenda por WhatsApp") e respeita o opt-out.

Regras: a revenda ganha um **bônus** na primeira fatura paga de cada cliente ligado (padrão R$ 50) e **5% de comissão** só sobre **mensalidade paga**, por **24 meses a partir da confirmação** do vínculo (24 meses por padrão, configurável de 1 a 60 por revenda); multa e juros não entram, e fatura estornada desfaz o valor. **O pagamento à revenda é feito pelo operador, fora do painel**, e registrado em "Marcar como pago". Uma conferência diária das faturas no SGP apura o que foi pago.

O que identifica uma mensalidade é a descrição da fatura, que varia por instalação do SGP: o ajuste **`resellerInvoicePattern`** (Setting) guarda a expressão usada para reconhecê-la. Sem o ajuste vale o padrão: a descrição contém `mensalidade` e NÃO contém `multa`, `juros` nem `acréscimo` (sem diferença de maiúsculas e acentos), então "Mensalidade 12/2026" conta e "Multa mensalidade" não. O ajuste, quando preenchido, substitui o padrão por inteiro. O dia das datas do programa (início e fim da janela, data de pagamento do SGP) é o de Brasília (UTC-3).

**Como a revenda entra.** Duas formas, na mesma tela de login do portal. Quem tem ONT entra como sempre (ID de cliente + senha) e ganha a aba **Minha revenda**. A revenda **sem ONT** usa **Sou revenda**: CPF/CNPJ do cadastro no SGP + a senha gerada (`POST /api/customer/reseller/login`, com a mesma trava de 10 erros em 15 minutos). A sessão dela é de outro tipo (`tokenType: 'reseller'`) e só alcança `/reseller`, `/reseller/remind`, `/session` e `/logout`: não abre conexão, Wi-Fi nem faturas. O CPF nunca é a senha. Suspender ou encerrar a revenda, ou ela pedir a exclusão dos dados, derruba o acesso.

**Portal (aba "Minha revenda")** — só existe para quem é revenda (`isReseller`). Lê `GET /api/customer/reseller`: quatro totais (clientes vinculados, em atraso, comissão a receber, já recebido) e uma lista com nome, situação do pagamento (em dia, atrasada N dias, sem informação, vínculo encerrado) e prazo. A revenda **não vê endereço nem telefone** dos clientes. Totais em centavos; `openAmount` de cada cliente em reais.

**Lembrar cliente (revenda).** Na aba "Minha revenda", cada cliente atrasado ganha o botão **Lembrar cliente** (`POST /api/customer/reseller/remind`, corpo `{ linkId }`): o cliente recebe, na hora, o modelo de WhatsApp que o provedor escolheu, pelo número do provedor. A revenda nunca vê nem digita telefone ou texto; manda só o id do próprio vínculo. O botão só aparece quando há modelo e o limite abaixo não vale; depois do envio a linha mostra "Próximo lembrete em N dias". Limites: **1 lembrete a cada 7 dias por vínculo**; **não sai se a régua automática cobrou o contrato nos últimos 3 dias**; respeita o **não-perturbe** do cliente e a **janela de envio da régua**; a fatura é conferida ao vivo no SGP. Recusas: `no_template`, `not_late`, `too_soon`, `dunning_recent`, `outside_hours`, `cannot_send` (genérica, para não revelar o motivo, como o não-perturbe) e `sgp_unavailable`. O envio respeita também a **pausa da régua** (comprovante recebido ou pausa do operador: recusa genérica `cannot_send`) e deixa uma **nota interna na conversa do cliente** ("Lembrete de cobrança enviado a pedido da revenda ...", só o nome da revenda). O botão também some sem o complemento de WhatsApp ou sem conta de cobrança conectada, e o endpoint tem limite próprio de toques. Cada envio fica registrado na tabela `reseller_reminders`. O modelo é escolhido em WhatsApp > Indicações > Configurações ("Modelo do lembrete ao cliente atrasado", `reminderTemplateId` em `PUT /resellers/defaults`); sem modelo o botão não aparece para nenhuma revenda.

**Limites conhecidos.** O SGP devolve no máximo 24 faturas por contrato; se ele as listar da mais antiga para a mais nova, uma fatura atrasada pode passar despercebida (a conferência diária registra um aviso no log quando a resposta vem cheia). A comissão retida de uma revenda suspensa, cuja janela de comissão (24 meses por padrão, configurável de 1 a 60 por revenda) já fechou, continua retida até o operador decidir.

---

## 5. Quem enxerga o quê, por papel

Os quatro papéis e o que cada um abre, do mais restrito ao mais amplo:

| Papel | Alcança |
| --- | --- |
| **viewer** | três capacidades — lista de aparelhos, mapa e catálogo. Dos nove itens de menu, abre **três**: Operação, Inventário e Topologia |
| **tech** | o acima, mais inspecionar e escrever no aparelho, provisionamento, SGP, segredos do cliente — e `whatsapp.read`, que lhe abre WhatsApp e Contatos |
| **admin** | o acima, mais configuração, equipe, exportação, trilha, relatórios, financeiro (`finance.manage`: contas a receber e a pagar), dossiê e exclusão de titular |
| **owner** | **as mesmas permissões de `admin`** |
| *administrador de plataforma* | não é papel, é uma chave à parte: soma-se ao papel que a pessoa tem no provedor dela |

**`owner` e `admin` não diferem em permissão** — `MATRIX` dá o mesmo conjunto aos dois
(`permissions.js:194-195`). O que `owner` tem a mais é poder sobre o próprio papel: só um
`owner` cria ou convida outro `owner`, e só ele rebaixa ou remove um. É regra de quem manda em
quem, não de qual tela abre — e o painel recusa remover o último `owner` de um provedor.

A permissão exigida por cada tela está na seção 2. A fonte é `backend/src/config/permissions.js`,
e `backend/test/role-reach.test.js` fixa o alcance de cada papel.

> A primeira versão desta tabela dizia que um `viewer` abre **dois** dos nove itens. Era erro de
> contagem minha: `devices.list` abre **duas** telas — Operação e Inventário —, não uma. Quem
> mede isso agora é `frontend/test/screens.test.ts`, que afirma exatamente quais três itens o
> papel alcança, em vez de confiar na conta de quem escreveu.
