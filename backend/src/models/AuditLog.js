import { tdb, tinsert } from '../config/database.js';

/**
 * A trilha das ações sensíveis.
 *
 * Três regras, e as três existem porque a alternativa é pior de um jeito que só
 * aparece meses depois:
 *
 * 1. **Gravar nunca derruba a ação.** Se a trilha falhar, a revelação de senha
 *    que ela ia registrar já aconteceu — devolver 500 ali faria o operador
 *    tentar de novo e produzir duas revelações e zero registros. O erro vai
 *    para o log do processo e a resposta segue.
 * 2. **Nada de segredo em `detail`.** A trilha registra que a senha foi
 *    revelada, não qual era. A primeira coisa é o que permite auditar; a
 *    segunda faria da auditoria o maior repositório de segredos em claro do
 *    produto — e um que ninguém pensa em proteger, porque "é só log".
 * 3. **Só leitura depois.** Não existe update nem delete linha a linha aqui, de
 *    propósito. O que existe é a poda por idade, que apaga em bloco pelo tempo
 *    e não escolhe o quê — uma trilha em que se apaga uma linha específica não
 *    serve para nada.
 */
class AuditLog {
  /** As ações que o painel registra. Nome estável: a tela filtra por ele. */
  static ACTIONS = Object.freeze({
    PORTAL_PASSWORD_REVEALED: 'portal_password.revealed',
    PORTAL_PASSWORD_RESET: 'portal_password.reset',
    // O ASSINANTE, pelo portal dele (autor `system`, com o ID do cliente em `actor_username`): travou por
    // tentativas erradas, trocou o Wi-Fi ou revelou a senha salva da rede. O
    // `detail` guarda o índice da rede e se a senha mudou, nunca senha nem SSID.
    PORTAL_CUSTOMER_LOCKED: 'portal_customer.account_locked',
    PORTAL_CUSTOMER_WIFI_UPDATED: 'portal_customer.wifi_updated',
    PORTAL_CUSTOMER_WIFI_REVEALED: 'portal_customer.wifi_revealed',
    PORTAL_CUSTOMER_PASSWORD_CHANGED: 'portal_customer.password_changed',
    PORTAL_RESELLER_CREDENTIAL_CHANGED: 'portal_reseller.credential_changed',
    PORTAL_CUSTOMER_INITIAL_LOGIN: 'portal_customer.initial_login',
    // O 2FA por WhatsApp do portal: o código saiu, foi errado ou foi dispensado
    // (sem número, sem WhatsApp, em silêncio ou recusado). Nunca o código.
    PORTAL_CUSTOMER_2FA_SENT: 'portal_customer.twofactor_sent',
    PORTAL_CUSTOMER_2FA_FAILED: 'portal_customer.twofactor_failed',
    PORTAL_CUSTOMER_2FA_SKIPPED: 'portal_customer.twofactor_skipped',
    PORTAL_CUSTOMER_TRUST_UNLOCK: 'portal_customer.trust_unlock',
    GENIEACS_URL_CHANGED: 'genieacs.url_changed',
    GENIEACS_AUTH_CHANGED: 'genieacs.auth_changed',
    GENIEACS_CONNECTION_CHANGED: 'genieacs.connection_changed',
    ROUTER_ADDED: 'router.added',
    ROUTER_UPDATED: 'router.updated',
    ROUTER_REMOVED: 'router.removed',
    ROUTER_AGENT_TOKEN_GENERATED: 'router.agent_token_generated',
    ROUTER_CLIENT_ENABLED: 'router.client_enabled',
    ROUTER_CLIENT_DISABLED: 'router.client_disabled',
    ROUTER_CLIENT_KICKED: 'router.client_kicked',
    ROUTER_CLIENT_PROFILE_CHANGED: 'router.client_profile_changed',
    ROUTER_CLIENT_COMMENT_CHANGED: 'router.client_comment_changed',
    ROUTER_CLIENT_CREATED: 'router.client_created',
    ROUTER_CLIENT_REMOVED: 'router.client_removed',
    // Suspensão automática por inadimplência: a config (operador) e o que o robô faz (autor `system`).
    ROUTER_AUTOSUSPEND_CHANGED: 'router.autosuspend_changed',
    ROUTER_AUTO_SUSPENDED: 'router.auto_suspended',
    ROUTER_AUTO_REACTIVATED: 'router.auto_reactivated',
    ROUTER_AUTO_RELEASED: 'router.auto_released',
    GENIEACS_AGENT_TOKEN_GENERATED: 'genieacs.agent_token_generated',
    GENIEACS_OWNERSHIP_CHANGED: 'genieacs.ownership_changed',
    OPERATOR_ROLE_CHANGED: 'operator.role_changed',
    OPERATOR_REMOVED: 'operator.removed',
    OPERATOR_CREATED: 'operator.created',
    INVITE_CREATED: 'invite.created',
    INVITE_ACCEPTED: 'invite.accepted',
    INVITE_REVOKED: 'invite.revoked',
    TENANT_STATUS_CHANGED: 'tenant.status_changed',
    // O operador rodou o diagnóstico da integração de WhatsApp. Fica na trilha
    // porque ele faz o painel emitir requisições de saída para endereços que
    // quem administra escolheu — inclusive contra a própria URL pública —, e é
    // a única ação dessa família alcançável com zero números conectados, isto é,
    // a mais fácil de disparar. O `detail` guarda o veredito de cada passo e o
    // endereço do webhook já redigido; nunca a chave admin nem token nenhum.
    WHATSAPP_CONFIG_TESTED: 'whatsapp.config_tested',
    // A integração do Focus Chat foi salva. O `detail` diz se ficou ativa e se
    // o token mudou, nunca o token.
    FOCUSCHAT_CONFIG_UPDATED: 'focuschat.config_updated',
    // O bot ou o grupo do Telegram dos alertas mudou. `{ tokenChanged, chatId }`
    // — o grupo não é segredo e é o que se procura; o token nunca vem aqui.
    ALERTS_TELEGRAM_CHANGED: 'alerts.telegram_changed',
    // O bot de comandos: ligado/desligado, e um Telegram vinculado ou desvinculado de um operador.
    TELEGRAM_BOT_CHANGED: 'telegram_bot.changed',
    TELEGRAM_LINKED: 'telegram_bot.linked',
    TELEGRAM_UNLINKED: 'telegram_bot.unlinked',
    // O bot do Telegram dos CLIENTES: token trocado, ligado, desligado ou removido.
    TELEGRAM_CHAT_BOT_CHANGED: 'telegram_chat_bot.changed',
    // Quais avisos (fatura, queda, manutenção, campanha) saem também pelo Telegram dos clientes.
    TELEGRAM_NOTICES_CHANGED: 'telegram_chat_notices.changed',
    // A régua de cobrança automática foi ligada, desligada ou teve as etapas
    // trocadas. Ligar é o ato que faz o painel mandar mensagem sozinho para
    // centenas de assinantes, e a pergunta "quem ligou isso?" tem que ter
    // resposta. O `detail` guarda as etapas e os limites, nunca um telefone.
    WHATSAPP_DUNNING_ENABLED: 'whatsapp.dunning_enabled',
    WHATSAPP_DUNNING_DISABLED: 'whatsapp.dunning_disabled',
    WHATSAPP_DUNNING_SAVED: 'whatsapp.dunning_saved',
    // Uma campanha de aviso foi criada (rascunho ou agendada). O `detail`
    // guarda os filtros e quantos vão receber, nunca um telefone.
    WHATSAPP_CAMPAIGN_CREATED: 'whatsapp.campaign_created',
    WHATSAPP_CAMPAIGN_UPDATED: 'whatsapp.campaign_updated',
    WHATSAPP_REFERRAL_UPDATED: 'whatsapp.referral_updated',
    WHATSAPP_REFERRAL_CONFIRMED: 'whatsapp.referral_confirmed',
    WHATSAPP_REFERRAL_GRANTED: 'whatsapp.referral_granted',
    WHATSAPP_REFERRAL_MANUAL: 'whatsapp.referral_manual',
    WHATSAPP_REFERRAL_DOCUMENT_VIEWED: 'whatsapp.referral_document_viewed',
    WHATSAPP_REFERRAL_ATTACHMENT_VIEWED: 'whatsapp.referral_attachment_viewed',
    WHATSAPP_REFERRAL_LINK_CONFIG: 'whatsapp.referral_link_config',
    WHATSAPP_REFERRAL_PLAN_CATALOG_UPDATED: 'whatsapp.referral_plan_catalog_updated',
    PORTAL_BRAND_UPDATED: 'portal_brand.updated',
    // Revendas: tornar revenda, ajustar, padrões, acerto, encerramento e senha do portal; `detail` nunca guarda telefone.
    WHATSAPP_RESELLER_CREATED: 'whatsapp.reseller_created',
    WHATSAPP_RESELLER_UPDATED: 'whatsapp.reseller_updated',
    WHATSAPP_RESELLER_ENDED: 'whatsapp.reseller_ended',
    WHATSAPP_RESELLER_CREDENTIAL_RESET: 'whatsapp.reseller_password_reset',
    WHATSAPP_RESELLER_PAID: 'whatsapp.reseller_paid',
    WHATSAPP_RESELLER_PREVIEWED: 'whatsapp.reseller_previewed',
    WHATSAPP_RESELLER_DEFAULTS_SAVED: 'whatsapp.reseller_defaults_saved',
    // A equipe pôs um número no "não perturbe" ou mudou os tipos de comunicação
    // que ele bloqueia. O `detail` guarda os tipos, nunca o telefone.
    WHATSAPP_OPT_OUT_CHANGED: 'whatsapp.opt_out_changed',
    // A equipe marcou ou desmarcou "não quer promoções" numa conversa. O
    // `detail` diz para que lado e se mudou algo, nunca o telefone.
    WHATSAPP_MARKETING_OPT_OUT_CHANGED: 'whatsapp.marketing_opt_out_changed',
    WHATSAPP_TEMPLATE_AI_DRAFT: 'whatsapp.template_ai_draft',
    // A conta de portal do assinante ANTERIOR de uma ONT foi encerrada, porque
    // o aparelho passou a reportar outro login PPPoE. É destrutivo — o Customer
    // ID muda, a senha do portal é recunhada e o vínculo com o ERP é apagado —
    // e por muito tempo produziu só um `console.warn`, que é log de processo e
    // some. O ISP que perguntasse "por que meu assinante perdeu o acesso" não
    // tinha onde olhar.
    SUBSCRIBER_ACCOUNT_RETIRED: 'subscriber_account.retired',
    WHATSAPP_BOT_TRUST_UNLOCK: 'whatsapp.bot_trust_unlock',
    // Uma fatura do SGP foi mandada ao cliente pelo painel da conversa.
    WHATSAPP_INVOICE_SENT: 'whatsapp.invoice_sent',
    // Uma mensagem foi apagada (do painel, ou para todos no WhatsApp) ou recebeu reação.
    // Uma conversa foi desvinculada do contrato ou do cadastro do SGP.
    WHATSAPP_SUBSCRIBER_UNLINKED: 'whatsapp.subscriber_unlinked',
    // Ações do operador no WhatsApp que mexem com o que o cliente recebe ou com a
    // conta: quem fez, o quê e em qual objeto. Nunca o texto da mensagem, o
    // telefone, o token nem a chave (ver cada controlador).
    WHATSAPP_SUBSCRIBER_BOUND: 'whatsapp.subscriber_bound',
    WHATSAPP_OPERATOR_UNLOCK: 'whatsapp.operator_unlock',
    WHATSAPP_TICKET_OPENED: 'whatsapp.ticket_opened',
    WHATSAPP_CONTRACT_PHONE_SAVED: 'whatsapp.contract_phone_saved',
    WHATSAPP_DUNNING_RESUMED: 'whatsapp.dunning_resumed',
    WHATSAPP_DUNNING_RUN: 'whatsapp.dunning_run',
    WHATSAPP_BROADCAST_STATUS: 'whatsapp.broadcast_status',
    WHATSAPP_TEMPLATE_CHANGED: 'whatsapp.template_changed',
    WHATSAPP_SALES_PLAN_CHANGED: 'whatsapp.sales_plan_changed',
    WHATSAPP_AI_KNOWLEDGE_CHANGED: 'whatsapp.ai_knowledge_changed',
    WHATSAPP_LEAD_OUTCOME: 'whatsapp.lead_outcome',
    WHATSAPP_MESSAGES_REQUEUED: 'whatsapp.messages_requeued',
    WHATSAPP_CONVERSATION_NO_CONTACT: 'whatsapp.conversation_no_contact',
    WHATSAPP_CONVERSATION_REFERRAL_INVITE: 'whatsapp.conversation_referral_invite',
    WHATSAPP_CONVERSATION_ALLOW_CONTACT: 'whatsapp.conversation_allow_contact',
    // Quem assumiu, transferiu, soltou, encerrou ou reabriu uma conversa. O
    // `detail` de assumir/transferir/soltar guarda `{ from, to }` (ids de usuário).
    WHATSAPP_CONVERSATION_CLAIMED: 'whatsapp.conversation_claimed',
    WHATSAPP_CONVERSATION_TRANSFERRED: 'whatsapp.conversation_transferred',
    WHATSAPP_CONVERSATION_RELEASED: 'whatsapp.conversation_released',
    WHATSAPP_CONVERSATION_CLOSED: 'whatsapp.conversation_closed',
    WHATSAPP_CONVERSATION_REOPENED: 'whatsapp.conversation_reopened',
    WHATSAPP_META_SETTINGS_SAVED: 'whatsapp.meta_settings_saved',
    WHATSAPP_CONFIG_SAVED: 'whatsapp.config_saved',
    // O provedor ligou ou desligou um módulo (Configurações > Módulos). O `detail` guarda o código e os dependentes que pararam.
    MODULE_ENABLED: 'module.enabled',
    MODULE_DISABLED: 'module.disabled',
    // O administrador mudou quem pode usar um módulo (perfis e pessoas). O `detail` guarda a regra de antes e de depois.
    MODULE_ACCESS_CHANGED: 'module.access_changed',
    WHATSAPP_ACCOUNT_CHANGED: 'whatsapp.account_changed',
    WHATSAPP_MESSAGE_DELETED: 'whatsapp.message_deleted',
    WHATSAPP_MESSAGE_REACTED: 'whatsapp.message_reacted',
    // A Meta decidiu sobre um modelo (aprovou, recusou, pausou, desativou) e a
    // sincronização — a do botão ou a do vigia — trouxe a mudança. O `detail`
    // guarda nome, idioma, de/para e o motivo da recusa; nada de assinante.
    WHATSAPP_META_TEMPLATE_STATUS: 'whatsapp.meta_template_status',
    // Os clientes de uma queda em massa foram avisados por WhatsApp.
    ALERTS_RECIPIENTS_CHANGED: 'alerts.recipients_changed',
    OUTAGE_NOTIFIED: 'outage.notified',
    OUTAGE_RESOLVED: 'outage.resolved',
    // Um chamado do portal foi marcado como resolvido. O `detail` leva só id e protocolo.
    WHATSAPP_PORTAL_TICKET_RESOLVED: 'whatsapp.portal_ticket_resolved',
    // Manutenção programada: agendar, avisar os clientes e cancelar mexem com
    // o que o assinante recebe no WhatsApp.
    MAINTENANCE_SCHEDULED: 'maintenance.scheduled',
    MAINTENANCE_NOTIFIED: 'maintenance.notified',
    MAINTENANCE_CANCELLED: 'maintenance.cancelled',
    TENANT_EXPORTED: 'tenant.exported',
    // O cadastro fiscal do provedor mudou — razão social, CNPJ, endereço,
    // contato de cobrança. Registra QUAIS campos, nunca os valores: a trilha
    // responde "quem mexeu no meu cadastro", e para isso o nome do campo basta.
    // Guardar os valores faria dela uma segunda cópia do cadastro, com
    // retenção maior que a do original.
    TENANT_BILLING_CHANGED: 'tenant.billing_changed',
    // O dossiê de UM assinante saiu daqui. Ação própria e não `tenant.exported`
    // porque a frase que o ISP lê na trilha dele tem que descrever o que
    // aconteceu, e "provedor exportado" não descreve os dados de uma pessoa.
    // O `detail` guarda contagens, nunca conteúdo: a trilha está DENTRO do
    // export do provedor e é podada por idade, então um detalhe com dado
    // pessoal seria uma segunda cópia do dossiê, com retenção própria.
    CUSTOMER_DATA_EXPORTED: 'customer_data.exported',
    // E o dossiê de UM assinante deixou de existir. Duas ações e não uma com
    // um campo `scope`, pelo mesmo motivo que `password_reset.requested` e
    // `.completed` são duas: a tela filtra pelo nome da ação, e "quem apagou um
    // assinante este mês" é a pergunta que alguém vai fazer sozinha.
    //
    // Esta é a única linha da trilha que sobrevive ao seu próprio assunto: a
    // exclusão esvazia a conta e não toca em `audit_log`, então o `subject_id`
    // daqui passa a apontar para uma linha onde não há mais ninguém. É o estado
    // certo — continua dizendo que a conta 412 foi apagada, no dia tal, por
    // fulano, e já não há como saber quem era 412.
    CUSTOMER_DATA_ERASED: 'customer_data.erased',
    // O cadastro de um cliente foi corrigido no painel, ou um cliente foi
    // criado nele. O `detail` guarda QUAIS campos, nunca os valores — pelo
    // mesmo motivo de `tenant.billing_changed`.
    CONTACT_UPDATED: 'contact.updated',
    CONTACT_CREATED: 'contact.created',
    // O aviso fixo de um cliente. O `detail` guarda só contagens e ids, nunca o texto do recado.
    CONTACT_NOTICE_SAVED: 'contact_notice.saved',
    CONTACT_NOTICE_RESOLVED: 'contact_notice.resolved',
    CONTACT_NOTICE_DELETED: 'contact_notice.deleted',
    CONTACT_PROOF_ATTACHED: 'contact_proof.attached',
    CONTACT_PROOF_DELETED: 'contact_proof.deleted',
    CONTACT_SGP_CREATED: 'contact.sgp_created',
    // O CPF/CNPJ de quem ia ser cadastrado foi consultado na TeiaH Valid — um
    // birô de dados pessoais. O `detail` diz se achou, nunca o documento nem
    // o que veio.
    CONTACT_TEIAH_LOOKUP: 'contact.teiah_lookup',
    CONTACT_TEIAH_APPLIED: 'contact.teiah_applied',
    CONTACT_TEIAH_REPORT: 'contact.teiah_report',
    CONTACT_TEIAH_ADDRESS: 'contact.teiah_address',
    // A faixa de risco de um cliente subiu numa nova consulta (BAIXO → ALTO).
    // Gravada pelo sistema; o `detail` traz o nome, as faixas e o score.
    CONTACT_TEIAH_RISK_UP: 'contact.teiah_risk_up',
    // Funções de administrador da TeiaH, todas confirmadas com a senha de
    // quem agiu: os limites de gasto, a reconsulta dos antigos, a planilha
    // de gastos e uma consulta paga acima do limite do mês.
    TEIAH_GUARDS_CHANGED: 'teiah.guards_changed',
    TEIAH_RECONSULT_RUN: 'teiah.reconsult_run',
    TEIAH_SPEND_EXPORTED: 'teiah.spend_exported',
    TEIAH_LIMIT_OVERRIDDEN: 'teiah.limit_overridden',
    // Um título em aberto foi mandado ao cliente pelo WhatsApp, pela ficha. O
    // `detail` diz qual título e qual conversa, nunca o texto (tem o PIX).
    CONTACT_INVOICE_SENT: 'contact.invoice_sent',
    // "Sincronizar" na ficha: o SGP consultado de novo para um cliente e as
    // ONTs dos contratos chamadas a reportar. O `detail` guarda contratos e
    // quantidades, nunca dados do cadastro.
    CONTACT_SYNCED: 'contact.synced',
    // "Receber" na ficha: um título baixado no SGP. O `detail` diz qual
    // título, o valor e a forma, e se o comprovante saiu — nunca o nome.
    CONTACT_INVOICE_SETTLED: 'contact.invoice_settled',
    // A base de contatos saiu numa planilha, ou entrou por uma. O `detail`
    // guarda quantidades e filtros, nunca uma linha da planilha.
    CONTACTS_EXPORTED: 'contacts.exported',
    CONTACTS_IMPORTED: 'contacts.imported',
    // A lista de equipamentos saiu numa planilha. Quantas linhas e o recorte
    // (estado, foco, se houve busca) — nunca o texto buscado nem uma linha.
    DEVICES_EXPORTED: 'devices.exported',
    // Um relatório saiu em planilha. Qual relatório e quantas linhas — nunca uma linha.
    REPORT_EXPORTED: 'reports.exported',
    // Um relatório com dado pessoal (nome, CPF/CNPJ, contrato) foi lido na tela, sem planilha. No máximo uma entrada por pessoa e relatório a cada 10 minutos (detail: report, count).
    REPORT_VIEWED: 'reports.viewed',
    // Um relatório agendado por e-mail foi criado, ligado/desligado, enviado agora ou apagado (detail: op, report, frequency).
    REPORT_SCHEDULE_CHANGED: 'reports.schedule_changed',
    // A assinatura mudou de plano ou de estado. Gravada NO provedor, com
    // `actorKind: 'platform'`, pelo mesmo motivo da suspensão: quem vai
    // perguntar "por que meu painel ficou só leitura" é o ISP, e a resposta
    // tem que estar onde ele olha.
    SUBSCRIPTION_CHANGED: 'subscription.changed',
    // O provedor mudou o próprio nome — o que aparece na barra lateral, na
    // tela de login e na aba do navegador.
    TENANT_RENAMED: 'tenant.renamed',
    // A lista de cidades de atuação do provedor foi salva. O `detail` guarda a quantidade.
    SERVICE_CITIES_UPDATED: 'service_cities.updated',
    // O lote que acerta a grafia das cidades dos endereços digitados pelo operador.
    SERVICE_CITIES_NORMALIZED: 'service_cities.normalized',
    // E o endereço em que o painel dele responde mudou — feito de fora, pelo
    // plano de controle, porque o slug é o subdomínio e só o console o troca.
    // Ação própria e não `TENANT_RENAMED`: a frase "provedor renomeado" não
    // descreve um endereço que mudou, e é a frase que o ISP vai ler na trilha
    // dele quando o painel parar de responder no lugar de sempre.
    TENANT_SLUG_CHANGED: 'tenant.slug_changed',
    LOGIN_EMAIL_CHANGED: 'login_email.changed',
    // O endereço de login foi PROVADO — alguém abriu o que foi mandado para
    // ele. É o que separa "esta conta tem um endereço" de "este endereço é
    // desta pessoa", e é a linha que a redefinição de senha exige antes de
    // mandar qualquer coisa.
    LOGIN_EMAIL_VERIFIED: 'login_email.verified',
    // Pediram uma senha nova para esta conta. Registrada mesmo quando ninguém
    // completa: para quem é dono da conta, "alguém pediu para redefinir minha
    // senha" é o aviso, e ele só serve se estiver escrito no momento do pedido.
    PASSWORD_RESET_REQUESTED: 'password_reset.requested',
    // E a senha de fato mudou por esse caminho. Duas linhas e não uma porque
    // respondem a perguntas diferentes, e a distância entre elas é a informação:
    // um pedido sem conclusão é ruído, um pedido concluído que ninguém fez é
    // uma invasão.
    PASSWORD_RESET_COMPLETED: 'password_reset.completed',
    // Alguém do plano de controle abriu uma sessão de leitura NESTE provedor.
    // Gravada aqui, e não só na trilha da plataforma, porque quem tem direito
    // de saber que entraram no painel dele é o dono do painel — e a trilha da
    // plataforma é a nossa, ele não a lê.
    PLATFORM_IMPERSONATED: 'platform.impersonated',
    // O que o operador fez NA ONT. Até aqui só a senha do portal deixava
    // linha; reiniciar, mudar WAN, Wi-Fi e credencial, e apagar o aparelho do
    // ACS não deixavam nada — e é a primeira pergunta de quem recebe a ligação
    // do assinante: "quem mexeu no meu roteador?". O `detail` guarda QUAIS
    // campos, nunca os valores: a senha do Wi-Fi e a credencial da ONT não
    // podem ter uma segunda cópia com a retenção da trilha. "Forçar contato"
    // fica de fora de propósito: ele só pede à ONT que se reporte, e não muda
    // nada nela.
    DEVICE_REBOOTED: 'device.rebooted',
    DEVICE_DELETED: 'device.deleted',
    DEVICE_WAN_CHANGED: 'device.wan_changed',
    DEVICE_WAN_ADDED: 'device.wan_added',
    DEVICE_WIFI_CHANGED: 'device.wifi_changed',
    DEVICE_CREDENTIALS_CHANGED: 'device.credentials_changed',
    // A ONT voltou de fábrica: sem PPPoE, sem Wi-Fi, assinante sem internet até
    // alguém reprovisionar. A linha que mais importa desta família.
    DEVICE_FACTORY_RESET: 'device.factory_reset',
    // Ping ou traceroute pedido à ONT. Não muda a configuração dela, e entra
    // mesmo assim: é tráfego saindo da rede do cliente, e o destino — que não
    // é segredo — é justamente o que quem investiga quer ler.
    DEVICE_DIAGNOSTIC_STARTED: 'device.diagnostic_started',
    // Firmware trocado: a ONT grava e reinicia. O detalhe diz o arquivo e as
    // duas versões — a de antes é a que se procura quando algo parou depois.
    DEVICE_FIRMWARE_UPGRADE: 'device.firmware_upgrade',
    // Firmware enviado ao GenieACS pelo painel, e apagado de lá. Não mexe em
    // ONT nenhuma, e entra mesmo assim: o arquivo é o que um lote manda gravar
    // em centenas delas, e "quem pôs este arquivo aqui" é a primeira pergunta
    // quando um lote dá errado. O detalhe diz o modelo, a versão e o tamanho.
    DEVICE_FIRMWARE_UPLOAD: 'device.firmware_upload',
    DEVICE_FIRMWARE_DELETE: 'device.firmware_delete',
    // Uma ação em vários aparelhos: UMA linha por lote, com a ação, as
    // contagens e o recorte da lista. Uma linha por aparelho afogaria a trilha
    // e esconderia justamente que foi um lote.
    DEVICE_BATCH_ACTION: 'device.batch_action',
    // Login em duas etapas da própria conta. Nunca o segredo nem os códigos:
    // só que foi ligado, desligado, que os códigos foram trocados — e, o que o
    // dono mais quer ver, que alguém entrou com um código de recuperação (o
    // celular sumiu).
    USER_MFA_ENABLED: 'user.mfa_enabled',
    USER_MFA_DISABLED: 'user.mfa_disabled',
    USER_MFA_RECOVERY_REGENERATED: 'user.mfa_recovery_regenerated',
    USER_MFA_RECOVERY_USED: 'user.mfa_recovery_used',
    // A conta foi travada por tentativas erradas demais — de senha ou de
    // código (`models/AccountLockout.js`). Uma linha por trava, não por
    // tentativa, gravada em cada provedor em que a pessoa trabalha: é o aviso
    // de que alguém está tentando entrar. O `detail` diz por onde (`login`,
    // `invite`, `change_password`...) e até quando; nunca o que foi digitado.
    USER_ACCOUNT_LOCKED: 'user.account_locked',
    // O dono passou a exigir (ou deixou de exigir) o 2FA da equipe, com
    // `{ from, to }`; e alguém da equipe teve o 2FA desligado por quem
    // administra — celular e códigos perdidos —, com o nome da pessoa.
    TENANT_MFA_REQUIRED_CHANGED: 'tenant.mfa_required_changed',
    OPERATOR_MFA_RESET: 'operator.mfa_reset',
    // O que o console fez numa conta da equipe: dados trocados (login, e-mail,
    // telefone, papel — o detalhe diz quais), um link de senha novo gerado, a
    // senha definida na hora e as sessões encerradas. Nunca o segredo.
    OPERATOR_UPDATED: 'operator.updated',
    // O cadastro da equipe (0134). O detalhe guarda os NOMES dos campos
    // mudados, nunca os valores — o CPF não pode ter uma segunda cópia aqui.
    OPERATOR_PROFILE_UPDATED: 'operator.profile_updated',
    OPERATOR_PASSWORD_LINK_ISSUED: 'operator.password_link_issued',
    OPERATOR_PASSWORD_SET: 'operator.password_set',
    OPERATOR_SESSIONS_REVOKED: 'operator.sessions_revoked',
    // Um refresh já trocado voltou depois da folga de duas abas (0129): alguém
    // tem uma cópia do cookie de um aparelho da equipe. A sessão daquele
    // aparelho foi encerrada inteira; o detalhe diz o começo da família e o
    // navegador de quem reapresentou, nunca o token.
    SESSION_REFRESH_REUSE: 'session.refresh_reuse',
    // O financeiro do provedor: cada escrita e cada planilha que sai.
    FINANCE_PAYABLE_CREATED: 'finance.payable_created',
    FINANCE_PAYABLE_UPDATED: 'finance.payable_updated',
    FINANCE_PAYABLE_DELETED: 'finance.payable_deleted',
    FINANCE_PAYABLE_PAID: 'finance.payable_paid',
    FINANCE_PAYABLE_UNPAID: 'finance.payable_unpaid',
    FINANCE_PAYABLE_ATTACHED: 'finance.payable_attached',
    FINANCE_PAYABLE_DETACHED: 'finance.payable_detached',
    FINANCE_RECEIVABLE_CREATED: 'finance.receivable_created',
    FINANCE_RECEIVABLE_UPDATED: 'finance.receivable_updated',
    FINANCE_RECEIVABLE_DELETED: 'finance.receivable_deleted',
    FINANCE_RECEIVABLE_RECEIVED: 'finance.receivable_received',
    FINANCE_RECEIVABLE_UNRECEIVED: 'finance.receivable_unreceived',
    FINANCE_EXPORTED: 'finance.exported',
    FINANCE_ASAAS_REFRESH: 'finance.asaas_refresh'
  });

