# Menu Financeiro — desenho (etapa 1)

## Intenção
O dono do provedor quer ver, dentro do painel, o que tem para receber e o que tem para pagar,
sem abrir o Asaas, o SGP e uma planilha de despesas. Pedido dele: um menu **Financeiro** com
**Contas a receber** e **Contas a pagar**. As telas foram mostradas em imagem antes e aceitas;
ele escolheu que Contas a receber puxe as mensalidades do Asaas e do SGP, em duas entregas.

## Metas (etapa 1)
- Bloco **Financeiro** no menu lateral, entre *Atender* e *Controlar*, com dois itens:
  Contas a receber (`/finance/receivables`) e Contas a pagar (`/finance/payables`).
- **Contas a receber**: uma lista só, juntando as cobranças do Asaas do provedor (que o painel
  já guarda) e lançamentos manuais (instalação avulsa, aluguel de torre etc.).
- **Contas a pagar**: cadastro manual das despesas, com vencimento, repetição, anexo e baixa.
- Nas duas: quatro resumos (em aberto, vence hoje, em atraso, recebido/pago no mês), filtros
  por situação e período de vencimento, busca, paginação e exportação em CSV.

## Não-metas
- **Títulos do SGP** em Contas a receber: é a etapa 2, com desenho próprio (o SGP só responde
  por contrato; exige varredura em segundo plano e tabela nova).
- Fluxo de caixa, DRE, plano de contas, centro de custo, conciliação bancária, nota fiscal.
- Emitir boleto/Pix para lançamento manual. Cadastro de fornecedores (o nome é texto livre).
- Avisos de vencimento por e-mail/WhatsApp. O cartão "Vence hoje" é o aviso desta etapa.
- Financeiro da plataforma (o que o provedor paga à plataforma continua em *Plano*).

## Anti-metas
- Mostrar dado de um provedor a outro.
- Misturar as cobranças plataforma→provedor (`billing_charges`) com as do provedor
  (`asaas_charges`), ou usar a chave Asaas da plataforma em vez da do provedor.
- Totais que parecem completos sem ser: a tela diz de onde vêm os números e quando o Asaas foi
  lido pela última vez.
- Dar baixa no Asaas por um caminho que contorne as travas que já existem.

## Restrições (levantadas no código)
- `asaas_charges` tem valor em centavos, vencimento, situação e data de pagamento; o nome vem
  de `asaas_customers`. Não há coluna de contrato: o encontro com o contato é pelo documento.
  A importação lê só as em aberto e reconcilia as que saíram da lista; pagas anteriores à
  integração não existem no painel. Importação periódica e webhook nascem desligados.
- A baixa do Asaas existe (`AsaasProviderCustomerService.settleCharge`), pede `asaas.act` e a
  opção `allowWriteCharges`, e é endereçada pela chave do contato.
- O menu é feito de blocos com título fixo; não existe submenu que abre e fecha.
- Três bancos (SQLite, Postgres, MySQL), tabelas por provedor via `tdb`/`SCOPED_TABLES`,
  13 idiomas nas duas metades, e testes de guarda para rota, permissão, auditoria e LGPD.

## Abordagens consideradas
1. **Lista unificada lida na hora (escolhida)**: o serviço de Contas a receber junta, a cada
   consulta, `asaas_charges` com a tabela de lançamentos manuais. Nenhuma cópia das cobranças do
   Asaas; o que o painel já sabe é o que a tela mostra. A etapa 2 acrescenta uma terceira fonte.
2. **Tabela única de títulos**, com as cobranças do Asaas copiadas para dentro: filtros e
   paginação mais simples, mas duas verdades sobre a mesma cobrança e uma sincronização a mais
   para errar.
3. **Só manual**: descartada pelo dono — alguém teria de digitar cada mensalidade.

Para Contas a pagar não há alternativa real: o painel não tem fonte de despesas; é cadastro.

## Desenho

### Menu, rotas e permissão
- `NavGroup` ganha `'finance'`, na ordem `operate, attend, finance, control, settings`;
  rótulo `sidebar.group.finance` = "Financeiro".
- Uma permissão nova, **`finance.manage`**, para administrador e proprietário (técnico e leitor
  ficam fora). Uma só porque nenhum papel ficaria só com a leitura. *(decisão minha)*
- Sem módulo desligável nesta etapa, como Relatórios. *(decisão minha)*
- API em `/api/finance`, no padrão rota → controlador → serviço.

### Contas a receber
- Colunas: vencimento, cliente (nome + contrato quando o documento casa com um contato),
  descrição, origem (**Asaas** ou **Manual**), valor, situação.
- Situação, calculada: *Recebida* (Asaas `RECEIVED`/`CONFIRMED`/`RECEIVED_IN_CASH`, ou manual
  baixada); *Vencida* (em aberto com vencimento antes de hoje); *Vence hoje*; *Em aberto*.
  Estornadas e apagadas do Asaas não entram.
