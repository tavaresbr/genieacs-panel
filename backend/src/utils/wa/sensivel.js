/**
 * O que não sai do painel para o provedor de IA: CPF/CNPJ (com ou sem
 * pontuação) e a linha digitável / chave PIX copia-e-cola de uma fatura.
 * O modelo não precisa do documento para atender; quem confere é o painel.
 */
const CPF = /(?<!\d)\d{3}[.\s]?\d{3}[.\s]?\d{3}[-\s]?\d{2}(?!\d)/g;
const CNPJ = /(?<!\d)\d{2}[.\s]?\d{3}[.\s]?\d{3}[/\s]?\d{4}[-\s]?\d{2}(?!\d)/g;
// Linha digitável de boleto: 47/48 dígitos, em blocos separados por ponto/espaço.
const LINHA = /(?<!\d)(?:\d[\s.]?){46,47}\d(?!\d)/g;
// PIX copia-e-cola (EMV): começa em 000201.
const PIX = /000201[0-9A-Za-z./:@_ -]{40,}/g;

// Dígitos de largura total ("１２３…") passam por dígito para quem lê e escapam
// de `\d`: viram ASCII antes de qualquer máscara.
const DIGITOS_LARGOS = /[\uFF10-\uFF19]/g;
const paraAscii = (c) => String.fromCharCode(c.charCodeAt(0) - 0xFF10 + 0x30);

// --- Senhas e códigos digitados na conversa ("a senha do wifi é X"). ---
// Duas formas: o valor depois de ":", "=" ou "é/is/es"; ou, sem separador, o que
// vem logo depois e tem dígito. Entre a palavra-chave e o valor cabem poucas
// palavras ("do wifi da minha casa"). Tudo com repetição limitada: sem
// retrocesso caro num texto longo.
const CHAVE = '(?<![\\p{L}\\d])((?:senhas?|password|passwd|pwd|passcode|contrase[nñ]as?|clave|c[óo]digo|code|token|pin)(?![\\p{L}\\d]))';
const VERBO = "(?:é|eh|is|es|era|seria)(?![\\p{L}])";
const MEIO = `((?:[ \\t]{1,3}(?!${VERBO})(?:(?:2[.,]4|5)[ \\t]?g(?:hz)?(?![\\p{L}\\d])|[\\p{L}'-]{1,20})){0,6}?)`;
const COM_SEPARADOR = new RegExp(`${CHAVE}${MEIO}([ \\t]{0,3}[:=][ \\t]{0,3}|[ \\t]{1,3}${VERBO}[ \\t]{0,3}(?:[:=][ \\t]{0,3})?)([^\\s,;]{3,64})`, 'giu');
const SEM_SEPARADOR = new RegExp(`${CHAVE}${MEIO}([ \\t]{1,3})(?=[^\\s,;\\d]{0,63}\\d)([^\\s,;]{4,64})`, 'giu');
// O número de um contrato, protocolo ou documento não é senha.
const NAO_E_SENHA = /(?<![\p{L}])(?:cpf|cnpj|documento|contrato|protocolo|barras|pix|cliente)(?![\p{L}])/iu;
// Data, hora, velocidade ou frequência depois da palavra-chave ("senha desde 10/12").
const MEDIDA = /^(?:\d{1,4}[/-]\d{1,2}([/-]\d{1,4})?|\d{1,2}[:h]\d{0,2}|\d+(?:[.,]\d+)?(?:g|ghz|mega|mb|mbps|gb))[.!?)]*$/i;
// Palavras comuns depois de "é": a frase fala DA senha, não a diz.
const PALAVRAS_COMUNS = new Set(('a o as os um uma de do da no na em que qual como quando muito muita mais bem não nao sim só so ' +
  'essa esse esta este isso aquela mesma mesmo outra nova antiga para pra certa correta incorreta inválida invalida diferente ' +
  'fácil facil difícil dificil fraca forte grande pequena padrão padrao necessária necessaria obrigatória obrigatoria preciso ' +
  'the not my your an too very wrong right correct incorrect invalid required el la muy no correcta incorrecta').split(' '));
const PALAVRA_DE_SENHA = /^(?:senha|password|passwd|pwd|passcode|contrase|clave)/i;
const SEGREDO_OMITIDO = '[senha omitida]';