  /**
   * A troca de banco em runtime NÃO é auditada, e vale dizer por quê antes que
   * alguém a acrescente achando que foi esquecimento.
   *
   * A linha teria que ser escrita depois da troca, e depois da troca o banco é
   * outro: o provedor em escopo veio do banco ANTIGO, e num banco novo aquele
   * id ou não existe (a FK recusa) ou pertence a outro provedor (a linha nasce
   * no lugar errado, que é pior). Escrever antes registraria uma ação que pode
   * não acontecer.
   *
   * O que torna isso aceitável é onde a rota existe: só na edição self-hosted,
   * onde há um provedor e quem opera o painel é dono da máquina — a mesma
   * pessoa que poderia trocar o arquivo do SQLite por fora. Auditar ali
   * protegeria alguém de si mesmo. Se um dia a rota existir no SaaS, isto tem
   * que ser resolvido ANTES, e não com um `record` no fim do handler.
   */

  /** Teto do `detail` serializado, em caracteres. */
  static DETAIL_MAX = 2000;

  /**
   * As ações que guardam mais que o teto: o lote lista os aparelhos (até 200
   * ids). Cortar o JSON no meio deixaria a linha sem detalhe na tela.
   */
  static DETAIL_MAX_BY_ACTION = Object.freeze({ 'device.batch_action': 16000 });