- Filtros: situação (Todas, Em aberto, Vencidas, Recebidas), período de vencimento (padrão: mês
  corrente), **origem** (no lugar de "Categoria" do rascunho), busca por nome, documento ou
  descrição.
- Resumos sobre o provedor inteiro: **não mudam com filtro, período nem busca**. *Em aberto* é
  tudo o que falta receber (inclui o que vence hoje e o que está em atraso, de qualquer data);
  *Vence hoje* e *Em atraso* são fatias dele; *Recebido no mês* soma pelo mês corrente da data de
  pagamento. Hoje é o dia em `America/Sao_Paulo`, como o resto do código do Asaas. *(decisão minha)*
- O filtro *Em aberto* traz tudo o que não foi recebido dentro do período; *Vencidas* ignora o
  período (atraso antigo não pode sumir da lista enquanto o cartão o conta). Clicar num cartão
  aplica o filtro dele. *(decisão minha)*
- Linha do Asaas: abre a fatura (`invoice_url`). O botão **Receber** só aparece quando a baixa
  já é permitida hoje (`asaas.act` + `allowWriteCharges`) e usa o serviço que já existe, pelo
  valor cheio, com a data informada. Sem isso, a linha é só leitura. Cobrança cujo documento
  não casa com nenhum contato também é só leitura: o serviço de baixa parte do contato, e esta
  etapa não cria outra porta de entrada. *(decisão minha)*
- Linha manual: criar, editar, excluir, **Receber** (data e valor recebido) e desfazer a baixa.
  Campos: cliente (texto livre), documento opcional, descrição, valor, vencimento, observação.
- Baixa é sempre quitação inteira, nas duas telas: guarda-se a data e o valor efetivamente
  recebido/pago (pode diferir do valor da conta, por desconto ou juros) e a conta fecha. Não há
  pagamento parcial com saldo em aberto. *(decisão minha)*
- Frescor do Asaas: a tela mostra "Asaas lido em <data>" e um botão **Atualizar do Asaas**, que
  dispara a importação que já existe (para quem tem `asaas.config`). Não há leitura nova de
  cobranças pagas: uma cobrança criada e paga entre duas leituras só chega pelo webhook, então
  com webhook desligado a tela avisa que *Recebido no mês* pode estar incompleto e aponta para
  Configuração. Sem Asaas configurado, aviso com o mesmo caminho; a lista segue só com os manuais.
  *(decisão minha)*

### Contas a pagar
- Campos: fornecedor (texto livre, com sugestão dos já usados), categoria, descrição, valor,
  vencimento, forma de pagamento, repetição, observação, anexo, "já está paga".
- Categorias fixas: Link, Postes, Energia, Aluguel, Folha, Impostos, Equipamentos, Veículos,
  Serviços, Outros. Formas: Boleto, Pix, Transferência, Cartão, Dinheiro, Débito automático.
  *(decisão minha; lista editável fica para depois)*
- Repetição:
  - *Não repete*: uma conta.
  - *Parcelada*: informa o número de parcelas (2 a 60); cria todas de uma vez, mensais a partir
    do vencimento, com "Parcela n de N" e o valor informado por parcela.
  - *Todo mês*: quando a conta é paga ou o vencimento passa, uma rotina diária cria a do mês
    seguinte (mesmo dia; dia 31 cai no último dia do mês). Excluir pergunta "só esta" ou "esta
    e as próximas" — a segunda encerra a repetição.
- **Pagar**: data e valor pago (padrão: hoje e o valor da conta); pode desfazer.
- Anexo: um arquivo por conta, PDF ou imagem, até 10 MiB, no mesmo esquema do comprovante de
  pagamento (tipo conferido pelos bytes, arquivo em disco por provedor).
- Situações e resumos espelham os de Contas a receber (*Paga* no lugar de *Recebida*).

### Dados
- Duas tabelas novas por provedor: lançamentos a receber e contas a pagar. Dinheiro em centavos,
  datas `AAAA-MM-DD`. Migração `0183` (ou a próxima livre).
- LGPD: lançamento a receber pode nomear um assinante — entra no dossiê e na exclusão do
  titular, com prazo de retenção declarado. Contas a pagar não tem dado de assinante.
- Toda escrita (criar, editar, excluir, baixar, desfazer, exportar) vai para a Trilha.

### Documentação
`docs/mapa-do-painel.md` ganha o bloco e as duas telas.

## Fica para quem construir
Nomes de tabelas, colunas e ações de auditoria; forma do modal; ícones; textos nos 13 idiomas
(traduzidos, não deixados em inglês); como a consulta unificada pagina e ordena; a hora da rotina
diária; o prazo de retenção dos lançamentos; quais testes de guarda mudam.

## Etapa 2 (fora deste desenho)
Varredura do SGP contrato a contrato em segundo plano, tabela própria de títulos, origem **SGP**
na lista, "atualizado em" e a regra para não contar duas vezes a dívida que está no Asaas e no SGP.
