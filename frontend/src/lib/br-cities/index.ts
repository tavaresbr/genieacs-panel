/**
 * Brazil's states and municipalities (IBGE), so the address form offers a pick
 * list instead of free text. Each state's list is its own file, loaded only
 * when that state is chosen: the whole country is ~29 KB gzipped, a state a
 * fraction of it.
 */

export const BR_STATES = [
  ['AC', 'Acre'], ['AL', 'Alagoas'], ['AP', 'Amapá'], ['AM', 'Amazonas'], ['BA', 'Bahia'], ['CE', 'Ceará'],
  ['DF', 'Distrito Federal'], ['ES', 'Espírito Santo'], ['GO', 'Goiás'], ['MA', 'Maranhão'],
  ['MT', 'Mato Grosso'], ['MS', 'Mato Grosso do Sul'], ['MG', 'Minas Gerais'], ['PA', 'Pará'],
  ['PB', 'Paraíba'], ['PR', 'Paraná'], ['PE', 'Pernambuco'], ['PI', 'Piauí'], ['RJ', 'Rio de Janeiro'],
  ['RN', 'Rio Grande do Norte'], ['RS', 'Rio Grande do Sul'], ['RO', 'Rondônia'], ['RR', 'Roraima'],
  ['SC', 'Santa Catarina'], ['SP', 'São Paulo'], ['SE', 'Sergipe'], ['TO', 'Tocantins']
] as const

export type BrState = (typeof BR_STATES)[number][0]

export const isBrState = (value: string): value is BrState => BR_STATES.some(([code]) => code === value)

/** Lowercase, no accents, single spaces: how two spellings of a city are compared. */
export const normalizeCity = (value: string) =>
  value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

/** The listed spelling of `name`, or null when the state has no such city. */
export function canonicalCity(list: readonly string[], name: string): string | null {
  const wanted = normalizeCity(name)
  if (!wanted) return null
  return list.find((entry) => normalizeCity(entry) === wanted) ?? null
}

const loaders = import.meta.glob<string[]>('./*.json', { import: 'default' })
const cache = new Map<string, Promise<string[]>>()

/** The municipalities of one state, in alphabetical order. Empty for an unknown state. */
export function loadCities(state: string): Promise<string[]> {
  const code = state.trim().toUpperCase()
  const loader = loaders[`./${code}.json`]
  if (!loader) return Promise.resolve([])
  let pending = cache.get(code)
  if (!pending) {
    pending = loader()
    cache.set(code, pending)
  }
  return pending
}
