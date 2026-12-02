import React from 'react'

/**
 * Os ícones dos filtros da lista de conversas. Desenhos próprios (traço de
 * 1,8, cantos arredondados) e uma cor por filtro: a cor vem da classe
 * `filter-tone-*` do botão (ver `globals.css`), nunca daqui, para o claro e o
 * escuro cada um usar o tom certo.
 */
export type InboxFilterIconName = 'inbox-chat' | 'inbox-mail' | 'inbox-group' | 'inbox-bell' | 'inbox-done' | 'inbox-all'

const PATHS: Record<InboxFilterIconName, React.ReactNode> = {
  'inbox-chat': (
    <>
      <path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" />
      <path d="M8 10h8M8 13h5" />
    </>
  ),
  'inbox-mail': (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="m3.5 7.5 8.5 6 8.5-6" />
    </>
  ),
  'inbox-group': (
    <>
      <circle cx="9" cy="8.5" r="3" />
      <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
      <circle cx="17" cy="9.5" r="2.4" />
      <path d="M16 14.2a4.6 4.6 0 0 1 5 4.3" />
    </>
  ),
  'inbox-bell': (
    <>
      <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.8 1.8H4.2z" />
      <path d="M10 20.5a2 2 0 0 0 4 0" />
    </>
  ),
  'inbox-done': (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m7.8 12.4 2.9 2.9 5.5-6" />
    </>
  ),
  'inbox-all': (
    <>
      <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
      <path d="M7.5 9h9M7.5 12.5h9M7.5 16h5" />
    </>
  )
}

export function InboxFilterIcon({ name, size = 18 }: { name: InboxFilterIconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  )
}