  /**
   * Escreve uma linha. Não lança: ver a regra 1.
   *
   * `detail` é serializado aqui e não pelo chamador, para que a checagem de
   * tamanho e o `JSON.stringify` aconteçam num lugar só — e para que um objeto
   * com referência circular vindo de um controlador vire uma linha sem detalhe
   * em vez de uma exceção no meio de uma resposta que já foi decidida.
   */
  static async record({
    action, actorUserId = null, actorUsername = null, actorKind = 'operator',
    subjectType = null, subjectId = null, detail = null, ip = null
  }) {
    try {
      await tinsert('audit_log', {
        actor_user_id: actorUserId,
        actor_username: actorUsername ? String(actorUsername).slice(0, 64) : null,
        actor_kind: actorKind,
        action,
        subject_type: subjectType ? String(subjectType).slice(0, 32) : null,
        subject_id: subjectId === null || subjectId === undefined
          ? null
          : String(subjectId).slice(0, 128),
        detail: AuditLog.serializeDetail(detail, action),
        ip: ip ? String(ip).slice(0, 64) : null
      });
      return true;
    } catch (error) {
      // Só a mensagem do erro: o nome da ação não entra no log de falha (varreduras
      // de segredo confundem nomes como `portal_password.*` com dado sensível).
      console.error('Audit log write failed:', error.message);
      return false;
    }
  }

