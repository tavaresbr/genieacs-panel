/** O caminho da lista de clientes filtrada por cidade (link do relatório Base de clientes). */
export function contactsByCityPath(city: string): string {
  return `/contacts?city=${encodeURIComponent(city)}`
}
