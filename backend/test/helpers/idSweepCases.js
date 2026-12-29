/**
 * Toda rota do painel endereçada por um id de linha, numa lista só.
 *
 * Mora aqui e não dentro da suíte porque dois testes a leem: a varredura em
 * `tenant-id-sweep.test.js`, que faz cada chamada de verdade, e a cobertura em
 * `route-coverage.test.js`, que confere que nenhuma rota endereçada por id
 * ficou de fora dela. Ler a lista de dentro do arquivo de teste faria o
 * segundo subir os servidores do primeiro só para contar casos.
 *
 * Cada caso diz:
 *
 * - `chave`   qual linha semeada usar (o seed devolve um objeto com estas chaves);
 * - `tabela`  onde conferir, depois, que a linha do vizinho ficou intacta;
 * - `coluna`  por qual coluna a rota endereça a linha (`id`, salvo quando a
 *             chave natural é que vai na URL, como o `node_id` do mapa);
 * - `path`     `(id, semeados)`: o segundo argumento traz os ids semeados do MESMO provedor, para a
 *             rota que leva dois ids na URL;
 * - `esperado` o status que a rota tem que dar ao id do vizinho — 404 quase
 *             sempre, e o que não for 404 tem o motivo escrito ao lado;
 * - `controleSoNaoAchou` para as rotas que alcançam a rede quando o id resolve:
 *             o controle exige que a instância tenha sido encontrada, não que a
 *             chamada tenha dado certo.
 */
