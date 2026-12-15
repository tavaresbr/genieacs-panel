export function createResponse(message, data = null, code = null) {
  const response = {
    success: true,
    message
  };
  if (code) {
    response.code = code;
  }
  if (data !== null) {
    response.data = data;
  }
  return response;
}

/**
 * Internal error text is attached only when the deployment explicitly asks for
 * it. APP_ENV defaults to 'development', so testing for "not production" would
 * leak stack messages from every deployment that never sets the variable.
 */
export function createErrorResponse(message, error = null, code = null) {
  const response = {
    success: false,
    message
  };
  if (code) {
    response.code = code;
  }
  if (error && process.env.APP_ENV === 'development') {
    response.error = error;
  }
  return response;
}

/**
 * Milliseconds from a timestamp, whichever shape the driver returned.
 *
 * `pg` and `mysql2` hand back a `Date`; `better-sqlite3` hands back an integer
 * or a string. Every comparison against a stored timestamp goes through here
 * so the three do not have to be remembered at each call site.
 */
export function timestampMs(value) {
  if (value === null || value === undefined) return Number.NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return Date.parse(String(value));
}

/**
 * Se um texto pode ser um endereço de e-mail.
 *
 * Deliberadamente frouxa, e vale dizer por quê: validar e-mail por expressão
 * regular é um problema conhecido por não ter solução — a gramática da RFC 5322
 * aceita coisas que nenhum provedor emite, e toda regex "completa" que circula
 * por aí recusa endereços válidos de gente real. O único teste que decide de
 * verdade é mandar uma mensagem e ver se chega, e este painel não manda e-mail.
 *
 * Então o que se checa aqui é o que pega erro de digitação sem recusar ninguém:
 * exatamente um `@`, algo dos dois lados, um ponto no domínio, e sem espaço. O
 * resto é problema de quem digitou o próprio endereço.
 */
export function isValidEmail(value) {
  const texto = String(value ?? '').trim();
  if (texto.length < 6 || texto.length > 255) return false;
  if (/\s/.test(texto)) return false;
  const partes = texto.split('@');
  if (partes.length !== 2) return false;
  const [local, dominio] = partes;
  if (!local.length || !dominio.length) return false;
  if (!dominio.includes('.')) return false;
  if (dominio.startsWith('.') || dominio.endsWith('.') || dominio.includes('..')) return false;
  return true;
}

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 64;

/**
 * O nome de usuário fora do tamanho (3 a 64), como chave do catálogo — ou
 * null quando serve. É só formato: o nome não decide nada sozinho, quem
 * decide se a conta existe é o banco.
 */
export function usernameLengthProblem(username, key = 'auth.usernameLength') {
  const text = String(username ?? '');
  if (text.length < USERNAME_MIN_LENGTH || text.length > USERNAME_MAX_LENGTH) return key;
  return null;
}

/**
 * O nome de usuário que pode ser GRAVADO, como chave do catálogo — ou null.
 *
 * Tamanho e mais uma regra: sem `@`. Nome e e-mail vivem no mesmo espaço de
 * nomes (`User.loginConflict`), então um nome com `@` pode ser o endereço de
 * outra pessoa ainda sem conta — e quem se renomeia para ele o declara
 * "tomado" no deploy inteiro. Só vale para valor NOVO: quem já tem `@` no nome
 * continua entrando (o login não passa por aqui) e não é obrigado a trocar.
 */
export function usernameProblem(username, lengthKey = 'auth.usernameLength') {
  const comprimento = usernameLengthProblem(username, lengthKey);
  if (comprimento) return comprimento;
  if (String(username).includes('@')) return 'auth.signupUsernameAt';
  return null;
}

/**
 * O nome do provedor no cadastro público, que é texto de um anônimo e acaba
 * em e-mail e na notificação da equipe, no console e na tela de cobrança. O que
 * importa barrar é o nome virar um LINK ou texto de várias linhas: letras de
 * qualquer alfabeto, dígitos, espaço e `. , & ' ’ " “ ” - _ + ! ? % # : * ( ) /`
 * passam ("Giga.net Telecom", "Net+ Fibra", "Alô Internet!", "Telecom #1",
 * "S/A"). Recusa quebra de linha e caractere de controle, `://`, `www.`, `@`,
 * `<`/`>` e qualquer coisa em forma de endereço com caminho, consulta, porta ou
 * IP (`evil.example/login`, `bit.ly/x`, `golpe.com?x`, `10.0.0.1`). Uma marca
 * "Palavra.tld" sozinha, sem nada colado depois, é só um nome. Devolve a chave
 * do catálogo.
 */
export function providerNameProblem(name) {
  const text = String(name ?? '');
  if (!/^[\p{L}\p{M}\p{N} .,&'’"“”\-_+!?%#:*()/]+$/u.test(text)) return 'auth.signupProviderNameInvalid';
  if (text.includes('://') || /www\./i.test(text)) return 'auth.signupProviderNameInvalid';
  // `domínio.tld` seguido de `/`, `?`, `#` ou `:porta`: um link com caminho.
  if (/[\p{L}\p{N}-]\.\p{L}{2,}(?:[/?#]|:\d)/u.test(text)) return 'auth.signupProviderNameInvalid';
  // Um IP solto ("10.0.0.1"): não é nome de ninguém.
  if (/\d{1,3}(?:\.\d{1,3}){3}/.test(text)) return 'auth.signupProviderNameInvalid';
  return null;
}
