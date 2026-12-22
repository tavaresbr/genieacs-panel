/**
 * As abas do portal do assinante no celular: cada uma é uma tela. A aba que
 * não tem conteúdo (sem faturas, sem contato do provedor) não aparece, e uma
 * aba escolhida que deixou de existir volta para o início.
 */
export type PortalTab = 'home' | 'wifi' | 'devices' | 'billing' | 'tickets' | 'reseller' | 'referral' | 'help'

export function portalTabs(opts: { billing: boolean; contact: boolean; devices?: boolean; isReseller?: boolean; referral?: boolean; tickets?: boolean }): PortalTab[] {
  return ['home', 'wifi', ...(opts.devices ? ['devices' as const] : []), ...(opts.billing ? ['billing' as const] : []), ...(opts.tickets ? ['tickets' as const] : []), ...(opts.isReseller ? ['reseller' as const] : []), ...(opts.referral ? ['referral' as const] : []), ...(opts.contact ? ['help' as const] : [])]
}

export function resolvePortalTab(wanted: PortalTab, available: PortalTab[]): PortalTab {
  return available.includes(wanted) ? wanted : 'home'
}
