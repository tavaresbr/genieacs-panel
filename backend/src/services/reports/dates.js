/**
 * Um dia (`AAAA-MM-DD`) a partir do texto de data do SGP: `2026-10-15`,
 * `2026-10-15T10:00:00`, `15/10/2026`. Qualquer outra coisa é `null` — melhor
 * ficar fora de uma conta do que entrar num mês errado.
 */
export function parseDay(value) {
  const text = String(value ?? '').trim();
  let m = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return validDay(m[1], m[2], m[3]);
  m = text.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return validDay(m[3], m[2], m[1]);
  return null;
}

function validDay(y, mo, d) {
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${y}-${mo}-${d}`;
}

/** Os `count` meses até `today` (AAAA-MM-DD), do mais antigo ao atual, como `AAAA-MM`. */
export function lastMonths(count, today) {
  const [y, m] = today.slice(0, 7).split('-').map(Number);
  const out = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const index = y * 12 + (m - 1) - i;
    out.push(`${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`);
  }
  return out;
}

/** Um inteiro de query dentro de [min, max]; fora ou ilegível, o padrão. */
export function intParam(value, { def, min, max }) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : def;
}
