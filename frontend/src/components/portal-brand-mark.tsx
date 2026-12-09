import { BrandMark } from '@/components/brand-mark'
import type { PortalBrand } from '@/lib/portal-brand'

/**
 * A marca no topo do portal: a logo do provedor; sem ela, a inicial do nome na
 * cor dele; sem nenhum dos dois, a marca do sistema como sempre foi.
 */
export function PortalBrandMark({ brand, className = 'h-10 w-10', fallbackTitle }: {
  brand: PortalBrand
  className?: string
  fallbackTitle: string
}) {
  if (brand.logoUrl) {
    return <img src={brand.logoUrl} className={`${className} object-contain`} alt={brand.name ?? fallbackTitle} decoding="async" />
  }
  if (brand.name) {
    return (
      <span
        className={`${className} inline-grid place-items-center rounded-xl bg-primary text-lg font-extrabold text-primary-foreground`}
        role="img"
        aria-label={brand.name}
      >
        {brand.name.trim().charAt(0).toUpperCase()}
      </span>
    )
  }
  return <BrandMark className={className} title={fallbackTitle} />
}
