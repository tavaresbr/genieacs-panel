/** O pedido quer o período anterior junto? (`?compare=1`) */
export const wantsCompare = (q = {}) => q.compare === '1' || q.compare === 'true';

/**
 * Anexa `previous` (só o resumo) ao relatório: o mesmo cálculo, com a janela
 * deslocada para o período imediatamente anterior, do mesmo tamanho. Só quando
 * pedido, porque dobra a consulta — e a planilha nunca leva.
 */
export async function withPrevious(q, current, previousRun) {
  const report = await current;
  if (wantsCompare(q)) report.previous = (await previousRun()).summary;
  return report;
}

export const daysAgo = (now, days) => new Date(now.getTime() - days * 86_400_000);

/** O dia `YYYY-MM-DD` deslocado `n` dias. */
export const shiftDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** O dia `YYYY-MM-DD` com `n` meses a menos, no dia 1 (o relatório mensal só olha o mês). */
export const monthsBack = (day, n) => {
  const d = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 10);
};
