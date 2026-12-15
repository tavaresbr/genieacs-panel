/**
 * A lógica da busca global (Ctrl K), sem React: dado o que o operador digitou
 * e as telas que a sessão abre, o que oferecer.
 *
 * Só telas que a sessão já pode abrir entram aqui — quem chama passa o resultado
 * de `visibleMenuScreens`, então a busca nunca vira um atalho para uma tela
 * negada. O texto livre vira sempre uma busca em Equipamentos, que já entende
 * serial, PPPoE, nome e ID do cliente (`?search=`).
 */
export type CommandScreen = { href: string, label: string, icon: string }

export type CommandResult = {
  id: string
  kind: 'screen' | 'devices'
  label: string
  href: string
  icon: string
}

/** Minúsculas e sem acento: "operacao" acha "Operação". */
function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

export function searchCommands(
  query: string,
  screens: readonly CommandScreen[],
  devicesLabel: (query: string) => string
): CommandResult[] {
  const text = query.trim()
  const asResult = (s: CommandScreen): CommandResult => ({ id: `screen:${s.href}`, kind: 'screen', label: s.label, href: s.href, icon: s.icon })
  if (!text) return screens.map(asResult)
  const needle = normalize(text)
  const matches = screens.filter((s) => normalize(s.label).includes(needle)).map(asResult)
  return [...matches, {
    id: 'devices:search',
    kind: 'devices',
    label: devicesLabel(text),
    href: `/devices?search=${encodeURIComponent(text)}`,
    icon: 'search'
  }]
}

/** Ctrl+K (ou Cmd+K): a tecla sozinha nunca abre a busca. */
export function isSearchShortcut(event: { key: string, ctrlKey: boolean, metaKey: boolean }): boolean {
  return (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'
}
