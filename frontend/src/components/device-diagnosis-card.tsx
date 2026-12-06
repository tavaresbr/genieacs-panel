import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import { diagnoseDevice, type DiagnosisInput, type DiagnosisTone } from '@/lib/device-diagnosis'

const TONE: Record<DiagnosisTone, { box: string; icon: string }> = {
  danger: { box: 'border-[hsl(var(--status-danger))]/40 bg-[hsl(var(--status-danger))]/10', icon: 'text-[hsl(var(--status-danger))]' },
  warning: { box: 'border-[hsl(var(--status-warning))]/40 bg-[hsl(var(--status-warning))]/10', icon: 'text-[hsl(var(--status-warning))]' },
  success: { box: 'border-[hsl(var(--status-success))]/40 bg-[hsl(var(--status-success))]/10', icon: 'text-[hsl(var(--status-success))]' }
}

/** O que olhar primeiro neste equipamento, em frases de quem atende. */
export function DeviceDiagnosisCard({ input }: { input: DiagnosisInput }) {
  const { t } = useTranslation()
  const findings = diagnoseDevice(input)
  return (
    <section className="modern-card p-5 sm:p-6 lg:col-span-2" aria-labelledby="device-diagnosis-title">
      <h2 id="device-diagnosis-title" className="mb-3 text-lg font-semibold">{t('detail.diagnosis.title')}</h2>
      <ul className="space-y-2">
        {findings.map((finding) => (
          <li key={finding.key} className={`flex items-start gap-3 rounded-md border p-3 ${TONE[finding.tone].box}`}>
            <Icon name={finding.tone === 'success' ? 'check' : 'warning'} size={18} className={`mt-0.5 shrink-0 ${TONE[finding.tone].icon}`} />
            <div className="min-w-0">
              <p className="font-semibold">{t(`detail.diagnosis.${finding.key}.title`)}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{t(`detail.diagnosis.${finding.key}.text`)}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
