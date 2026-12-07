# Programa de indicação: cliente que indica e revenda

Data: 2026-12-07. Status: rascunho para aprovação.

## Intenção

Cada provedor (tenant) quer crescer por indicação, de dois jeitos:

1. **Cliente indica cliente.** O cliente que traz um novo assinante ganha uma
   mensalidade grátis.
2. **Revenda.** Uma pessoa que trabalha especificamente com indicação fica
   vinculada ao cliente que trouxe por **24 meses**. Ganha um bônus em dinheiro
   (padrão R$ 50, **editável**) e **5% da mensalidade durante os 24 meses**.
   Durante o vínculo ela vê a situação de pagamento do cliente (em dia ou
   devendo) e pode entrar em contato se ele atrasar. Ela não vê endereço nem
   outros dados pessoais.

O porquê: o provedor paga por resultado (só quando o cliente entra e só quando
paga), e a revenda tem motivo para acompanhar a cobrança do cliente que trouxe.

## Objetivos

- Modalidade 1: botão **Confirmar** no indicado, usado pelo operador do
  provedor. Confirmar gera uma mensalidade grátis **a conceder** para quem indicou.
- Modalidade 2: o revendedor é cadastrado como cliente (aproveita o cadastro e o
  login que já existem). Um botão **Tornar revenda** no cadastro dele libera o
  painel de revenda.
- Painel de revenda: indicados vinculados, situação de pagamento de cada um,
  prazo restante do vínculo, bônus e comissões (a receber / pagas).
- Comissão de 5% **só quando o cliente paga** a mensalidade. Estorno do
  pagamento desfaz a comissão.
- Valor do bônus e percentual da comissão editáveis pelo provedor. Padrões
  R$ 50 e 5%; prazo 24 meses.

## Fora do escopo

- O painel **não aplica** o desconto no SGP nem paga o revendedor: o painel só
  lê o SGP (`docs/sgp-integration.md`). O operador concede a mensalidade grátis
  no SGP e paga a comissão por fora (Pix etc.); o painel registra e marca como
  concedida/paga.
- Nenhum pagamento automático (Pix em lote como nos afiliados da plataforma).
- Não mexe no programa de afiliados da plataforma (`affiliateService`), que é de
  outro nível (afiliado → provedor).

## O que não pode acontecer

- Revenda ver endereço, CPF, telefone completo ou qualquer dado além do necessário
  para cobrar (nome, status de pagamento, valor e vencimento da fatura em aberto).
- Pagar comissão em dobro pela mesma fatura.
- Revenda de um provedor ver cliente de outro (tudo passa por `tdb`, como no resto).

## Como funciona hoje (base)

- `customer_referrals`: o indicado se cadastra pelo link assinado do cliente
  (`/indique?t=…`). Status manual: `new → contacted → won → rewarded → lost`.
  Sem valor, sem prazo, sem pagamento.
- SGP: o painel lê contrato, faturas (`paid`, `paidAt`) e recebe eventos
  (`payment_confirmed`, via `sgpEventService`). Nunca altera o SGP.
- Afiliados da plataforma: comissão gravada na mesma transação do pagamento,
  índice único por pagamento, janela de meses, estorno que reverte. Serve de molde.

## Abordagens consideradas

**Para saber que o cliente pagou** (decisão do dono do projeto):
- A. só pelo evento do SGP: simples, mas um aviso perdido some com a comissão.
- B. só por conferência diária: não perde, mas atrasa e consulta muito o SGP.
- **C. evento + conferência diária de reforço (escolhida).** O evento gera a
  comissão na hora; a conferência cobre o que faltou. Chave única por fatura
  impede duplicidade.

**Para o painel da revenda** (escolha do dono do projeto): a pessoa é cadastrada
como cliente e ganha uma marca de revenda, em vez de um portal separado com login
próprio como o dos afiliados. Aproveita o login existente.

## Desenho

### Modalidade 1: cliente indica cliente

- Reaproveita `customer_referrals` e o link. Acrescenta no indicado o contrato do
  novo cliente quando for confirmado.
- Botão **Confirmar** (operador, na tela de Indicações): muda para `won`, grava
  quem confirmou e quando, e cria um crédito "1 mensalidade grátis" para o
  indicador (`rewarded` só quando o operador marcar **Concedida**, depois de dar o
  desconto no SGP).
- Confirmação é manual, de propósito: só o operador sabe que a instalação
  aconteceu.

### Modalidade 2: revenda

- No cadastro do cliente, o botão **Tornar revenda** cria o registro de revenda
  (ativa/suspensa) com: bônus e percentual próprios (copiados dos padrões do
  provedor, editáveis por revenda), e prazo em meses (24).
- O indicado da revenda é vinculado a ela (o link de indicação da revenda usa o
  mesmo mecanismo assinado do link do cliente) e, ao ser confirmado, nasce um
  **vínculo** `revenda ↔ contrato` com data de início; vale 24 meses.
- **Bônus**: liberado (status "a pagar") quando a primeira mensalidade do cliente
  vinculado é paga. Pago por fora; operador marca como pago.
- **Comissão**: por fatura paga dentro do vínculo, `floor(valor_pago × 5%)` em
  centavos, uma linha por fatura (índice único `tenant, link, fatura`).
  - Evento `payment_confirmed` do SGP gera a linha na hora.
  - Rotina diária consulta as faturas dos contratos vinculados e gera as que
    faltarem (mesma chave única, então é idempotente).
  - Pagamento estornado: linha ainda não paga vira `reversed`; se já foi paga,
    vira um abatimento negativo no próximo acerto (mesmo critério dos afiliados:
    nunca se mexe num valor que já saiu).
- **Painel da revenda** (no portal do cliente, aba visível só para revenda):
  lista de indicados vinculados com nome, situação (em dia / atrasado / sem
  fatura), dias de atraso, valor e vencimento da fatura em aberto, meses restantes
  do vínculo; totais de comissão a receber e paga; **botão de contato** abrindo
  conversa no WhatsApp do cliente atrasado (ver pendência abaixo).
- **Operador**: aba "Revendas" com lista, ajuste de bônus/percentual, suspender,
  e fila de bônus/comissões a pagar com **Marcar como pago**.

### Regras de borda (minhas escolhas, a confirmar na leitura)

- Revenda **suspensa**: comissões ficam retidas (`held`) e voltam quando reativada,
  dentro da janela (mesmo critério dos afiliados).
- O vínculo **não vale** para o próprio revendedor (autoindicação), nem para um
  contrato que já era cliente antes da indicação.
- Cliente que cancela: vínculo continua até 24 meses, mas sem fatura paga não há
  comissão.
- Alterar o percentual da revenda vale só para pagamentos futuros.
- Valores em centavos, arredondando para baixo.

## O que fica para quem for construir

Nomes de tabelas e arquivos, migrações, telas, textos (i18n) e testes seguindo o
padrão do repositório (`tdb`, migrations em `config/migrations.js`, controladores
e rotas existentes).

## Pontos abertos

1. O botão de contato da revenda: abrir `wa.me` do telefone do cliente (revenda
   vê o telefone) ou o provedor envia a mensagem pela conta de WhatsApp dele em
   nome da revenda (revenda não vê o telefone)? Meu padrão: **o provedor envia
   uma mensagem modelo pelo painel**, para não expor telefone.
2. Autorização da revenda no portal: padrão proposto é reaproveitar a sessão do
   portal do cliente e checar a marca de revenda a cada requisição.
