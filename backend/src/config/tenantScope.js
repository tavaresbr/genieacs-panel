import { SCHEMA_TABLES } from './migrations.js';

/**
 * The tables whose rows belong to one provider and are filtered by it.
 *
 * This list is the migration's progress, not a description of the goal. A table
 * enters it only once three things are true: it has a `tenant_id` column, every
 * model method that touches it goes through `tdb`/`tinsert`, and a leak test
 * covers it. Until then the table is read unfiltered, exactly as before — which
 * is correct while there is one provider, and is why the conversion can be done
 * a few tables at a time instead of in one unreviewable change.
 *
 * Everything not listed here is either still pending or genuinely shared. The
 * difference matters, so the shared ones are named rather than left implicit.
 */
export const SCOPED_TABLES = new Set([
  // The three whose models delete or update without a where clause. Scoped
  // first because a half-converted destructive write does not leak data, it
  // destroys someone else's.
  'mapping_nodes',
  'mapping_edges',
  'whatsapp_accounts',
  // The identity table. `identity_hash` is sha256(softwareId, pppoe_username):
  // within one provider, matching on it is how an ONT swap keeps the
  // subscriber's portal login. Across two it is account takeover, because the
  // same firmware and a same-named subscriber produce the same hash.
  'customer_accounts',
  // The subscriber's SSID and their AES-GCM-encrypted WiFi password. No
  // provider could read another's before this: every method filters on
  // `account_id`, and `customer_accounts` has been scoped since 0010, so the
  // parent already refused to hand one provider another's account. What the
  // column buys is a filter of its own rather than one inherited through a
  // join, which is what a stored secret should rest on.
  'customer_wifi_credentials',
  // The installation dates. Read across providers, the date one ISP recorded
  // for a device id becomes the suffix of another ISP's Customer ID — and since
  // the same read is what decides insert-vs-update, the second provider never
  // got a row at all: it overwrote the first's, so correcting a date at one ISP
  // silently changed a subscriber's at the other.
  'device_profiles',
  // The contract cadastre. It is what turns a device id into a subscriber, so
  // it is also the table the WhatsApp side resolves an inbound phone number
  // against: unfiltered, one provider's operator could type a number and be
  // handed another provider's contract, name and document.
  'sgp_links',
  // O mesmo cadastro para quem não tem ONT no painel: nome, documento e
  // telefone de um assinante, achados por uma busca no SGP. Pelo mesmo motivo
  // de `sgp_links`, é contra ela que um número de WhatsApp é resolvido.
  'sgp_contacts',
  'outage_incidents',
  'outage_incident_devices',
  'maintenance_windows',
  'maintenance_window_devices',
  'wa_bot_events',
  // A nota e o comentário que o assinante deu ao atendimento.
  'wa_satisfaction',
  // Quem está disponível para atender o WhatsApp, por provedor.
  'wa_agents',
  // As etiquetas das conversas, e quem tem qual.
  'wa_tags',
  'wa_conversation_tags',
  // A ficha completa de cada cliente do SGP: endereço, nascimento, todos os
  // telefones e e-mails. O dado mais pessoal do painel inteiro.
  'sgp_clients',
  // O que foi enviado à TeiaH Valid: contrato e valor em aberto de quem
  // cancelou devendo. Dado de assinante, e de um provedor só.
  'teiah_exports',
  // O que a TeiaH respondeu sobre um documento, guardado para não consultar de
  // novo. Dado de titular, e de um provedor só.
  'teiah_consultations',
  // Os clientes e as cobranças da conta Asaas do provedor, importados: nome,
  // CPF/CNPJ, telefone, e-mail, endereço e o que cada um deve. Dado de
  // assinante, de um provedor só.
  'asaas_customers',
  'asaas_charges',
  // A régua de cobrança automática: contrato, telefone e valor devido de cada
  // assinante cobrado, e quando pagou. Dado de assinante, de um provedor só.
  'wa_dunning_sends',
  'wa_dunning_pauses',
  // Os relatórios agendados por e-mail: qual relatório vai para qual e-mail da equipe. De um provedor só.
  'report_schedules',
  // As indicações dos clientes: nome e telefone de quem foi indicado, e o
  // contrato de quem indicou. Dado de pessoa, de um provedor só.
  'customer_referrals',
  // As revendas: o contrato revendedor, quem ele trouxe e o livro do que ganhou.
  'reseller_accounts',
  'reseller_links',
  'reseller_ledger',
  'reseller_reminders',
  'reseller_notices',
  // O aviso fixo de cada cliente (recado do operador) e quem já o leu. De um provedor só.
  'contact_notices',
  'contact_notice_reads',
  // O comprovante de pagamento anexado ao recebimento (metadados; os bytes ficam em disco por provedor). De um provedor só.
  'payment_proofs',
  // O financeiro do provedor: o que ele paga a fornecedores e o que lançou à mão para receber. De um provedor só.
  'finance_payables',
  'finance_receivables',
  // Os anexos (documento e comprovante de endereço) do cadastro completo de um indicado: metadados; os bytes, cifrados, ficam em disco por provedor. De um provedor só.
  'referral_attachments',
  // Os chamados que o assinante abre no portal: contrato, telefone de retorno e texto livre. De um provedor só.
  'portal_tickets',
  // Os roteadores MikroTik do provedor: endereço da API e a conta do painel na RB (senha cifrada). De um provedor só.
  'routers',
  'sgp_billing_status',
  // The ERP event log, and the heaviest concentration of personal data here:
  // contract, document, PPPoE login, device id and a redacted payload, per
  // event. Deployment-wide it also had a second failure that read as no
  // failure at all — `dedupe_key` was unique across every provider while it is
  // built from SGP's per-ERP sequential event id, so one ISP's event #12345
  // was filed as a redelivery of another ISP's and silently discarded.
  'sgp_events',
  // The WhatsApp inbox and its send queue. Scoping these is what lets the
  // outbox worker drain one provider at a time instead of the deployment.
  'wa_conversations',
  'wa_messages',
  'wa_opt_outs',
  // Quem pediu para não receber promoção (o "parar" ou o botão da Meta).
  // Telefone de assinante, e o pedido foi feito a UM provedor.
  'wa_marketing_opt_outs',
  // Campaigns and the alert cooldown. Scoping these lets the campaign flush
  // run per provider, and stops one provider's ONT outage from suppressing
  // another provider's alert for the same rule.
  'wa_templates',
  // Os planos que a IA de vendas oferece: preço e perfil são de cada provedor.
  'wa_sales_plans',
  // O que a IA de vendas sabe da empresa: vantagens, objeções e perguntas frequentes.
  'wa_ai_knowledge',
  // O consumo da IA do WhatsApp por dia e tarefa (só contadores, nenhum texto).
  'wa_ai_usage',
  // O Messenger: a Página conectada (com o token cifrado) e as conversas e
  // mensagens por PSID. Dado de assinante, e de um provedor só.
  'messenger_pages',
  'messenger_conversations',
  'messenger_messages',
  // Os links de vínculo (`?ref=`): só o hash do token, e a quem vincula.
  'messenger_link_tokens',
  // O Telegram dos clientes: o bot (token cifrado), as conversas por chat, as
  // mensagens e os links de vínculo (`?start=`, só o hash). Dado de assinante.
  'telegram_customer_bots',
  'telegram_conversations',
  'telegram_messages',
  'telegram_link_tokens',
  // O que já foi avisado a cada conversa (para não repetir o aviso).
  'telegram_notices',
  // A ponte de eventos da Meta: uma linha por entrega encaminhada ao Evolution,
  // só metadados (nenhum texto de mensagem nem telefone).
  'wa_meta_events',
  // A agenda do app do WhatsApp Business: nome e telefone dos contatos do provedor.
  'wa_meta_contacts',
  // Os modelos aprovados na conta da Meta de cada número oficial.
  'wa_meta_templates',
  'wa_broadcasts',
  'wa_broadcast_recipients',
  'wa_alert_state',
  // The provisioning rulebook and its history. A profile is one ISP's decision
  // about its own plans, secrets included; a run names a device id and a
  // contract, neither of which is unique outside the provider that issued it.
  // Scoping the pair together is what lets the reaper and the retention prune
  // — whose WHERE is only a status and a cutoff — stop being deployment-wide.
  'provisioning_profiles',
  'provisioning_runs',
  // The configuration pair. `settings` is what an operator sets on screen;
  // `app_state` holds the integration blobs — and `dashboard_snapshot`, which
  // is not configuration at all but a provider's own device and fault counts.
  'settings',
  'app_state',
  // Telemetry. A sample is a reading from one provider's subscriber's
  // equipment, and the device id it is keyed on is only unique inside that
  // provider's GenieACS — two providers can hand the same id to two ONTs.
  'device_samples',
  'device_sample_hours',
  // Which ONT replaced which, for one provider's subscriber.
  'device_swaps',
  // Rompimentos por caixa do mapa: a caixa é de um provedor, e o node_id só
  // é único dentro dele.
  'outage_events',
  // Where the operator's own plant is centred. A singleton keyed `id: 1`, so
  // its WHERE never was an identity filter — it meant "the only row", and the
  // second provider to save a map centre wrote over the first's.
  'map_settings',
  'tenant_genieacs_connections',
  // The equipment catalogue. Its content really is the same fact about firmware
  // for every ISP, but the rows are edited on screen, so shared they made one
  // operator's corrected detection pattern or parameter path silently change
  // another's WiFi writes. (Eram três: `wifi_security_mappings` andava junto
  // porque apontava para `vendors` com ON DELETE CASCADE, e escopar só o pai
  // deixaria uma escrita destrutiva alcançando outro provedor. A 0052 derrubou
  // aquela tabela, que nunca teve leitor.)
  'vendors',
  'wifi_security_config',
  // A trilha das ações sensíveis. Escopada pelo motivo óbvio e por mais um: a
  // trilha de um ISP diz quem são seus operadores, quantos assinantes ele tem e
  // quando alguém revelou a senha de um deles.
  'audit_log',
  // Os convites em aberto de um provedor. Escopada e não compartilhada, ao
  // contrário de `tenant_users`: um convite pertence a UM provedor — é o
  // vínculo que ele oferece — e listá-los sem filtro entregaria a um provedor
  // quem o vizinho está tentando contratar. A busca pelo token é a exceção
  // declarada, e está em `TenantInvite.findByToken`, com o motivo escrito lá.
  'tenant_invites',
  // A assinatura e o extrato de um provedor. Escopadas como o resto: a tela de
  // plano e uso é do próprio provedor, e o extrato é dado financeiro dele — sai
  // no export e some na exclusão, como tudo que é dele.
  'subscriptions',
  'billing_events',
  // A cobrança que o painel emitiu para este provedor. Escopada pelo mesmo
  // motivo das duas acima, e com uma consequência a mais: ela carrega o link de
  // pagamento, que é endereço para o dinheiro de UM provedor. Uma listagem sem
  // filtro entregaria a um ISP o boleto do vizinho.
  'billing_charges',
  // A nota fiscal de cada cobrança paga: o número e o PDF de um provedor só.
  'billing_invoices',
  // Os lembretes de cobrança mandados ao provedor (0092). Do provedor, como a
  // cobrança de que falam.
  'subscription_reminder_sends',
  // Os cupons que ESTE provedor já resgatou (0093) — a memória que impede o
  // mesmo cupom de valer duas vezes para ele. O cupom é do catálogo (`coupons`,
  // compartilhada); o resgate é do provedor, e some junto com ele.
  'coupon_redemptions',
  // O pico de uso de cada período (0105), que a cobrança por excedente lê:
  // contagens do provedor, sem assinante nenhum.
  'usage_peaks',
  // O saldo de créditos do provedor (0106) e o que dele foi para cada uma das
  // suas cobranças. Dinheiro de UM provedor: o crédito de um nunca abate a
  // fatura do outro.
  'tenant_credits',
  'credit_allocations',
  // Os pedidos de cancelamento do provedor (0107): o motivo que ele deu e o
  // que aceitou. Do provedor, como a assinatura de que falam.
  'cancellation_requests',
  // A pesquisa de satisfação do provedor (0123): a nota que ELE nos deu. Do
  // provedor, como o pedido de cancelamento — o console a lê de cima,
  // declarado, e o link público acha a linha pelo hash do token.
  'platform_nps',
  // Os add-ons que o provedor contratou (0127): o que ele paga além do plano.
  // Do provedor, como a assinatura — sai no export dele e some com ele.
  'tenant_addons',
  // Os aparelhos da equipe inscritos no push e o que cada pessoa quer
  // receber (0130). O endpoint é a credencial do aparelho, e o aviso de um
  // provedor não pode chegar ao celular de quem só trabalha no outro.
  'push_subscriptions',
  'push_preferences',
  // O cadastro da equipe (0134): CPF, endereço, telefone e dados de trabalho
  // que ESTE provedor tem de cada pessoa. A pessoa (`users`) é compartilhada;
  // o que um provedor sabe dela não é do outro.
  'operator_profiles'
]);

