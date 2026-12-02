import { PushNotificationsCard } from '@/components/push-notifications-card'
import { ModulesMenuCard } from '@/components/modules-menu-card'
import { OperatorAvatar } from '@/components/settings/operator-avatar'
import { normalizeRole, ROLE_LABEL_KEYS } from '@/lib/permissions'
import { useAuth } from '@/contexts/auth-context'
import { useTranslation } from '@/contexts/language-context'

/**
 * Minha conta (0130): o que vale só para a pessoa logada — hoje, os avisos
 * deste aparelho e o app instalado.
 *
 * Sem `PermissionRoute`, como o mapa: o técnico que atende a ONT caída é quem
 * mais precisa do aviso no celular, e Configuração ele não abre. O que cada
 * um RECEBE o servidor filtra pelo papel.
 *
 * Fora do console e da personificação o cartão não aparece: o push é da
 * pessoa num provedor, e o servidor recusa os dois casos.
 */
export default function AccountPage() {
  const { t } = useTranslation()
  const { user } = useAuth()
  const podePush = !user?.platform && !user?.impersonation

  return (
    <div className="page-shell">
      <div className="page-frame">
        <header className="page-header">
          <div>
            <h1 className="page-title">{t('account.title')}</h1>
            <p className="page-description">{t('account.description')}</p>
          </div>
        </header>
        {/* Quem está logado: a foto (ou a inicial), o nome e o papel. A foto
            se troca em Configurações → Acesso da conta → Operadores. */}
        <div className="modern-card mb-4 flex max-w-3xl items-center gap-4 p-4 sm:p-6" data-testid="account-identity">
          <OperatorAvatar src={user?.avatar} name={user?.username || t('sidebar.defaultOperator')} size={64} />
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold text-foreground">{user?.username || t('sidebar.defaultOperator')}</p>
            {user?.email && <p className="truncate text-sm text-muted-foreground">{user.email}</p>}
            <p className="text-sm text-muted-foreground">{t(ROLE_LABEL_KEYS[normalizeRole(user?.role)])}</p>
          </div>
        </div>
        <div className="modern-card max-w-3xl p-4 sm:p-6">
          {podePush && <PushNotificationsCard />}
          {podePush && <ModulesMenuCard />}
        </div>
      </div>
    </div>
  )
}
