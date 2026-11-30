/**
 * Teto por hora das chamadas automáticas da IA: janela deslizante em memória,
 * por provedor e por conversa. Protege contra laço de mensagens e contra um
 * contato (ou um bot do outro lado) que fica puxando a IA sem parar.
 * Reinício do processo zera a janela — o teto diário (no banco) segue valendo.
 */
const HORA_MS = 60 * 60 * 1000;
export const LIMITE_POR_CONVERSA_HORA = 60;
const MAX_CHAVES = 20_000;

const janelas = new Map();

function podar(agora) {
  for (const [chave, marcas] of janelas) {
    while (marcas.length && marcas[0] <= agora - HORA_MS) marcas.shift();
    if (!marcas.length) janelas.delete(chave);
  }
}

/** Quantas chamadas a chave fez na última hora. */
export function contagemDaHora(chave, agora = Date.now()) {
  const marcas = janelas.get(chave);
  if (!marcas) return 0;
  while (marcas.length && marcas[0] <= agora - HORA_MS) marcas.shift();
  return marcas.length;
}

/**
 * Registra uma chamada se ainda couber em `limite` (0 = sem teto). Devolve
 * `false` (e não registra) quando já estourou.
 */
export function tomarVaga(chave, limite, agora = Date.now()) {
  if (!(limite > 0)) return true;
  if (janelas.size > MAX_CHAVES) podar(agora);
  const marcas = janelas.get(chave) ?? [];
  while (marcas.length && marcas[0] <= agora - HORA_MS) marcas.shift();
  if (marcas.length >= limite) {
    janelas.set(chave, marcas);
    return false;
  }
  marcas.push(agora);
  janelas.set(chave, marcas);
  return true;
}

export function resetarTetoPorHora() {
  janelas.clear();
}
