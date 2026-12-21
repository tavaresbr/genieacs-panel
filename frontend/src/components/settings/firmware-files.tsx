import { useCallback, useEffect, useState } from 'react'
import { devicesAPI, type DeviceFirmwareCatalog } from '@/lib/api'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { FIRMWARE_MAX_BYTES, firmwareErrorKind, formatFileSize } from '@/lib/firmware'
import { FirmwareUploadForm } from '@/components/firmware-upload-form'
import { confirmDialog } from '@/components/ui/confirm-dialog'

/**
 * Os firmwares do GenieACS, nas Configurações do provedor: a lista, o envio de
 * um arquivo novo e o apagar.
 *
 * Antes daqui o provedor subia o arquivo pela interface do GenieACS — que, no
 * ACS compartilhado da SaaS, ele nem enxerga. O envio passa pelo painel, e no
 * ACS compartilhado o servidor põe o prefixo `<tag>--` no nome sozinho: é o
 * prefixo que faz o arquivo ser deste provedor e de nenhum outro.
 *
 * A lista é a mesma do firmware em lote (`listFirmwareCatalog`): só os
 * arquivos que dizem o modelo. Os que não dizem são contados, para o provedor
 * saber que existem.
 *
 * Quem monta o cartão é a página, com `devices.maintain` — a mesma permissão
 * de mandar o firmware para a ONT.
 */
export function FirmwareFilesCard() {
  const { t, formatDateTime } = useTranslation()
  const toast = useToast()
  const [catalogo, setCatalogo] = useState<DeviceFirmwareCatalog | null>(null)
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState<string | null>(null)
  const [apagando, setApagando] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    setCarregando(true)
    setErro(null)
    try {
      const res = await devicesAPI.listFirmwareCatalog()
      if (res.success && res.data) setCatalogo(res.data)
      else setErro(res.message || t('settings.firmware.loadFailed'))
    } catch {
      setErro(t('settings.firmware.loadFailed'))
    } finally {
      setCarregando(false)
    }
  }, [t])

  useEffect(() => {
    void carregar()
  }, [carregar])

  const maximo = formatFileSize(FIRMWARE_MAX_BYTES) ?? ''

  const mensagemDeErro = (res: { code?: string; message?: string }, reserva: string) => {
    const tipo = firmwareErrorKind(res)
    if (tipo === 'tooLarge') return t('settings.firmware.tooLarge', { max: maximo })
    if (tipo === 'generic') return reserva
    return res.message || reserva
  }

  const apagar = async (nome: string) => {
    if (!await confirmDialog(t('settings.firmware.deleteConfirm', { name: nome }), { danger: true })) return
    setApagando(nome)
    try {
      const res = await devicesAPI.deleteFirmware(nome)
      if (res.success) {
        toast.success(t('settings.firmware.deleted', { name: nome }))
        setCatalogo((atual) => (atual ? { ...atual, files: atual.files.filter((f) => f.id !== nome) } : atual))
      } else {
        toast.error(mensagemDeErro(res, t('settings.firmware.deleteFailed')))
      }
    } catch {
      toast.error(t('settings.firmware.deleteFailed'))
    } finally {
      setApagando(null)
    }
  }

  return (
    <div className="modern-card max-w-3xl p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="section-heading">{t('settings.firmware.title')}</h2>
          <p className="section-description">{t('settings.firmware.description')}</p>
        </div>
        <button
          type="button"
          className="modern-button-secondary shrink-0"
          onClick={() => void carregar()}
          disabled={carregando}
        >
          <Icon name="refresh" size={17} />
          {t('settings.firmware.refresh')}
        </button>
      </div>

      <div className="mt-4 space-y-2 text-sm">
        {carregando && !catalogo && <p className="text-muted-foreground">{t('settings.firmware.loading')}</p>}
        {!carregando && erro && <p className="text-[hsl(var(--status-danger))]">{erro}</p>}
        {catalogo && catalogo.files.length === 0 && !erro && (
          <p className="text-muted-foreground">{t('settings.firmware.empty')}</p>
        )}
        {catalogo && catalogo.files.length > 0 && (
          <ul className="space-y-2">
            {catalogo.files.map((file) => {
              const detalhes = [
                file.productClass ? `${t('settings.firmware.productClass')}: ${file.productClass}` : null,
                file.oui ? `OUI: ${file.oui}` : null,
                formatFileSize(file.size),
                file.uploadedAt ? t('detail.firmware.uploadedAt', { when: formatDateTime(file.uploadedAt) }) : null
              ].filter(Boolean)
              return (
                // No celular o Excluir desce: ao lado, o nome do arquivo ficava espremido.
                <li key={file.id} className="flex flex-col items-start gap-3 rounded-lg border border-border p-3 sm:flex-row">
                  <span className="min-w-0 self-stretch sm:flex-1 sm:self-auto">
                    <span className="block font-medium text-foreground">
                      {file.version || t('detail.firmware.noVersion')}
                    </span>
                    <span className="block break-all font-mono text-xs text-muted-foreground">{file.id}</span>
                    <span className="block text-xs text-muted-foreground wrap-anywhere">{detalhes.join(' · ')}</span>
                  </span>
                  <button
                    type="button"
                    className="modern-button-secondary shrink-0"
                    disabled={apagando !== null}
                    onClick={() => void apagar(file.id)}
                    aria-label={t('settings.firmware.deleteAria', { name: file.id })}
                  >
                    <Icon name="trash" size={16} />
                    {apagando === file.id ? t('settings.firmware.deleting') : t('common.delete')}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {catalogo && catalogo.unclassified > 0 && (
          <p className="field-hint">{t('settings.firmware.unclassified', { count: String(catalogo.unclassified) })}</p>
        )}
      </div>

      <div className="mt-5 border-t border-border pt-4">
        <h3 className="font-semibold text-foreground">{t('settings.firmware.uploadTitle')}</h3>
        <p className="field-hint flex items-start gap-2">
          <Icon name="info" size={14} className="mt-0.5 shrink-0" />
          {t('settings.firmware.sharedHint')}
        </p>

        <div className="mt-3">
          <FirmwareUploadForm idPrefix="firmware-upload" onUploaded={() => void carregar()} />
        </div>
      </div>
    </div>
  )
}