export const casos = [
  {
    // O Telegram dos clientes. Nenhuma destas rotas apaga a linha do bot, então a
    // ordem não importa. No controle o bot está desligado: a resposta é 409
    // `bot_unavailable`, que só se chega DEPOIS de achar a conversa, e sem
    // chamar o Telegram.
    chave: 'telegramConversation',
    label: 'GET /api/telegram-chat/conversations/:id/messages',
    method: 'GET',
    path: (id) => `/api/telegram-chat/conversations/${id}/messages`,
    tabela: 'telegram_conversations'
  },
  {
    chave: 'telegramConversation',
    label: 'POST /api/telegram-chat/conversations/:id/messages',
    method: 'POST',
    path: (id) => `/api/telegram-chat/conversations/${id}/messages`,
    body: { text: 'oi' },
    tabela: 'telegram_conversations'
  },
  {
    chave: 'telegramConversation',
    label: 'POST /api/telegram-chat/conversations/:id/closed',
    method: 'POST',
    path: (id) => `/api/telegram-chat/conversations/${id}/closed`,
    body: { closed: true },
    tabela: 'telegram_conversations'
  },
  {
    // Vincular a um contrato que não existe: a resposta é `subscriber_not_found`,
    // que só se chega DEPOIS de achar a conversa.
    chave: 'telegramConversation',
    label: 'POST /api/telegram-chat/conversations/:id/subscriber',
    method: 'POST',
    path: (id) => `/api/telegram-chat/conversations/${id}/subscriber`,
    body: { contract: 'CONTRATO-QUE-NAO-EXISTE' },
    tabela: 'telegram_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'telegramConversation',
    label: 'DELETE /api/telegram-chat/conversations/:id/subscriber',
    method: 'DELETE',
    path: (id) => `/api/telegram-chat/conversations/${id}/subscriber`,
    tabela: 'telegram_conversations'
  },
  {
    // O Messenger. As três rotas da conversa vêm antes da que desconecta a
    // Página: o controle desta apaga a Página e, em cascata, a conversa.
    chave: 'messengerConversation',
    label: 'GET /api/messenger/conversations/:id/messages',
    method: 'GET',
    path: (id) => `/api/messenger/conversations/${id}/messages`,
    tabela: 'messenger_conversations'
  },
  {
    // No controle, a conversa semeada não tem mensagem recente e a resposta é
    // 409 (janela fechada) — que só se chega DEPOIS de achar a conversa, e sem
    // chamar a Meta.
    chave: 'messengerConversation',
    label: 'POST /api/messenger/conversations/:id/messages',
    method: 'POST',
    path: (id) => `/api/messenger/conversations/${id}/messages`,
    body: { text: 'oi' },
    tabela: 'messenger_conversations'
  },
  {
    // O arquivo do anexo. A mensagem semeada tem um arquivo de verdade em disco,
    // então o controle SERVE (200) e o vizinho dá 404.
    chave: 'messengerMessage',
    label: 'GET /api/messenger/messages/:id/attachment',
    method: 'GET',
    path: (id) => `/api/messenger/messages/${id}/attachment`,
    tabela: 'messenger_messages'
  },
  {
    // Reenviar uma resposta que falhou. No controle a mensagem semeada é uma
    // ENTRADA, e a resposta é `not_retryable` (409) — que só se alcança depois
    // de achá-la, e sem chamar a Meta; o que não pode aparecer é 404 no controle.
    chave: 'messengerMessage',
    label: 'POST /api/messenger/messages/:id/retry',
    method: 'POST',
    path: (id) => `/api/messenger/messages/${id}/retry`,
    body: {},
    tabela: 'messenger_messages'
  },
  {
    chave: 'messengerConversation',
    label: 'POST /api/messenger/conversations/:id/closed',
    method: 'POST',
    path: (id) => `/api/messenger/conversations/${id}/closed`,
    body: { closed: true },
    tabela: 'messenger_conversations'
  },
  {
    // Vincular a conversa a um contrato. No controle o contrato não existe, e a
    // resposta é `subscriber_not_found` — que só se chega DEPOIS de achar a
    // conversa; o que não pode aparecer é `conversation_not_found`.
    chave: 'messengerConversation',
    label: 'POST /api/messenger/conversations/:id/subscriber',
    method: 'POST',
    path: (id) => `/api/messenger/conversations/${id}/subscriber`,
    body: { contract: 'CONTRATO-QUE-NAO-EXISTE' },
    tabela: 'messenger_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'messengerConversation',
    label: 'DELETE /api/messenger/conversations/:id/subscriber',
    method: 'DELETE',
    path: (id) => `/api/messenger/conversations/${id}/subscriber`,
    tabela: 'messenger_conversations'
  },
  {
    // Assinar de novo os campos do webhook. No controle a Página semeada não tem
    // token e a resposta é 400 (`missing_token`) — que só se chega DEPOIS de
    // achar a Página, e sem chamar a Meta.
    chave: 'messengerPage',
    label: 'POST /api/messenger/pages/:id/subscribe',
    method: 'POST',
    path: (id) => `/api/messenger/pages/${id}/subscribe`,
    tabela: 'messenger_pages'
  },
  {
    chave: 'messengerPage',
    label: 'DELETE /api/messenger/pages/:id',
    method: 'DELETE',
    path: (id) => `/api/messenger/pages/${id}`,
    tabela: 'messenger_pages'
  },
  {
    // O dossiê LGPD de um assinante. A rota mais perigosa da lista: devolve
    // tudo o que existe sobre uma pessoa, e apontá-la para o id do vizinho
    // entregaria o dossiê de um assinante de outro ISP.
    chave: 'customerAccount',
    label: 'GET /api/customers/:accountId/export',
    method: 'GET',
    path: (id) => `/api/customers/${id}/export`,
    tabela: 'customer_accounts'
  },
  {
    // E a exclusão do mesmo assinante. O id do vizinho tem que dar 404 antes de
    // qualquer validação de corpo: um 409 dizendo "aposente a conta primeiro"
    // já teria confirmado que a linha existe.
    //
    // No controle, o id do próprio beta dá 409 e não 404 — a conta semeada está
    // ativa, e a rota exige aposentar antes. É o controle que se quer: um 409
    // só se chega DEPOIS de a conta ter sido encontrada, e a varredura não
    // destrói a linha que usa.
    chave: 'customerAccount',
    label: 'DELETE /api/customers/:accountId',
    method: 'DELETE',
    path: (id) => `/api/customers/${id}`,
    tabela: 'customer_accounts'
  },
  {
    chave: 'user',
    label: 'PATCH /api/users/:id',
    method: 'PATCH',
    path: (id) => `/api/users/${id}`,
    body: { role: 'viewer' },
    tabela: 'users'
  },
  {
    // Desligar o 2FA de alguém da equipe. O id do vizinho tem que dar 404 antes
    // de qualquer outra regra: um 409 "trabalha em outro provedor" ou "não tem
    // 2FA" já teria dito que a pessoa existe. No controle, a pessoa semeada não
    // tem 2FA e a resposta é 409 — que só se alcança depois de achá-la aqui.
    // Antes do DELETE: o controle dele encerra o vínculo da pessoa semeada.
    chave: 'user',
    label: 'POST /api/users/:id/mfa-reset',
    method: 'POST',
    path: (id) => `/api/users/${id}/mfa-reset`,
    tabela: 'users'
  },
  {
    // O cadastro da equipe (CPF, endereço…). O id do vizinho tem que dar 404
    // antes de qualquer validação: uma recusa de campo já diria que a pessoa
    // existe. O controle é o próprio operador do beta lendo/editando o seu.
    // Antes do DELETE, que encerra o vínculo da pessoa semeada.
    chave: 'user',
    label: 'GET /api/users/:id/profile',
    method: 'GET',
    path: (id) => `/api/users/${id}/profile`,
    tabela: 'users'
  },
  {
    chave: 'user',
    label: 'PATCH /api/users/:id/profile',
    method: 'PATCH',
    path: (id) => `/api/users/${id}/profile`,
    body: { jobTitle: 'Técnico' },
    tabela: 'users'
  },
  {
    // A foto do operador: mesmo 404 para o id do vizinho, antes de olhar a imagem.
    // O corpo é um PNG 1×1 válido, para o controle (o próprio operador) chegar a gravar.
    chave: 'user',
    label: 'PUT /api/users/:id/avatar',
    method: 'PUT',
    path: (id) => `/api/users/${id}/avatar`,
    body: { image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' },
    tabela: 'users'
  },
  {
    chave: 'user',
    label: 'DELETE /api/users/:id/avatar',
    method: 'DELETE',
    path: (id) => `/api/users/${id}/avatar`,
    tabela: 'users'
  },
  {
    chave: 'user',
    label: 'DELETE /api/users/:id',
    method: 'DELETE',
    path: (id) => `/api/users/${id}`,
    tabela: 'users'
  },
  {
    chave: 'tag',
    label: 'PATCH /api/whatsapp/tags/:id',
    method: 'PATCH',
    path: (id) => `/api/whatsapp/tags/${id}`,
    body: { name: 'Renomeada' },
    tabela: 'wa_tags'
  },
  {
    chave: 'tag',
    label: 'DELETE /api/whatsapp/tags/:id',
    method: 'DELETE',
    path: (id) => `/api/whatsapp/tags/${id}`,
    tabela: 'wa_tags'
  },
  {
    chave: 'conversation',
    label: 'GET /api/whatsapp/conversations/:id',
    method: 'GET',
    path: (id) => `/api/whatsapp/conversations/${id}`,
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'PUT /api/whatsapp/conversations/:id/tags',
    method: 'PUT',
    path: (id) => `/api/whatsapp/conversations/${id}/tags`,
    body: { tagIds: [] },
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    // "Não quer promoções" marcado e desmarcado pela equipe. O id do vizinho
    // dá 404 antes de qualquer escrita em `wa_marketing_opt_outs`.
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/marketing-opt-out',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/marketing-opt-out`,
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'DELETE /api/whatsapp/conversations/:id/marketing-opt-out',
    method: 'DELETE',
    path: (id) => `/api/whatsapp/conversations/${id}/marketing-opt-out`,
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    // A indicação de um cliente: o estado mudado por quem atende. O id do
    // vizinho dá 404 antes de qualquer validação do corpo.
    chave: 'referral',
    label: 'PATCH /api/whatsapp/referrals/:id',
    method: 'PATCH',
    path: (id) => `/api/whatsapp/referrals/${id}`,
    body: { status: 'contacted' },
    tabela: 'customer_referrals'
  },
  {
    // Confirmar e conceder: a indicação do vizinho dá 404 antes de olhar o contrato.
    chave: 'referral',
    label: 'POST /api/whatsapp/referrals/:id/confirm',
    method: 'POST',
    path: (id) => `/api/whatsapp/referrals/${id}/confirm`,
    body: { contract: '1001' },
    tabela: 'customer_referrals'
  },
  {
    // O documento completo: o pedido do vizinho dá 404 antes de decifrar.
    chave: 'referral',
    label: 'GET /api/whatsapp/referrals/:id/document',
    method: 'GET',
    path: (id) => `/api/whatsapp/referrals/${id}/document`,
    tabela: 'customer_referrals'
  },
  {
    // O anexo (documento ou comprovante de endereço) do cadastro completo: a rota leva o id da
    // indicação e o do anexo, ambos do vizinho (o segundo argumento do `path` traz os ids do
    // MESMO provedor). O controle dá 200 com os bytes decifrados.
    chave: 'referralAttachment',
    label: 'GET /api/whatsapp/referrals/:id/attachments/:attId',
    method: 'GET',
    path: (id, semeados) => `/api/whatsapp/referrals/${semeados.referral}/attachments/${id}`,
    tabela: 'referral_attachments'
  },
  {
    chave: 'referral',
    label: 'POST /api/whatsapp/referrals/:id/grant',
    method: 'POST',
    path: (id) => `/api/whatsapp/referrals/${id}/grant`,
    tabela: 'customer_referrals'
  },
  // Revendas: a do vizinho dá 404 antes de qualquer validação ou acerto.
  {
    chave: 'reseller',
    label: 'PATCH /api/whatsapp/resellers/:id',
    method: 'PATCH',
    path: (id) => `/api/whatsapp/resellers/${id}`,
    body: { status: 'suspended' },
    tabela: 'reseller_accounts'
  },
  {
    chave: 'reseller',
    label: 'POST /api/whatsapp/resellers/:id/pay',
    method: 'POST',
    path: (id) => `/api/whatsapp/resellers/${id}/pay`,
    // O valor certo do próprio beta: o controle paga de verdade (200), e o do
    // alfa tem que dar 404 sem tocar no livro dele.
    body: (semeados) => ({ expectedCents: semeados.resellerLedgerCents }),
    tabela: 'reseller_accounts'
  },
  {
    chave: 'reseller',
    label: 'POST /api/whatsapp/resellers/:id/password',
    method: 'POST',
    path: (id) => `/api/whatsapp/resellers/${id}/password`,
    tabela: 'reseller_accounts'
  },
  {
    chave: 'reseller',
    label: 'GET /api/whatsapp/resellers/:id/portal-preview',
    method: 'GET',
    path: (id) => `/api/whatsapp/resellers/${id}/portal-preview`,
    tabela: 'reseller_accounts'
  },
  {
    chave: 'reseller',
    label: 'DELETE /api/whatsapp/resellers/:id',
    method: 'DELETE',
    path: (id) => `/api/whatsapp/resellers/${id}`,
    tabela: 'reseller_accounts'
  },
  {
    chave: 'template',
    label: 'PUT /api/whatsapp/templates/:id',
    method: 'PUT',
    path: (id) => `/api/whatsapp/templates/${id}`,
    body: { name: 'segunda-via', body: 'Outro texto', category: 'cobranca' },
    tabela: 'wa_templates'
  },
  {
    // Um item da base de conhecimento da IA de vendas. O id do vizinho dá 404
    // antes de qualquer validação do corpo.
    chave: 'aiKnowledge',
    label: 'PUT /api/whatsapp/ai-knowledge/:id',
    method: 'PUT',
    path: (id) => `/api/whatsapp/ai-knowledge/${id}`,
    body: { title: 'Outro título' },
    tabela: 'wa_ai_knowledge'
  },
  {
    chave: 'aiKnowledge',
    label: 'DELETE /api/whatsapp/ai-knowledge/:id',
    method: 'DELETE',
    path: (id) => `/api/whatsapp/ai-knowledge/${id}`,
    tabela: 'wa_ai_knowledge'
  },
  {
    // O plano do catálogo da IA de vendas: o preço que a IA cita é decisão de
    // cada provedor. O id do vizinho dá 404 antes de qualquer validação do corpo.
    chave: 'salesPlan',
    label: 'PUT /api/whatsapp/sales-plans/:id',
    method: 'PUT',
    path: (id) => `/api/whatsapp/sales-plans/${id}`,
    body: { priceCents: 9990 },
    tabela: 'wa_sales_plans'
  },
  {
    chave: 'salesPlan',
    label: 'DELETE /api/whatsapp/sales-plans/:id',
    method: 'DELETE',
    path: (id) => `/api/whatsapp/sales-plans/${id}`,
    tabela: 'wa_sales_plans'
  },
  {
    // A edição de uma campanha de aviso. O id do vizinho tem que dar 404 antes
    // de qualquer validação do corpo. No controle, o id do próprio beta dá 409
    // (a campanha semeada é de cobrança, e só a de aviso se edita): o 409 só
    // se chega DEPOIS de a campanha ter sido encontrada.
    chave: 'broadcast',
    label: 'PUT /api/whatsapp/broadcasts/:id',
    method: 'PUT',
    path: (id) => `/api/whatsapp/broadcasts/${id}`,
    body: { title: 'Aviso', filters: { contracts: ['1'] }, body: 'Oi' },
    tabela: 'wa_broadcasts'
  },
  {
    chave: 'template',
    label: 'DELETE /api/whatsapp/templates/:id',
    method: 'DELETE',
    path: (id) => `/api/whatsapp/templates/${id}`,
    tabela: 'wa_templates'
  },
  {
    // Antes do DELETE: o controle revoga a linha semeada, e uma linha
    // revogada responde 404 também ao dono.
    chave: 'optOut',
    label: 'PATCH /api/whatsapp/opt-outs/:id',
    method: 'PATCH',
    path: (id) => `/api/whatsapp/opt-outs/${id}`,
    body: { categories: ['marketing'] },
    tabela: 'wa_opt_outs'
  },
  {
    chave: 'optOut',
    label: 'DELETE /api/whatsapp/opt-outs/:id',
    method: 'DELETE',
    path: (id) => `/api/whatsapp/opt-outs/${id}`,
    tabela: 'wa_opt_outs'
  },
  {
    // Os incidentes de queda: a lista dos clientes atingidos de um provedor, e
    // o botão que manda WhatsApp para eles. O `resolve` vem por último porque
    // o controle fecha o incidente semeado.
    chave: 'outage',
    label: 'GET /api/whatsapp/outages/:id',
    method: 'GET',
    path: (id) => `/api/whatsapp/outages/${id}`,
    tabela: 'outage_incidents'
  },
  {
    chave: 'outage',
    label: 'PATCH /api/whatsapp/outages/:id',
    method: 'PATCH',
    path: (id) => `/api/whatsapp/outages/${id}`,
    body: { eta: 'amanhã' },
    tabela: 'outage_incidents'
  },
  {
    chave: 'outage',
    label: 'POST /api/whatsapp/outages/:id/notify',
    method: 'POST',
    path: (id) => `/api/whatsapp/outages/${id}/notify`,
    body: {},
    tabela: 'outage_incidents'
  },
  {
    chave: 'outage',
    label: 'POST /api/whatsapp/outages/:id/resolve',
    method: 'POST',
    path: (id) => `/api/whatsapp/outages/${id}/resolve`,
    tabela: 'outage_incidents'
  },
  {
    // Os chamados que o assinante abriu no portal: resolver avisa o cliente por
    // WhatsApp e grava a trilha, então o id do vizinho tem que dar 404.
    chave: 'portalTicket',
    label: 'POST /api/whatsapp/portal-tickets/:id/resolve',
    method: 'POST',
    path: (id) => `/api/whatsapp/portal-tickets/${id}/resolve`,
    tabela: 'portal_tickets'
  },
  {
    chave: 'router',
    label: 'GET /api/routers/:id',
    method: 'GET',
    path: (id) => `/api/routers/${id}`,
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'PUT /api/routers/:id',
    method: 'PUT',
    path: (id) => `/api/routers/${id}`,
    body: { name: 'RB Comum', host: '127.0.0.1', port: 1, useTls: false, username: 'painel', password: 'y' },
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'POST /api/routers/:id/test',
    method: 'POST',
    path: (id) => `/api/routers/${id}/test`,
    body: {},
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'GET /api/routers/:id/clients',
    method: 'GET',
    path: (id) => `/api/routers/${id}/clients`,
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'POST /api/routers/:id/clients',
    method: 'POST',
    path: (id) => `/api/routers/${id}/clients`,
    body: { name: 'm100.900', password: 'abc123' },
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'POST /api/routers/:id/clients/bulk',
    method: 'POST',
    path: (id) => `/api/routers/${id}/clients/bulk`,
    body: { action: 'disable', ids: ['*1'] },
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'POST /api/routers/:id/clients/:secretId/disabled',
    method: 'POST',
    path: (id) => `/api/routers/${id}/clients/*1/disabled`,
    body: { disabled: true },
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'POST /api/routers/:id/clients/:secretId/kick',
    method: 'POST',
    path: (id) => `/api/routers/${id}/clients/*1/kick`,
    body: {},
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'PUT /api/routers/:id/clients/:secretId/profile',
    method: 'PUT',
    path: (id) => `/api/routers/${id}/clients/*1/profile`,
    body: { profile: 'profile1' },
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'PUT /api/routers/:id/clients/:secretId/comment',
    method: 'PUT',
    path: (id) => `/api/routers/${id}/clients/*1/comment`,
    body: { comment: 'cliente' },
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'DELETE /api/routers/:id/clients/:secretId',
    method: 'DELETE',
    path: (id) => `/api/routers/${id}/clients/*1`,
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'POST /api/routers/:id/tunnel/rekey',
    method: 'POST',
    path: (id) => `/api/routers/${id}/tunnel/rekey`,
    body: {},
    tabela: 'routers'
  },
  {
    chave: 'router',
    label: 'DELETE /api/routers/:id',
    method: 'DELETE',
    path: (id) => `/api/routers/${id}`,
    tabela: 'routers'
  },
  {
    chave: 'maintenance',
    label: 'GET /api/whatsapp/maintenances/:id',
    method: 'GET',
    path: (id) => `/api/whatsapp/maintenances/${id}`,
    tabela: 'maintenance_windows'
  },
  {
    chave: 'maintenance',
    label: 'PATCH /api/whatsapp/maintenances/:id',
    method: 'PATCH',
    path: (id) => `/api/whatsapp/maintenances/${id}`,
    body: { message: 'outro texto' },
    tabela: 'maintenance_windows'
  },
  {
    chave: 'maintenance',
    label: 'POST /api/whatsapp/maintenances/:id/notify',
    method: 'POST',
    path: (id) => `/api/whatsapp/maintenances/${id}/notify`,
    body: {},
    tabela: 'maintenance_windows'
  },
  {
    chave: 'maintenance',
    label: 'POST /api/whatsapp/maintenances/:id/cancel',
    method: 'POST',
    path: (id) => `/api/whatsapp/maintenances/${id}/cancel`,
    body: {},
    tabela: 'maintenance_windows'
  },
  {
    chave: 'maintenance',
    label: 'POST /api/whatsapp/maintenances/:id/conclude',
    method: 'POST',
    path: (id) => `/api/whatsapp/maintenances/${id}/conclude`,
    body: {},
    tabela: 'maintenance_windows'
  },
  {
    chave: 'broadcast',
    label: 'POST /api/whatsapp/broadcasts/:id/status',
    method: 'POST',
    path: (id) => `/api/whatsapp/broadcasts/${id}/status`,
    body: { status: 'canceled' },
    tabela: 'wa_broadcasts'
  },
  {
    chave: 'broadcast',
    label: 'GET /api/whatsapp/broadcasts/:id/recipients',
    method: 'GET',
    path: (id) => `/api/whatsapp/broadcasts/${id}/recipients`,
    tabela: 'wa_broadcasts'
  },
  {
    chave: 'account',
    label: 'GET /api/whatsapp/accounts/:id/qr',
    method: 'GET',
    path: (id) => `/api/whatsapp/accounts/${id}/qr`,
    tabela: 'whatsapp_accounts',
    // O beta chegaria à rede se o id resolvesse, e a porta 9 está fechada: o
    // controle abaixo aceita o erro de transporte, e o que ele exige é que a
    // resposta não seja `account_not_found`.
    controleSoNaoAchou: true
  },
  {
    chave: 'account',
    label: 'GET /api/whatsapp/accounts/:id/status',
    method: 'GET',
    path: (id) => `/api/whatsapp/accounts/${id}/status`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    chave: 'account',
    label: 'POST /api/whatsapp/accounts/:id/restart',
    method: 'POST',
    path: (id) => `/api/whatsapp/accounts/${id}/restart`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    chave: 'account',
    label: 'POST /api/whatsapp/accounts/:id/disconnect',
    method: 'POST',
    path: (id) => `/api/whatsapp/accounts/${id}/disconnect`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    chave: 'account',
    label: 'GET /api/whatsapp/accounts/:id/webhook',
    method: 'GET',
    path: (id) => `/api/whatsapp/accounts/${id}/webhook`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    chave: 'account',
    label: 'POST /api/whatsapp/accounts/:id/webhook',
    method: 'POST',
    path: (id) => `/api/whatsapp/accounts/${id}/webhook`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    chave: 'account',
    label: 'POST /api/whatsapp/accounts/:id/templates/sync',
    method: 'POST',
    path: (id) => `/api/whatsapp/accounts/${id}/templates/sync`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    // Ligar/desligar a ponte de eventos da Meta. A conta é carregada antes de
    // qualquer chamada à Meta, então o id do vizinho dá 404; no controle, o número
    // semeado (por QR) dá 409 `not_cloud` — achado, recusado, sem falar com a Meta.
    chave: 'account',
    label: 'POST /api/whatsapp/accounts/:id/meta-bridge',
    method: 'POST',
    path: (id) => `/api/whatsapp/accounts/${id}/meta-bridge`,
    body: { enabled: false },
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    // "Tentar de novo" da sincronização da coexistência. A conta é carregada
    // antes de qualquer chamada à Meta, então o id do vizinho dá 404; no
    // controle, o número semeado (por QR) dá 409 `not_coexistence` — achado,
    // recusado, sem falar com a Meta.
    chave: 'account',
    label: 'POST /api/whatsapp/accounts/:id/coexistence-sync',
    method: 'POST',
    path: (id) => `/api/whatsapp/accounts/${id}/coexistence-sync`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    // Criar modelo na Meta. A conta é carregada antes de validar o corpo, então
    // o id do vizinho dá 404 mesmo com corpo válido; no controle, o número
    // semeado (por QR) dá 409 `meta_templates_cloud_only` — achado, recusado.
    chave: 'account',
    label: 'POST /api/whatsapp/accounts/:id/templates',
    method: 'POST',
    path: (id) => `/api/whatsapp/accounts/${id}/templates`,
    body: { name: 'aviso_vizinho', category: 'UTILITY', language: 'pt_BR', bodyText: 'Olá' },
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    // Editar e apagar modelo na Meta. A conta vem antes do modelo e do corpo:
    // o id do vizinho dá 404 com qualquer `templateId`; no controle, o número
    // semeado (por QR) dá 409 `meta_templates_cloud_only` — achado, recusado.
    chave: 'account',
    label: 'PUT /api/whatsapp/accounts/:id/templates/:templateId',
    method: 'PUT',
    path: (id) => `/api/whatsapp/accounts/${id}/templates/1`,
    body: { category: 'UTILITY', bodyText: 'Olá' },
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    chave: 'account',
    label: 'DELETE /api/whatsapp/accounts/:id/templates/:templateId',
    method: 'DELETE',
    path: (id) => `/api/whatsapp/accounts/${id}/templates/1?unlink=1`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    chave: 'account',
    label: 'POST /api/whatsapp/accounts/:id/meta-token',
    method: 'POST',
    path: (id) => `/api/whatsapp/accounts/${id}/meta-token`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    // Registrar o webhook da Meta. No controle, o número semeado (por QR) dá
    // 409 `not_cloud` — achado, recusado; nenhuma chamada sai para a Meta.
    chave: 'account',
    label: 'POST /api/whatsapp/accounts/:id/meta-webhook',
    method: 'POST',
    path: (id) => `/api/whatsapp/accounts/${id}/meta-webhook`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    // Consultar a saúde do número na Meta. No controle, o número semeado (por
    // QR) dá 409 `not_cloud` — achado, recusado; nenhuma chamada sai para a Meta.
    chave: 'account',
    label: 'POST /api/whatsapp/accounts/:id/meta-health',
    method: 'POST',
    path: (id) => `/api/whatsapp/accounts/${id}/meta-health`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    chave: 'account',
    label: 'POST /api/whatsapp/accounts/:id/webhook/probe',
    method: 'POST',
    path: (id) => `/api/whatsapp/accounts/${id}/webhook/probe`,
    tabela: 'whatsapp_accounts',
    controleSoNaoAchou: true
  },
  {
    chave: 'account',
    label: 'PATCH /api/whatsapp/accounts/:id',
    method: 'PATCH',
    path: (id) => `/api/whatsapp/accounts/${id}`,
    body: { label: 'Renomeado pelo vizinho' },
    tabela: 'whatsapp_accounts'
  },
  {
    chave: 'event',
    label: 'GET /api/sgp/events/:id',
    method: 'GET',
    path: (id) => `/api/sgp/events/${id}`,
    tabela: 'sgp_events'
  },
  {
    chave: 'event',
    label: 'POST /api/sgp/events/:id/retry',
    method: 'POST',
    path: (id) => `/api/sgp/events/${id}/retry`,
    tabela: 'sgp_events'
  },
  {
    chave: 'profile',
    label: 'PUT /api/provisioning/profiles/:id',
    method: 'PUT',
    path: (id) => `/api/provisioning/profiles/${id}`,
    body: { name: 'perfil-padrao', priority: 20, enabled: true },
    tabela: 'provisioning_profiles'
  },
  {
    chave: 'profile',
    label: 'DELETE /api/provisioning/profiles/:id',
    method: 'DELETE',
    path: (id) => `/api/provisioning/profiles/${id}`,
    tabela: 'provisioning_profiles'
  },
  {
    chave: 'swap',
    label: 'POST /api/devices/swaps/:id/acknowledge',
    method: 'POST',
    path: (id) => `/api/devices/swaps/${id}/acknowledge`,
    tabela: 'device_swaps'
  },
  {
    chave: 'vendor',
    label: 'GET /api/vendor-management/:id',
    method: 'GET',
    path: (id) => `/api/vendor-management/${id}`,
    tabela: 'vendors'
  },
  {
    chave: 'vendor',
    label: 'PUT /api/vendor-management/:id',
    method: 'PUT',
    path: (id) => `/api/vendor-management/${id}`,
    body: {
      name: 'Fabricante Comum',
      manufacturer_patterns: ['ACME'],
      product_patterns: ['AC-1000'],
      parameter_prefix: 'InternetGatewayDevice'
    },
    tabela: 'vendors'
  },
  {
    chave: 'wifiConfig',
    label: 'GET /api/vendor-management/wifi-security-configs/:id',
    method: 'GET',
    path: (id) => `/api/vendor-management/wifi-security-configs/${id}`,
    tabela: 'wifi_security_config'
  },
  {
    chave: 'wifiConfig',
    label: 'PUT /api/vendor-management/wifi-security-configs/:id',
    method: 'PUT',
    path: (id) => `/api/vendor-management/wifi-security-configs/${id}`,
    body: {
      product_class: 'AC-1000',
      security_types: ['WPA2'],
      password_param_path: 'WLANConfiguration.1.KeyPassphrase'
    },
    tabela: 'wifi_security_config'
  },
  {
    // Restaurar o padrão escreve na linha — com o id do vizinho seria
    // sobrescrever o perfil de outro ISP. No controle, sem caixa de plataforma,
    // a linha é achada e a resposta é "não há padrão" (`no_default`), que é o
    // que prova que o 404 do vizinho veio de não achar a linha.
    chave: 'vendor',
    label: 'POST /api/vendor-management/:id/reset',
    method: 'POST',
    path: (id) => `/api/vendor-management/${id}/reset`,
    tabela: 'vendors',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'not_found'
  },
  {
    chave: 'wifiConfig',
    label: 'POST /api/vendor-management/wifi-security-configs/:id/reset',
    method: 'POST',
    path: (id) => `/api/vendor-management/wifi-security-configs/${id}/reset`,
    tabela: 'wifi_security_config',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'not_found'
  },
  {
    chave: 'wifiConfig',
    label: 'DELETE /api/vendor-management/wifi-security-configs/:id',
    method: 'DELETE',
    path: (id) => `/api/vendor-management/wifi-security-configs/${id}`,
    tabela: 'wifi_security_config'
  },
  {
    chave: 'vendor',
    label: 'DELETE /api/vendor-management/:id',
    method: 'DELETE',
    path: (id) => `/api/vendor-management/${id}`,
    tabela: 'vendors'
  },

  // --- O mapa da planta. A URL leva a chave natural (`node_id`, `edge_id`) e
  // não o id da linha, e é justamente por isso que os dois provedores podem
  // nomear o mesmo poste: a unique é composta desde a onda que escopou a
  // tabela. O cabo vem antes do poste porque apagar o poste leva o cabo junto,
  // pela estrangeira composta com ON DELETE CASCADE.
  {
    chave: 'edge',
    label: 'GET /api/mapping-data/edges/:edgeId',
    method: 'GET',
    path: (id) => `/api/mapping-data/edges/${id}`,
    tabela: 'mapping_edges',
    coluna: 'edge_id'
  },
  {
    chave: 'edge',
    label: 'PUT /api/mapping-data/edges/:edgeId',
    method: 'PUT',
    path: (id) => `/api/mapping-data/edges/${id}`,
    body: (ids) => ({
      source: ids.nodeA, target: ids.nodeB, fiber_type: 'drop', distance: 42, notes: 'trocado pelo vizinho'
    }),
    tabela: 'mapping_edges',
    coluna: 'edge_id'
  },
  {
    chave: 'edge',
    label: 'DELETE /api/mapping-data/edges/:edgeId',
    method: 'DELETE',
    path: (id) => `/api/mapping-data/edges/${id}`,
    tabela: 'mapping_edges',
    coluna: 'edge_id'
  },
  {
    chave: 'nodeA',
    label: 'GET /api/mapping-data/nodes/:nodeId',
    method: 'GET',
    path: (id) => `/api/mapping-data/nodes/${id}`,
    tabela: 'mapping_nodes',
    coluna: 'node_id'
  },
  {
    chave: 'nodeA',
    label: 'PUT /api/mapping-data/nodes/:nodeId',
    method: 'PUT',
    path: (id) => `/api/mapping-data/nodes/${id}`,
    body: { type: 'odp', name: 'Renomeado pelo vizinho', latitude: -15.79, longitude: -47.88 },
    tabela: 'mapping_nodes',
    coluna: 'node_id'
  },
  {
    chave: 'nodeA',
    label: 'DELETE /api/mapping-data/nodes/:nodeId',
    method: 'DELETE',
    path: (id) => `/api/mapping-data/nodes/${id}`,
    tabela: 'mapping_nodes',
    coluna: 'node_id'
  },
  // --- O convite. Revogar o do vizinho seria fechar a porta de entrada da
  // equipe dele; o link continua valendo até o dono revogar.
  {
    chave: 'invite',
    label: 'DELETE /api/invites/:id',
    method: 'DELETE',
    path: (id) => `/api/invites/${id}`,
    tabela: 'tenant_invites'
  },
  // --- A caixa de entrada. A conversa carrega contrato e device id do
  // assinante, então lê-la de fora é ler o cadastro do vizinho.
  {
    chave: 'conversation',
    label: 'GET /api/whatsapp/conversations/:id/messages',
    method: 'GET',
    path: (id) => `/api/whatsapp/conversations/${id}/messages`,
    tabela: 'wa_conversations'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/assign',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/assign`,
    body: { userId: null },
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/status',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/status`,
    body: { status: 'closed', reason: 'Motivo de teste do encerramento' },
    tabela: 'wa_conversations'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/allow-contact',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/allow-contact`,
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  // A prévia do convite Indique e Ganhe: lê a conversa escopada antes de qualquer outra coisa.
  {
    chave: 'conversation',
    label: 'GET /api/whatsapp/conversations/:id/referral-invite',
    method: 'GET',
    path: (id) => `/api/whatsapp/conversations/${id}/referral-invite`,
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  // O módulo SGP ao lado da conversa. A conversa é lida escopada ANTES de
  // qualquer consulta ao ERP, então o id do vizinho é 404 e o ERP nem é
  // chamado. Com o id próprio a resposta depende do SGP estar configurado aqui
  // (não está), e o controle só exige que a conversa tenha sido achada.
  {
    chave: 'conversation',
    label: 'GET /api/whatsapp/conversations/:id/subscriber',
    method: 'GET',
    path: (id) => `/api/whatsapp/conversations/${id}/subscriber`,
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/suggest-reply',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/suggest-reply`,
    body: {},
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/ai-summary',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/ai-summary`,
    body: {},
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/ai-rewrite',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/ai-rewrite`,
    body: { text: 'oi', mode: 'curto' },
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/subscriber/unbind',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/subscriber/unbind`,
    body: {},
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/subscriber/bind',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/subscriber/bind`,
    body: { contract: '1001' },
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/subscriber/unlock',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/subscriber/unlock`,
    body: { contract: '1001' },
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/subscriber/dunning-resume',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/subscriber/dunning-resume`,
    body: { contract: '1001' },
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/subscriber/second-copy',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/subscriber/second-copy`,
    body: { contract: '1', template: 'Olá {{nome}}' },
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/subscriber/invoice',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/subscriber/invoice`,
    body: { contract: '1', invoiceId: '1' },
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/subscriber/phone',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/subscriber/phone`,
    body: { contract: '1001' },
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/subscriber/ticket',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/subscriber/ticket`,
    body: { contract: '1', content: 'Escrito no contrato do vizinho' },
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  // Endereçada pelo contrato do SGP, não por id daqui. Com o do vizinho não há
  // assinante (404 `subscriber_not_found`) e nenhuma conversa pode nascer; com
  // o próprio, a conversa abre.
  {
    chave: 'sgpContract',
    label: 'POST /api/whatsapp/contacts/:contract/conversation',
    method: 'POST',
    path: (contract) => `/api/whatsapp/contacts/${encodeURIComponent(contract)}/conversation`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // A ficha completa do cliente, pela mesma chave da lista de contatos. O
  // contrato do vizinho não acha linha (404 `not_found`); o próprio abre a
  // ficha a partir do `sgp_links`, mesmo sem sincronização de contatos.
  {
    chave: 'sgpContract',
    label: 'GET /api/contacts/:key',
    method: 'GET',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // Os títulos pedem ao SGP, que aqui não está configurado: no controle a rota
  // passa da busca da ficha e para no SGP, que é o que separa as duas.
  {
    chave: 'sgpContract',
    label: 'GET /api/contacts/:key/invoices',
    method: 'GET',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/invoices`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // As faturas do Asaas leem o banco (a última importação), sem ir a lugar
  // nenhum: com o contrato do vizinho a ficha não existe (404 `not_found`); com
  // o próprio a rota responde.
  {
    chave: 'sgpContract',
    label: 'GET /api/contacts/:key/asaas-invoices',
    method: 'GET',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/asaas-invoices`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // O boleto pelo WhatsApp pede os títulos ao SGP, como a rota acima: no
  // controle passa da busca da ficha e para no SGP.
  {
    chave: 'sgpContract',
    label: 'GET /api/contacts/:key/invoices/:invoiceId/whatsapp',
    method: 'GET',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/invoices/T-1/whatsapp`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/invoices/:invoiceId/whatsapp',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/invoices/T-1/whatsapp`,
    body: { text: 'boleto da varredura' },
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // Criar o cliente no Asaas: o contato é procurado antes de olhar a integração,
  // então a chave do vizinho dá 404; no controle a rota passa da ficha e para
  // na integração que não está ligada (409).
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/asaas',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/asaas`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // Os botões do Asaas na ficha: o contato é procurado ANTES de olhar a
  // integração, então a chave do vizinho dá 404; no controle a rota passa da
  // ficha e para na integração que não está ligada (409).
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/asaas/refresh',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/asaas/refresh`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'GET /api/contacts/:key/asaas/charges/:chargeId/codes',
    method: 'GET',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/asaas/charges/pay_varredura/codes`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/asaas/charges',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/asaas/charges`,
    body: { value: 10, dueDate: '2099-01-01', billingType: 'BOLETO' },
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/asaas/charges/:chargeId/settle',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/asaas/charges/pay_varredura/settle`,
    body: {},
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // "Receber": a ficha é procurada antes de tudo, então a chave do vizinho dá
  // 404; no controle a rota passa da ficha e para na baixa não configurada.
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/invoices/:invoiceId/settle',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/invoices/T-1/settle`,
    body: { amount: 10, method: 'PIX' },
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'GET /api/contacts/:key/service-status',
    method: 'GET',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/service-status`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // A TeiaH da ficha: a chave do vizinho não acha ficha (404), então nada é
  // consultado nem aplicado.
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/teiah',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/teiah`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    // O relatório (PDF) da TeiaH: a chave do vizinho não acha ficha, então
    // nenhum documento vai ao histórico da TeiaH.
    chave: 'sgpContract',
    label: 'GET /api/contacts/:key/teiah/report',
    method: 'GET',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/teiah/report`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    // A consulta guardada, de qualquer idade: a chave do vizinho não acha ficha
    // (404), então nenhuma consulta de outro provedor é lida nem gravada.
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/teiah/stored',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/teiah/stored`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/teiah/apply',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/teiah/apply`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'PATCH /api/contacts/:key',
    method: 'PATCH',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}`,
    body: { notes: 'anotação da varredura' },
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // O aviso fixo do cliente, pela mesma chave da ficha: o contrato do vizinho
  // não acha linha (404 `not_found`) e nada é gravado; o próprio grava, lê,
  // marca como lido e apaga — nesta ordem, que é a da varredura.
  {
    chave: 'sgpContract',
    label: 'GET /api/contacts/:key/notice',
    method: 'GET',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/notice`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'PUT /api/contacts/:key/notice',
    method: 'PUT',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/notice`,
    body: { message: 'Aviso da varredura' },
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/notice/read',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/notice/read`,
    body: {},
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'DELETE /api/contacts/:key/notice',
    method: 'DELETE',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/notice`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // O comprovante de pagamento do cliente: o contrato do vizinho não acha linha
  // (404 `not_found`); o próprio lista e anexa. O download e a exclusão levam um
  // id que não é de ninguém, e respondem 404 do mesmo jeito.
  {
    chave: 'sgpContract',
    label: 'GET /api/contacts/:key/payment-proofs',
    method: 'GET',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/payment-proofs`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // O anexo: a varredura manda JSON, que o parser cru lê como bytes — e o
  // arquivo não é imagem nem PDF. A chave do cliente é resolvida ANTES do tipo,
  // então o vizinho dá 404 `not_found` e o próprio dá 415 `unsupported_type`
  // (achou o cliente, e nada é gravado). O envio de verdade é provado em payment-proofs.test.js.
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/payment-proofs',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/payment-proofs`,
    body: { arquivo: 'nao e imagem' },
    tabela: 'sgp_links',
    coluna: 'contract',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'not_found'
  },
  {
    chave: 'sgpContract',
    label: 'GET /api/contacts/:key/payment-proofs/:id/file',
    method: 'GET',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/payment-proofs/999999/file`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'DELETE /api/contacts/:key/payment-proofs/:id',
    method: 'DELETE',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/payment-proofs/999999`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/sync',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/sync`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // Cadastrar no SGP: a ficha é procurada antes de qualquer chamada ao SGP, então
  // o contrato do vizinho dá 404; no controle a ficha é achada e recusada
  // (409 `not_panel_client`: não é um cliente criado só no painel).
  {
    chave: 'sgpContract',
    label: 'POST /api/contacts/:key/sgp',
    method: 'POST',
    path: (contract) => `/api/contacts/${encodeURIComponent(contract)}/sgp`,
    tabela: 'sgp_links',
    coluna: 'contract'
  },
  // O contrato do corpo não existe em nenhum dos dois, de propósito: com o id do
  // vizinho a conversa não pode ser achada (404 `conversation_not_found`), e
  // com o próprio a rota passa dela e recusa o contrato — o controle exige só
  // que a CONVERSA tenha sido encontrada.
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/subscriber',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/subscriber`,
    body: { contract: 'CONTRATO-QUE-NAO-EXISTE' },
    tabela: 'wa_conversations',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  // 409 e não 404, e está certo: a rota não distingue "não existe" de "não dá
  // para reenfileirar", e a leitura por baixo é escopada — o vizinho recebe a
  // mesma recusa que receberia para uma mensagem já entregue. O que se exige
  // aqui é o de sempre: a linha do outro provedor não pode ter sido tocada.
  {
    chave: 'conversation',
    label: 'POST /api/whatsapp/conversations/:id/messages',
    method: 'POST',
    path: (id) => `/api/whatsapp/conversations/${id}/messages`,
    body: { body: 'Escrito na conversa do vizinho' },
    tabela: 'wa_conversations',
    // Com o id próprio a rota vai à Evolution, que aqui é uma porta fechada:
    // o controle exige que a CONVERSA tenha sido encontrada, não que o envio
    // tenha dado certo.
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'conversation_not_found'
  },
  // Reagir e apagar: a mensagem do vizinho não pode ser achada (404), e a
  // leitura por baixo é escopada. Com o id do próprio beta a rota passa dela:
  // a reação chega ao cliente Evolution e a política recusa o servidor sem
  // https (400, sem rede), e a exclusão marca só a linha do beta.
  {
    chave: 'failedMessage',
    label: 'POST /api/whatsapp/messages/:id/reaction',
    method: 'POST',
    path: (id) => `/api/whatsapp/messages/${id}/reaction`,
    // Vazio (tirar a reação): sem emoji no corpo, que o auxiliar de chamada
    // mede em caracteres e não em bytes.
    body: { emoji: '' },
    tabela: 'wa_messages'
  },
  {
    chave: 'failedMessage',
    label: 'POST /api/whatsapp/messages/:id/delete',
    method: 'POST',
    path: (id) => `/api/whatsapp/messages/${id}/delete`,
    tabela: 'wa_messages'
  },
  // Linha própria: o caso de cima apaga a `failedMessage` do beta, e a apagada não é
  // reenviável (409) — o controle deixaria de distinguir "achou" de "não achou".
  {
    chave: 'requeueMessage',
    label: 'POST /api/whatsapp/messages/:id/requeue',
    method: 'POST',
    path: (id) => `/api/whatsapp/messages/${id}/requeue`,
    tabela: 'wa_messages',
    esperado: 409
  },
  // As faturas do provedor: o recibo da cobrança paga e a segunda via da em
  // aberto. O id do vizinho é 404 nas duas; no controle, o recibo sai (200)
  // e a segunda via recusa a cobrança paga com 409 — sem falar com gateway.
  {
    chave: 'paidCharge',
    label: 'GET /api/tenant/charges/:id/receipt',
    method: 'GET',
    path: (id) => `/api/tenant/charges/${id}/receipt`,
    tabela: 'billing_charges'
  },
  {
    chave: 'paidCharge',
    label: 'GET /api/tenant/charges/:id/payment-info',
    method: 'GET',
    path: (id) => `/api/tenant/charges/${id}/payment-info`,
    tabela: 'billing_charges'
  },
  // "Encerrar" uma sessão da lista (0129). O id é uma família de
  // `refresh_tokens` — da PESSOA, não de provedor —, e a família do alfa é de
  // alguém do alfa: o operador do beta recebe o mesmo 404 de uma que não
  // existe, e a linha fica intacta. No controle, a família é do próprio
  // operador do beta (semeada no `before`), e encerrá-la dá 200. Com o
  // `X-Requested-With` que a tela manda: sem ele a guarda de CSRF responderia
  // 403 antes de olhar o id.
  {
    chave: 'session',
    label: 'POST /api/auth/sessions/:id/revoke',
    method: 'POST',
    path: (id) => `/api/auth/sessions/${id}/revoke`,
    headers: { 'X-Requested-With': 'skygenpanel' },
    tabela: 'refresh_tokens',
    coluna: 'family_id'
  },
  // Os relatórios agendados por e-mail (0170): o id é de `report_schedules`,
  // escopada. Os dois provedores têm a mesma combinação relatório + frequência
  // + destinatário; o do vizinho responde 404 e a linha dele fica intacta.
  {
    chave: 'reportSchedule',
    label: 'PATCH /api/reports/schedules/:id',
    method: 'PATCH',
    path: (id) => `/api/reports/schedules/${id}`,
    body: { enabled: false },
    tabela: 'report_schedules'
  },
  {
    chave: 'reportSchedule',
    label: 'POST /api/reports/schedules/:id/send',
    method: 'POST',
    path: (id) => `/api/reports/schedules/${id}/send`,
    tabela: 'report_schedules'
  },
  {
    chave: 'reportSchedule',
    label: 'DELETE /api/reports/schedules/:id',
    method: 'DELETE',
    path: (id) => `/api/reports/schedules/${id}`,
    tabela: 'report_schedules'
  },
  // Contas a pagar: a exclusão por último, que o controle dela apaga a linha.
  {
    chave: 'financePayable',
    label: 'PATCH /api/finance/payables/:id',
    method: 'PATCH',
    path: (id) => `/api/finance/payables/${id}`,
    body: { description: 'Outra' },
    tabela: 'finance_payables'
  },
  {
    chave: 'financePayable',
    label: 'POST /api/finance/payables/:id/pay',
    method: 'POST',
    path: (id) => `/api/finance/payables/${id}/pay`,
    body: {},
    tabela: 'finance_payables'
  },
  {
    chave: 'financePayable',
    label: 'POST /api/finance/payables/:id/unpay',
    method: 'POST',
    path: (id) => `/api/finance/payables/${id}/unpay`,
    body: {},
    tabela: 'finance_payables'
  },
  // O anexo da conta: a linha semeada não tem arquivo, então o próprio provedor
  // chega a 404 `noAttachment` (GET e DELETE) ou a 415 (o JSON da varredura não
  // é PDF nem imagem) — só depois de achar a conta, que no vizinho é `notFound`.
  {
    chave: 'financePayable',
    label: 'GET /api/finance/payables/:id/attachment',
    method: 'GET',
    path: (id) => `/api/finance/payables/${id}/attachment`,
    tabela: 'finance_payables',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'notFound'
  },
  {
    chave: 'financePayable',
    label: 'POST /api/finance/payables/:id/attachment',
    method: 'POST',
    path: (id) => `/api/finance/payables/${id}/attachment`,
    body: { arquivo: 'nao e imagem' },
    tabela: 'finance_payables',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'notFound'
  },
  {
    chave: 'financePayable',
    label: 'DELETE /api/finance/payables/:id/attachment',
    method: 'DELETE',
    path: (id) => `/api/finance/payables/${id}/attachment`,
    tabela: 'finance_payables',
    controleSoNaoAchou: true,
    codigoDeNaoAchou: 'notFound'
  },
  {
    chave: 'financePayable',
    label: 'DELETE /api/finance/payables/:id',
    method: 'DELETE',
    path: (id) => `/api/finance/payables/${id}`,
    tabela: 'finance_payables'
  },
  // Contas a receber: o lançamento manual (a exclusão por último) e a cobrança
  // do Asaas, endereçada pelo id do gateway. A do próprio provedor não tem
  // contato com o documento, e o controle chega a 409 — só depois de achá-la.
  {
    chave: 'financeReceivable',
    label: 'PATCH /api/finance/receivables/:id',
    method: 'PATCH',
    path: (id) => `/api/finance/receivables/${id}`,
    body: { description: 'Outra' },
    tabela: 'finance_receivables'
  },
  {
    chave: 'financeReceivable',
    label: 'POST /api/finance/receivables/:id/receive',
    method: 'POST',
    path: (id) => `/api/finance/receivables/${id}/receive`,
    body: {},
    tabela: 'finance_receivables'
  },
  {
    chave: 'financeReceivable',
    label: 'POST /api/finance/receivables/:id/unreceive',
    method: 'POST',
    path: (id) => `/api/finance/receivables/${id}/unreceive`,
    body: {},
    tabela: 'finance_receivables'
  },
  {
    chave: 'financeReceivable',
    label: 'DELETE /api/finance/receivables/:id',
    method: 'DELETE',
    path: (id) => `/api/finance/receivables/${id}`,
    tabela: 'finance_receivables'
  },
  {
    chave: 'financeAsaasCharge',
    label: 'POST /api/finance/receivables/asaas/:chargeId/receive',
    method: 'POST',
    path: (id) => `/api/finance/receivables/asaas/${id}/receive`,
    body: {},
    tabela: 'asaas_charges',
    coluna: 'asaas_id'
  },
  // A conta do WhatsApp por último: apagá-la leva as conversas junto, e os
  // casos acima precisam delas de pé.
  {
    chave: 'account',
    label: 'DELETE /api/whatsapp/accounts/:id',
    method: 'DELETE',
    path: (id) => `/api/whatsapp/accounts/${id}`,
    tabela: 'whatsapp_accounts'
  }
];
