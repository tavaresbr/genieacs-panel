# Redesenho do TR69 Controle — Fase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (executado inline nesta sessão).

**Goal:** Aplicar à interface real a identidade aprovada em `design-proposal/` (tema claro cobalto/tinta, fontes Bricolage + Instrument Sans, menu em 4 grupos, busca global Ctrl K, régua de sinal dBm).

**Architecture:** O app já é tokenizado (variáveis HSL em `globals.css`, componentes Tailwind v4). A Fase 1 troca os tokens e as fontes (efeito em todas as telas, inclusive login, vitrine e portal), reagrupa o menu sobre `MENU_SCREENS`, e acrescenta dois componentes novos e testados: `SignalMeter` e `CommandSearch`. Nenhuma rota, permissão ou API muda.

**Tech Stack:** React 19, react-router 8, Tailwind 4, vitest, `@fontsource-variable/*`.

**Spec:** `design-proposal/PROPOSTA.md` e `design-proposal/telas/*.png` (aprovados pelo usuário).

## Global Constraints
- Cores: tinta `#0B1D2C`, cobalto `#2447E8`, névoa `#EDF1F5`; estado: verde `#119A68`, laranja `#E8820C`, vermelho `#D93049`.
- Limiares de sinal vêm só de `lib/rx-signal.ts` (−22/−25/−27 dBm). Não duplicar.
- Toda string nova entra nas 13 locales (`Dictionary` é `Record<TranslationKey,string>`).
- Sem mudança de rotas, permissões, API ou backend nesta fase.

## Review Focus
- Operador sem `whatsapp.read` não pode ver o item no grupo "Atender" nem na busca (a busca reusa `visibleMenuScreens`).
- Leitura sem sinal (`null`, `''`, `"abc"`) mostra "sem leitura", nunca régua cheia.
- `Ctrl K` não pode abrir a busca enquanto se digita em outro campo com a mesma tecla sem modificador.
- Menu recolhido (ícones) continua legível com cabeçalhos de grupo.

## Tasks
1. **Tokens + fontes + marca** — `styles/globals.css`, `components/brand-mark.tsx`, `public/icon.svg`, `index.html`/`portal.html` (`theme-color`). Verificação: `npm run typecheck && npm run build`.
2. **Menu em 4 grupos** — `lib/screens.ts` (`navGroup` em `MenuScreen`, `groupMenuScreens()`), `components/sidebar.tsx`, locales (`sidebar.group.*`). Teste: `test/screens.test.ts` (agrupamento preserva itens, ordem e filtros).
3. **SignalMeter** — `components/ui/signal-meter.tsx` (`SignalMeter({ value })`), usado em `pages/devices.tsx`. Teste: `test/signal-meter.test.ts` (posição 0–100 e banda).
4. **CommandSearch** — `lib/command-search.ts` (`searchCommands(query, screens, t)`), `components/command-search.tsx`, montado no `Sidebar`. Teste: `test/command-search.test.ts`.
5. **Verificação final** — `npm run lint && npm run typecheck && npm test && npm run build`; capturar telas reais com Playwright e comparar com as propostas.

## Fora da Fase 1 (próximas fases, como em PROPOSTA.md)
Tapete de ONTs e faixa "problemas agora" na Operação (precisa de `GET /api/overview/problems`), detalhe com tendência de 30 dias, Configuração em 5 grupos, wizard de primeiro acesso, redesenho estrutural da vitrine.
