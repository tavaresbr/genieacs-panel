import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import type { PortalTab } from '@/lib/portal-tabs'

const ICON: Record<PortalTab, string> = { home: 'home', wifi: 'wifi', devices: 'phone', billing: 'invoice', tickets: 'ticket', reseller: 'contacts', referral: 'gift', help: 'chat' }

/** A barra de abas de baixo, só no celular (`sm:hidden`): no resto a página mostra tudo. */
export function PortalTabBar({ tabs, active, onChange }: { tabs: PortalTab[]; active: PortalTab; onChange: (tab: PortalTab) => void }) {
  const { t } = useTranslation()
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] sm:hidden"
      aria-label={t('portal.tab.aria')}
    >
      <ul className="flex">
        {tabs.map((tab) => (
          <li key={tab} className="flex-1">
            <button
              type="button"
              onClick={() => { onChange(tab); window.scrollTo({ top: 0 }) }}
              aria-current={active === tab ? 'page' : undefined}
              className={`flex min-h-14 w-full flex-col items-center justify-center gap-0.5 text-xs font-semibold ${active === tab ? 'text-primary' : 'text-muted-foreground'}`}
            >
              <Icon name={ICON[tab] as 'home'} size={20} />
              {t(`portal.tab.${tab}`)}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  )
}