/** Esconde o valor de senhas e códigos que alguém digitou; a frase sem valor fica como está. */
export function mascararSegredos(texto) {
  return String(texto ?? '')
    .replace(COM_SEPARADOR, (tudo, chave, meio, separador, valor) => {
      const limpo = valor.toLowerCase().replace(/[.!?)"']+$/, '').replace(/^["'(]+/, '');
      if (NAO_E_SENHA.test(meio) || valor.startsWith('[') || PALAVRAS_COMUNS.has(limpo)) return tudo;
      // Depois de "é" (sem ":"): um particípio é o estado ("errada"), não a senha;
      // e "código/token é ..." só vale como segredo se o valor tiver dígito.
      if (!/[:=]/.test(separador) && !/\d/.test(limpo)
        && (/(?:ad|id)[oa]s?$/.test(limpo) || !PALAVRA_DE_SENHA.test(chave))) return tudo;
      return `${chave}${meio}${separador}${SEGREDO_OMITIDO}`;
    })
    .replace(SEM_SEPARADOR, (tudo, chave, meio, espaco, valor) => (
      NAO_E_SENHA.test(meio) || valor.startsWith('[') || MEDIDA.test(valor)
        ? tudo
        : `${chave}${meio}${espaco}${SEGREDO_OMITIDO}`
    ));
}

export function mascararSensivel(texto) {
  return String(texto ?? '')
    .replace(DIGITOS_LARGOS, paraAscii)
    .replace(PIX, '[PIX omitido]')
    .replace(LINHA, '[linha digitável omitida]')
    .replace(CNPJ, '[documento omitido]')
    .replace(CPF, '[documento omitido]');
}

// --- Máscara ampla, só para o que SAI do painel para virar aprendizado. ---
// O atendente virtual precisa ver o telefone ou o e-mail que o cliente digitou
// (para confirmar um contato, por exemplo), então `mascararSensivel` não os
// toca. Já o aprendizado manda a conversa a um provedor de IA e a sugestão
// aprovada vai para a base servida a OUTROS clientes: ali, contato e endereço
// de uma pessoa nunca podem entrar.
// Cada parte tem limite (RFC 5321: 64 no local, 63 por rótulo): sem ele, um texto
// longo sem "@" custa tempo quadrático — 65 mil caracteres levavam ~2 s.
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8}/g;
// Entrada máxima da máscara ampla: uma mensagem do aprendizado já é cortada em
// poucas centenas de caracteres depois; mascarar um texto enorme só custa CPU.
const MAX_ENTRADA_APRENDIZADO = 2000;
// CEP: 12345-678 ou 12.345-678; sem hífen, só quando a palavra CEP vem antes.
const CEP = /(?<!\d)\d{2}\.?\d{3}-\d{3}(?!\d)/g;
const CEP_COM_PALAVRA = /\b(CEP\b[\s:.-]*)\d{8}(?!\d)/gi;
// Telefone com separador: (11) 99999-8888, 11 99999 8888, 11 9 9999 8888, +55 11 99999-8888,
// 99999-8888 e 99999 8888 (celular sem DDD). Sem DDD só vale com o 9 inicial
// de celular e o hífen — ou o 9 inicial e um único espaço/ponto entre os blocos
// de 5 e 4 dígitos —, para não pegar dois anos seguidos ("2026 2027").
const TELEFONE_FORMATADO = /(?<![\d@])(?<!\d[.,-])(?:\+?55[\s.-]?)?(?:(?:\(\d{2}\)[\s.-]?|\d{2}[\s.-])(?:9[\s.-]?)?\d{4}[\s.-]?\d{4}|9?\d{4}-\d{4}|9\d{4}[\s.]\d{4})(?!\d)/g;
// Telefone corrido: 11999998888, 551133334444 (DDD + 8/9 dígitos, com ou sem 55) e o celular de 9 dígitos.
const TELEFONE_CORRIDO = /(?<![\d@])(?<!\d[.,-])(?:(?:\+?55)?[1-9]\d(?:9\d{8}|[2-5]\d{7})|9\d{8})(?!\d)/g;

// Endereço: tipo de logradouro + nome (até 6 palavras) + número, com o
// complemento que vier junto ("Rua das Flores, 123, apto 4"). Sem o tipo de
// logradouro, um número solto (preço, velocidade, protocolo) nunca é tocado.
const LOGRADOURO = /(?<![\p{L}\d])(?:R\.|Rua|Av\.|Avenida|Av(?=\s)|Tv\.|Travessa|Alameda|Rodovia|Rod\.|Estrada|Pra[cç]a|Largo|Beco|Viela)\s+(?:[\p{L}'’.-]+\s+){0,5}?[\p{L}'’.-]+,?\s*(?:n[º°o]?\.?\s*)?\d{1,5}(?![\d/])[A-Za-z]?(?:\s*,?\s*(?:apto?|apartamento|ap|bloco|bl|casa|sala|lote|lt|quadra|qd|fundos)\.?\s*[\p{L}\d-]+)*/giu;

/**
 * `mascararSensivel` mais telefone, e-mail e CEP, cada um com o seu marcador.
 * Usada só no caminho do aprendizado; os demais chamadores seguem na estreita.
 * Também o endereço de rua ("Rua das Flores, 123, apto 4").
 * Preço ("R$ 99,90"), velocidade ("500 mega") e data não são tocados.
 */
export function mascararParaAprendizado(texto) {
  // Corta ANTES de mascarar e normaliza (NFKC: largura total, ligaduras).
  const limitado = String(texto ?? '').slice(0, MAX_ENTRADA_APRENDIZADO).normalize('NFKC');
  return mascararSegredos(mascararSensivel(limitado))
    .replace(EMAIL, '[e-mail omitido]')
    .replace(CEP, '[CEP omitido]')
    .replace(CEP_COM_PALAVRA, '$1[CEP omitido]')
    .replace(LOGRADOURO, '[endereço omitido]')
    .replace(TELEFONE_FORMATADO, '[telefone omitido]')
    .replace(TELEFONE_CORRIDO, '[telefone omitido]');
}

/**
 * O endereço para uma lista mostrada a quem só digitou um CPF: o suficiente para
 * o titular reconhecer o contrato (tipo e nome da rua), sem número, bairro ou CEP.
 * Quem sabe o CPF de outra pessoa não deve ganhar o endereço dela por isso.
 */
export function mascararEndereco(endereco) {
  const texto = String(endereco ?? '').replace(/\s+/g, ' ').trim();
  if (!texto) return '';
  const rua = texto.split(/[,;\-–]|\s\d/)[0].trim().split(' ').slice(0, 2).join(' ');
  return rua ? `${rua} …` : '';
}

/**
 * O nome que o cliente pôs no WhatsApp, para entrar no prompt da IA como dado:
 * sem caracteres de controle ou de direção de texto, numa linha, curto.
 */
export function nomeSeguro(nome) {
  return String(nome ?? '')
    .replace(/[\p{C}\u202A-\u202E\u2066-\u2069\u200E\u200F]/gu, ' ')
    .replace(/["`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}
