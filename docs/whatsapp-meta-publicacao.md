# Publicar o app da Meta: estado, URLs e pendências

Complementa a **Fase 0** de `whatsapp-oficial-embedded-signup-plan.md`. O que está aqui vem de uma consulta
**somente leitura** às ferramentas de desenvolvedor da Meta em 29/11/2026, mais o texto das páginas públicas.
**Não é parecer jurídico**: a política e os termos descrevem o que o código faz e precisam de revisão de quem
entende de direito antes de a Meta (ou um cliente) depender deles.

## O app consultado

`2151827142378177` — "TR69 - Tavares Fibra", portfólio `141058166538315`. Há outros dois apps com o mesmo nome
(sem portfólio) e um app separado do Messenger ("Messenger TR69", `1643774636679677`).

| Item | Estado |
| --- | --- |
| Modo | **desenvolvimento** (`is_live: false`) |
| Domínio do SDK | `https://tr69.com.br/` (confere com o popup do cadastro guiado) |
| Caso de uso | WhatsApp Business Messaging configurado |
| Verificação da empresa | **aprovada** |
| Conformidade (violações, ações obrigatórias) | limpa — mas só mede violações, não "pronto para publicar" |
| App Review | **nunca submetido** (`UNSUBMITTED`, sem histórico) |
| `whatsapp_business_messaging` / `whatsapp_business_management` | só **acesso padrão** (BASIC); **sem acesso avançado** |
| Webhooks assinados no app | **nenhum** (0 assinaturas) |
| Política de privacidade / termos / exclusão de dados | **faltavam** (agora existem as páginas abaixo; falta cadastrá-las na Meta) |
| E-mail de contato | não verificado |

Passos de App Review ainda incompletos, para cada permissão do WhatsApp: descrição do caso de uso,
vídeo de demonstração (screencast), pré-teste de API (1 chamada por permissão) e Data Use Checkup;
`public_profile` também pede o Data Use Checkup. O pré-teste de `whatsapp_business_management` aparece com
**`ERROR`** e o requisito **`ACCESS_VERIFICATION`** (a verificação de acesso do Tech Provider). O campo
`can_submit` diz que há "submissão em revisão", o que contradiz o resto (`UNSUBMITTED`, histórico vazio): conferir
no painel do app.

Com **acesso padrão** o fluxo funciona para quem tem papel no app e para números do próprio portfólio — ou seja,
dá para fazer a **B0** (capturar os payloads reais da coexistência) com o número da Tavares Fibra sem App Review.
Para atender **outros provedores** é preciso acesso avançado (App Review + Tech Provider).

## O que cadastrar na Meta (Configurações do app → Básico)

Antes, confirmar que as três páginas abrem em `tr69.com.br` (são arquivos estáticos do build do frontend).

| Campo na Meta | Valor |
| --- | --- |
| URL da política de privacidade | `https://tr69.com.br/politica-de-privacidade.html` |
| URL dos termos de serviço | `https://tr69.com.br/termos-de-servico.html` |
| Instruções de exclusão de dados (URL) | `https://tr69.com.br/exclusao-de-dados.html` |
| E-mail de contato | verificar o e-mail do app |
| Ícone, descrição curta e categoria | preencher (hoje: sem ícone, sem descrição, categoria "ALL") |

A página de exclusão cobre WhatsApp e Messenger. O callback automático de exclusão (`data-deletion`) do Messenger
continua sendo o do painel (`/api/messenger-webhook/data-deletion`); para o WhatsApp **não há callback**, porque o
cadastro guiado não guarda o identificador do perfil de quem entrou — por isso a Meta recebe uma URL de instruções.

## Ordem sugerida

1. Cadastrar as três URLs e verificar o e-mail do app (resolve o bloqueio `has_privacy_policy: false`).
2. Decidir **qual app o Messenger usa**: o painel lê um só `META_APP_ID`/`META_APP_SECRET` para o Messenger e para o
   WhatsApp, mas na conta são apps diferentes. Ou os dois canais passam a usar o mesmo app, ou entram variáveis
   próprias do WhatsApp (`META_WA_APP_ID`/`META_WA_APP_SECRET`) — mudança de código.
3. Subir a ponte (`META_WA_BRIDGE`, `META_WA_VERIFY_TOKEN`, nginx) e **só então** assinar no app os campos de
   `whatsapp_business_account` (`messages`, `smb_message_echoes`, `history`, `smb_app_state_sync`, `account_update`,
   `message_template_status_update`) com o callback da ponte. Sem campos assinados a Meta não entrega evento nenhum.
4. Fazer a B0 com o número da Tavares Fibra.
5. App Review: descrição, screencast (o fluxo do botão "Conectar com a Meta" e o envio de mensagens), pré-teste de
   API, Data Use Checkup e Access Verification.

## Afirmações do texto que são compromissos seus

As páginas dizem isto em nome da Tavares Fibra. Se alguma não for verdade hoje ou não for o que vocês querem
prometer, mude o **texto** ou o **código** antes de publicar:

- **"Não vendemos, não usamos para publicidade, para traçar perfil nem para treinar modelos de IA, e não
  compartilhamos com corretores de dados."** O código não faz nada disso (lido, não auditado campo a campo). A IA de
  atendimento é opcional e do provedor; ela envia o texto da conversa ao provedor de IA que ele escolheu.
- **"Não vemos nem guardamos a senha do Facebook nem o perfil pessoal de quem entrou."** Verdade para o WhatsApp:
  o cadastro guiado não consulta nem grava o perfil. (O Messenger guarda o identificador do usuário do Facebook.)
- **"O token é guardado cifrado e nunca vai ao navegador."** Cifrado no banco; `publicAccount` não o devolve.
- **"Ao remover um número, o token, as conversas e os anexos daquele número saem."** Confirmado: a remoção apaga a linha
  da conta e as conversas, mensagens e modelos dela em cascata, e a mídia do disco (menos o que outro número ou campanha usa).
- **"O registro técnico da ponte não tem texto nem telefone e é apagado em 14 dias."** Confirmado na B1.
- **Termos:** o provedor responde pelo conteúdo e pelo consentimento; a Meta decide qualidade, limites e suspensão; a
  plataforma pode suspender o WhatsApp oficial de uma conta por risco (o app da Meta é um só para todos os provedores).

## Resolvido: a mídia sai junto com o número

Remover um número apagava as linhas (conversas e mensagens) mas **deixava os arquivos de anexo em disco**: a varredura de
retenção só apaga por idade e, por padrão, nunca roda. Agora a remoção apaga a mídia do número (contrato em
`whatsapp-api-contract.md`, `DELETE /accounts/:id`): a pasta de cada conversa e os anexos de saída que só as mensagens dele
apontavam. **Fica** o que outro número ou qualquer campanha ainda usa (um anexo de campanha é um arquivo só para todos os
destinatários) — esse segue a retenção de anexos —, e nada fora de `wa-media` é tocado. Cobertura em
`backend/test/whatsapp-remove-media.test.js`. O que continua fora: cópias de segurança já feitas.

## O que este texto não resolve

- Revisão jurídica (LGPD, termos da Meta, cláusula de limitação de responsabilidade).
- O contato é só telefone/WhatsApp; um e-mail de contato é mais robusto para a Meta e para o titular.
- A versão dinâmica (`/privacidade`) e a estática (`/politica-de-privacidade.html`) têm o mesmo texto escrito duas vezes:
  alterar uma exige alterar a outra.
