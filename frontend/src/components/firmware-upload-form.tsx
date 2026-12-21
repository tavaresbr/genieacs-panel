import { useRef, useState } from 'react'
import { devicesAPI, type FirmwareFileInfo } from '@/lib/api'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import {
  FIRMWARE_MAX_BYTES,
  firmwareErrorKind,
  firmwareFileProblem,
  firmwareMetaProblem,
  formatFileSize
} from '@/lib/firmware'

interface Props {
  /** Prefixo dos `id` dos campos: a tela pode ter dois formulários ao mesmo tempo. */
  idPrefix: string
  /** O modelo/OUI que a tela já sabe (o filtro da lista); o operador ainda pode mudar. */
  defaultProductClass?: string
  defaultOui?: string
  /** O arquivo já está no GenieACS; a tela recarrega a lista e, se quiser, o escolhe. */
  onUploaded: (file: FirmwareFileInfo) => void
  /** Os três campos um sobre o outro: para quando o formulário mora numa janela estreita. */
  compact?: boolean
}

/**
 * O envio de um firmware ao GenieACS: arquivo, modelo, versão e OUI.
 *
 * Usado nas Configurações (lista + envio) e na janela de firmware em lote, onde
 * o operador sobe o arquivo na hora, sem sair da lista de equipamentos.
 * O modelo é obrigatório: sem ele o arquivo não é oferecido a nenhuma ONT, e é
 * ele que impede um firmware de outro modelo de chegar numa ONT.
 */
export function FirmwareUploadForm({ idPrefix, defaultProductClass = '', defaultOui = '', onUploaded, compact = false }: Props) {
  const { t } = useTranslation()
  const toast = useToast()
  const [arquivo, setArquivo] = useState<File | null>(null)
  const [oui, setOui] = useState(defaultOui)
  const [productClass, setProductClass] = useState(defaultProductClass)
  const [version, setVersion] = useState('')
  const [enviando, setEnviando] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const problemaArquivo = arquivo ? firmwareFileProblem(arquivo.size) : null
  const maximo = formatFileSize(FIRMWARE_MAX_BYTES) ?? ''

  const mensagemDeErro = (res: { code?: string; message?: string }, reserva: string) => {
    const tipo = firmwareErrorKind(res)
    if (tipo === 'tooLarge') return t('settings.firmware.tooLarge', { max: maximo })
    if (tipo === 'generic') return reserva
    return res.message || reserva
  }

  const limparFormulario = () => {
    setArquivo(null)
    setOui(defaultOui)
    setProductClass(defaultProductClass)
    setVersion('')
    if (inputRef.current) inputRef.current.value = ''
  }

  const enviar = async () => {
    if (!arquivo || problemaArquivo) return
    if (firmwareMetaProblem({ productClass })) {
      toast.error(t('settings.firmware.productClassRequired'))
      return
    }
    setEnviando(true)
    try {
      const res = await devicesAPI.uploadFirmware(arquivo, { oui, productClass, version })
      if (res.success && res.data) {
        toast.success(t('settings.firmware.uploaded', { name: res.data.id }))
        limparFormulario()
        onUploaded(res.data)
      } else {
        toast.error(mensagemDeErro(res, t('settings.firmware.uploadFailed')))
      }
    } catch {
      toast.error(t('settings.firmware.uploadFailed'))
    } finally {
      setEnviando(false)
    }
  }

  return (
    <div>
      <div>
        <label htmlFor={`${idPrefix}-file`} className="block text-sm font-medium mb-1">
          {t('settings.firmware.file')}
        </label>
        <input
          id={`${idPrefix}-file`}
          ref={inputRef}
          type="file"
          className="modern-input w-full"
          disabled={enviando}
          onChange={(e) => setArquivo(e.target.files?.[0] ?? null)}
        />
        <p className="field-hint">
          {arquivo && !problemaArquivo
            ? `${arquivo.name} · ${formatFileSize(arquivo.size) ?? ''}`
            : t('settings.firmware.maxSize', { max: maximo })}
        </p>
        {problemaArquivo && (
          <p className="mt-1 text-sm text-[hsl(var(--status-danger))]">
            {problemaArquivo === 'tooLarge'
              ? t('settings.firmware.tooLarge', { max: maximo })
              : t('settings.firmware.fileEmpty')}
          </p>
        )}
      </div>

      <div className={`mt-3 grid grid-cols-1 gap-4 ${compact ? '' : 'md:grid-cols-3'}`}>
        <div>
          <label htmlFor={`${idPrefix}-model`} className="block text-sm font-medium mb-1">
            {t('settings.firmware.productClass')}
          </label>
          <input
            id={`${idPrefix}-model`}
            value={productClass}
            onChange={(e) => setProductClass(e.target.value)}
            className="modern-input w-full font-mono"
            placeholder="F670L"
            maxLength={64}
            disabled={enviando}
            autoComplete="off"
            required
          />
          <p className="field-hint">{t('settings.firmware.productClassHint')}</p>
        </div>
        <div>
          <label htmlFor={`${idPrefix}-version`} className="block text-sm font-medium mb-1">
            {t('settings.firmware.version')}
          </label>
          <input
            id={`${idPrefix}-version`}
            value={version}
            onChange={(e) => setVersion(e.target.value)}
            className="modern-input w-full font-mono"
            placeholder="V9.0.10P1N8"
            maxLength={128}
            disabled={enviando}
            autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor={`${idPrefix}-oui`} className="block text-sm font-medium mb-1">
            {t('settings.firmware.oui')}
          </label>
          <input
            id={`${idPrefix}-oui`}
            value={oui}
            onChange={(e) => setOui(e.target.value)}
            className="modern-input w-full font-mono"
            placeholder="D8C678"
            maxLength={16}
            disabled={enviando}
            autoComplete="off"
          />
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="modern-button"
          disabled={enviando || !arquivo || problemaArquivo !== null || !productClass.trim()}
          onClick={() => void enviar()}
        >
          {enviando ? t('settings.firmware.uploading') : t('settings.firmware.upload')}
        </button>
        {enviando && <span className="text-sm text-muted-foreground">{t('settings.firmware.uploadingHint')}</span>}
      </div>
    </div>
  )
}
