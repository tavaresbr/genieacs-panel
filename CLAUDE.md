# Instruções para o Claude neste repositório

## Trabalhar com subagentes (padrão)

Em qualquer trabalho que tenha partes independentes, use subagentes em paralelo
(ferramenta Agent), quantos forem necessários: por exemplo, backend, frontend e
traduções de uma mesma funcionalidade, ou a revisão de um PR em várias frentes.

- Dê a cada agente um recado completo: o objetivo, os arquivos, o contrato entre
  as partes (formato da resposta da API, nomes de chaves) e o que já foi decidido.
- Não delegue o que cabe em poucas chamadas, nem o que depende do resultado de
  outra parte: aí o trabalho segue na sequência.
- Quem integra confere o resultado (testes e `npm run verify`) antes de commitar;
  o relatório do agente não substitui a verificação.