/** Tables that belong to the deployment rather than to any one provider. */
export const SHARED_TABLES = new Set([
  // The provider registry itself.
  'tenants',
  // A row in `users` is a PERSON, not one provider's data. A consultant or a
  // reseller serving several ISPs with one login is the common arrangement in
  // this market, and a `tenant_id` here would foreclose it — while the three
  // foreign keys that point at `users.id` (who sent the message, who revoked
  // the opt-out, who created the campaign) would still name only the id, so
  // nothing in the schema would stop one provider's operator being recorded as
  // the sender of another's message.
  'users',
  // The bridge that says which providers a person works for, and with what
  // role at each. Shared for the same reason `tenants` is: it is asked BEFORE
  // a scope exists, at login, to decide which scope to open — reading it
  // through the scope would be circular. `TenantUser` carries the rule that
  // every query against it must name a person or a provider.
  'tenant_users',
  // Os códigos de recuperação do login em duas etapas. Da PESSOA, como a linha
  // de `users` a que pertencem: o segundo fator vale em todo provedor em que
  // ela trabalha, e é lido no login, antes de existir escopo.
  'user_recovery_codes',
  // A contagem de tentativas de senha e de código por conta. Da PESSOA, como
  // `users`: o login é um só em todos os provedores dela, e a trava tem que
  // valer em todos — contada por provedor, cada subdomínio seria dez palpites
  // novos. E é lida no login, antes de existir escopo.
  'account_lockouts',
  // A trilha do plano de controle: o que quem opera o SaaS fez COM um
  // provedor. Compartilhada porque é ACIMA dos provedores e porque a linha que
  // registra a exclusão de um tem que sobreviver a ele — escopada, ela seria
  // apagada exatamente junto com o que existe para registrar.
  'platform_audit',
  // The control plane's roster. Above providers rather than inside one: a
  // provider's own administrator must not be able to mint providers or reach
  // into another's, so this cannot be a per-provider table by construction.
  'platform_admins',
  // O bilhete de uso único que leva uma sessão de personificação do console ao
  // host do provedor. Compartilhada porque é cunhada pelo plano de controle,
  // ACIMA dos provedores, antes de qualquer escopo existir — e porque quem a
  // resgata ainda não sabe de qual provedor ela é; descobrir isso é o que a
  // leitura faz.
  'impersonation_tickets',
  // O bilhete que vai por e-mail: redefinição de senha e prova de endereço.
  // Compartilhada porque quem a resgata não tem sessão nem provedor em escopo —
  // apresentou um token, e é o token que diz de quem e de qual host ele é;
  // filtrar por provedor aqui seria já saber a resposta. Cada leitura confere o
  // provedor DEPOIS, contra o host da requisição, que é o que impede um link
  // cunhado num painel de ser gasto noutro.
  'auth_tickets',
  // A tabela de preços. É uma só para o deploy inteiro, e um provedor não
  // edita o próprio plano — ele o lê, por `subscriptions.plan_id`.
  'plans',
  // Os pedidos de demonstração da página pública. Da plataforma: quem pede
  // ainda não é provedor, e só o console os lê.
  'leads',
  // Os cupons de desconto. Do catálogo comercial, como `plans`: o provedor
  // resgata um cupom da plataforma, e só o console escreve nesta tabela.
  'coupons',
  // As indicações (0106): cada linha fala de DOIS provedores — quem indicou e
  // quem foi indicado —, e cada lado a lê pelo próprio id, sempre nomeado
  // (`ReferralReward`). O crédito que ela gera mora em `tenant_credits`, essa
  // sim escopada.
  'referral_rewards',
  // Os alertas para quem opera a plataforma (0112): a fila do que o console
  // avisa por WhatsApp e e-mail. Acima dos provedores — fala de vários, e o
  // envio é um passo só do agendador, fora do laço por provedor.
  'platform_alerts',
  // O reajuste de preço agendado (0122): do catálogo, como `plans`. E a
  // memória do que ele já fez com cada provedor (o aviso, a reemissão), lida
  // pelo agendador da plataforma fora do laço por provedor, como
  // `platform_alerts`; cada provedor só é tocado dentro do próprio escopo.
  'plan_price_changes',
  'plan_price_change_marks',
  // A página de status (0128): as verificações, a soma do dia, os incidentes
  // e o que já foi avisado a cada provedor. Do serviço, acima dos provedores —
  // a página pública as lê sem escopo nenhum, e o aviso é um passo só do
  // agendador, fora do laço por provedor, como `plan_price_change_marks`.
  'status_checks',
  'status_daily',
  'status_incidents',
  'status_incident_updates',
  'status_notification_marks',
  // O programa de afiliados (0126): o afiliado está acima dos provedores, o
  // lote é dele, e a comissão fala de um afiliado e de um provedor ao mesmo
  // tempo — cada lado a lê pelo próprio id, sempre nomeado.
  'affiliates',
  'affiliate_payouts',
  'affiliate_commissions',
  // O catálogo de add-ons (0127): da plataforma, como `plans` e `coupons`.
  'addons',
  // Os módulos que cada plano inclui (0157): da plataforma, como `plans`.
  'plan_modules',
  // As sessões por aparelho (0129): da PESSOA, como `users` e
  // `account_lockouts`. O refresh chega sem sessão em escopo — o cookie é a
  // credencial, e é a linha que diz de quem e de qual provedor ela é; a
  // sessão do console nem tem provedor. Toda leitura nomeia o hash ou a pessoa.
  'refresh_tokens'
]);

/** Tables still to be converted. Shrinks to empty as the phase progresses. */
export function pendingTables() {
  return SCHEMA_TABLES.filter(
    (table) => !SCOPED_TABLES.has(table) && !SHARED_TABLES.has(table)
  );
}

export function isScoped(table) {
  return SCOPED_TABLES.has(table);
}

/**
 * Guards the list against drifting from the schema. Called by the tests rather
 * than at import time, so a typo is a named failure instead of a boot crash.
 */
export function unknownScopedTables() {
  const known = new Set(SCHEMA_TABLES);
  return [...SCOPED_TABLES, ...SHARED_TABLES].filter((table) => !known.has(table));
}