  static serializeDetail(detail, action) {
    if (detail === null || detail === undefined) return null;
    try {
      const max = AuditLog.DETAIL_MAX_BY_ACTION[action] ?? AuditLog.DETAIL_MAX;
      const json = JSON.stringify(detail);
      if (json === undefined || json.length <= max) return json ?? null;
      return AuditLog.truncatedDetail(detail, max);
    } catch {
      return null;
    }
  }

  /**
   * O que se guarda de um `detail` maior que o teto. Cortar o texto daria um JSON
   * inválido, que a tela mostra como linha sem detalhe: fica a marca `truncated`
   * e os campos simples (texto, número, sim/não) que couberem.
   */
  static truncatedDetail(detail, max) {
    let kept = { truncated: true };
    if (typeof detail === 'object' && !Array.isArray(detail)) {
      for (const [key, value] of Object.entries(detail)) {
        if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) continue;
        const next = { ...kept, [key]: value, truncated: true };
        if (JSON.stringify(next).length <= max) kept = next;
      }
    }
    return JSON.stringify(kept);
  }

  /**
   * A partir de um request: preenche o ator sozinho.
   *
   * Existe para que nenhum controlador precise lembrar de copiar três campos do
   * `req.user` — e para que a próxima ação auditada não nasça com o ator vazio
   * porque quem a escreveu copiou de um exemplo que só passava `action`.
   */
  static async fromRequest(req, entrada) {
    // O try/catch se repete aqui, e não é redundância. A regra 1 tem que valer
    // para a API INTEIRA e não para um caminho dela: com o catch só em
    // `record`, qualquer coisa que estourasse antes de chegar lá — um `req`
    // com getter que lança, um `record` substituído em teste, um erro
    // acrescentado neste método um dia — propagaria para o controlador e
    // transformaria a trilha na causa de um 500 numa ação que já aconteceu.
    // Foi exatamente o que um teste pegou.
    try {
      return await AuditLog.record({
        ...entrada,
        actorUserId: req?.user?.userId ?? null,
        actorUsername: req?.user?.username ?? null,
        // `req.user` é o que a hidratação devolve, e lá não existe
        // `isPlatformAdmin` — quem tem a chave do console é lido fresco por
        // `requirePlatformAdmin`, não carregado na sessão. O default era, por
        // isso, sempre 'operator'; só não apareceu porque todo caminho do
        // console passa `actorKind` na mão. O que a sessão tem é a marca de
        // personificação, e é ela que diz que quem agiu veio do plano de
        // controle.
        actorKind: entrada.actorKind ?? (req?.user?.impersonation ? 'platform' : 'operator'),
        ip: req?.ip ?? null
      });
    } catch (error) {
      console.error('Audit log write failed:', entrada?.action, error.message);
      return false;
    }
  }

  /**
   * A trilha deste provedor, da mais recente para a mais antiga.
   *
   * Paginada por `before` (o id da última linha já vista) e não por `offset`:
   * a tabela cresce enquanto alguém a lê, e um offset entrega a mesma linha
   * duas vezes ou pula uma. O cursor é imune a isso.
   */
  static async list({ action = null, limit = 50, before = null } = {}) {
    let query = tdb('audit_log').orderBy('id', 'desc').limit(Math.min(Math.max(Number(limit) || 50, 1), 200));
    if (action) query = query.where({ action });
    if (before) query = query.where('id', '<', Number(before));
    return query;
  }

  /**
   * Apaga o que passou da janela de retenção. Devolve quantas linhas saíram.
   *
   * Em bloco e por tempo — nunca linha a linha. Ver a regra 3.
   */
  static async prune(cutoff) {
    return tdb('audit_log').where('created_at', '<', cutoff).del();
  }
}

export default AuditLog;
