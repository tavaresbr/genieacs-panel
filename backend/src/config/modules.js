import { ROLES } from './permissions.js';

/**
 * O registro dos módulos do painel (Configurações > Módulos).
 *
 * Um módulo é um recurso que o provedor pode ligar e desligar. A lista é fixa
 * em código: o que existe é decidido pelo produto, e o provedor só escolhe o
 * que usa. Desligar esconde o item do menu e fecha as rotas do módulo (403
 * `module_disabled`), mas NÃO apaga dado nenhum — ligar de novo volta tudo
 * como estava. O padrão é tudo ligado, então quem já usa não perde nada.
 *
 * `feature` é a chave do add-on de recurso (`addons.feature`) que vende o módulo:
 * é por ela que o plano e a contratação avulsa o alcançam. Messenger e Telegram
 * vivem sob o mesmo add-on do WhatsApp (o atendimento é um só).
 *
 * `dependsOn` são os módulos que este precisa: desligar um deles pede
 * confirmação, porque os dependentes param junto.
 */
export const MODULES = Object.freeze([
  Object.freeze({
    code: 'whatsapp',
    feature: 'whatsapp',
    icon: 'chat',
    settingsTab: 'whatsapp',
    permission: 'whatsapp.read',
    dependsOn: Object.freeze([])
  }),
  Object.freeze({
    code: 'messenger',
    feature: 'whatsapp',
    icon: 'chat',
    settingsTab: 'messenger',
    permission: 'whatsapp.read',
    dependsOn: Object.freeze(['whatsapp'])
  }),
  Object.freeze({
    code: 'telegram',
    feature: 'whatsapp',
    icon: 'chat',
    settingsTab: 'telegram',
    permission: 'whatsapp.read',
    dependsOn: Object.freeze(['whatsapp'])
  }),
  Object.freeze({
    code: 'sgp',
    feature: 'sgp',
    icon: 'invoice',
    settingsTab: 'sgp',
    permission: 'settings.read',
    dependsOn: Object.freeze([])
  }),
  Object.freeze({
    code: 'asaas',
    feature: 'asaas',
    icon: 'invoice',
    settingsTab: 'asaas',
    permission: 'asaas.config',
    dependsOn: Object.freeze([])
  }),
  Object.freeze({
    code: 'teiah',
    feature: 'teiah',
    icon: 'document',
    settingsTab: 'teiah',
    permission: 'teiah.read',
    dependsOn: Object.freeze([])
  }),
  Object.freeze({
    code: 'focuschat',
    feature: 'focuschat',
    icon: 'chat',
    settingsTab: 'focuschat',
    permission: 'settings.write',
    dependsOn: Object.freeze([])
  }),
  Object.freeze({
    code: 'network-map',
    feature: 'network-map',
    icon: 'map',
    settingsTab: null,
    permission: 'map.read',
    dependsOn: Object.freeze([])
  }),
  Object.freeze({
    code: 'provisioning',
    feature: 'provisioning',
    icon: 'settings',
    settingsTab: 'provisioning',
    permission: 'provisioning.read',
    dependsOn: Object.freeze([])
  })
]);

/** Os módulos que dependem do mesmo add-on de recurso (`feature`). */
export function modulesForFeature(feature) {
  return MODULES.filter((m) => m.feature === feature).map((m) => m.code);
}

/**
 * O módulo "principal" de um recurso: o primeiro do registro que o usa. É o
 * que a porta do add-on consulta no plano quando a rota não diz de qual módulo
 * é (o bot, a IA, as campanhas): WhatsApp para o recurso `whatsapp`.
 */
export function primaryModuleOf(feature) {
  return MODULES.find((m) => m.feature === feature)?.code ?? null;
}

/** A chave em `settings` (por provedor) com os códigos DESLIGADOS, em JSON. */
export const DISABLED_SETTING_KEY = 'modules.disabled';

const BY_CODE = new Map(MODULES.map((m) => [m.code, m]));

export function findModule(code) {
  return BY_CODE.get(String(code ?? '')) ?? null;
}

/** O texto guardado → conjunto de códigos desligados, tolerante a lixo e a código que já não existe. */
export function parseDisabled(raw) {
  if (!raw) return new Set();
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return new Set();
    return new Set(list.map(String).filter((code) => BY_CODE.has(code)));
  } catch {
    return new Set();
  }
}

/**
 * Os módulos que ficam parados se `code` for desligado: os que dependem dele,
 * direta ou indiretamente, e que hoje estão ligados.
 */
export function dependentsOf(code, disabled = new Set()) {
  const achados = new Set();
  const visitar = (alvo) => {
    for (const modulo of MODULES) {
      if (modulo.dependsOn.includes(alvo) && !achados.has(modulo.code) && !disabled.has(modulo.code)) {
        achados.add(modulo.code);
        visitar(modulo.code);
      }
    }
  };
  visitar(code);
  return [...achados];
}

/** Ligado de fato: não está desligado, e tudo de que depende também está ligado. */
export function isEnabled(code, disabled) {
  const modulo = findModule(code);
  if (!modulo) return true;
  if (disabled.has(code)) return false;
  return modulo.dependsOn.every((dep) => isEnabled(dep, disabled));
}

// ── Quem pode usar cada módulo (camada 3) e o "Meu menu" (camada 4) ─────────

/** A chave em `settings` (por provedor) com as regras de acesso, em JSON. */
export const ACCESS_SETTING_KEY = 'modules.access';

/** A chave em `settings` com o que UMA pessoa escondeu do próprio menu. */
export function hiddenSettingKey(userId) {
  return `modules.hidden.${Number(userId)}`;
}

/** Os perfis que o administrador pode marcar ou desmarcar (o proprietário sempre passa). */
export const ACCESS_ROLES = Object.freeze(ROLES.filter((role) => role !== 'owner'));

const uniqueIds = (list) => [...new Set((Array.isArray(list) ? list : [])
  .map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);

/**
 * Uma regra como se guarda: só perfis conhecidos, só ids inteiros, sem
 * repetição. `null` quando é igual ao padrão (todos os perfis, nenhuma
 * exceção) — aí a entrada nem precisa existir.
 */
export function normalizeAccessRule(rule) {
  const roles = ACCESS_ROLES.filter((role) => (rule?.roles ?? ACCESS_ROLES).includes(role));
  const deny = uniqueIds(rule?.deny);
  const allow = uniqueIds(rule?.allow).filter((id) => !deny.includes(id));
  if (roles.length === ACCESS_ROLES.length && !allow.length && !deny.length) return null;
  return { roles, allow, deny };
}

/** O texto guardado → `{ [code]: regra }`, tolerante a lixo e a módulo que já não existe. */
export function parseAccess(raw) {
  if (!raw) return {};
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    const saida = {};
    for (const [code, rule] of Object.entries(data)) {
      if (!BY_CODE.has(code)) continue;
      const limpa = normalizeAccessRule(rule);
      if (limpa) saida[code] = limpa;
    }
    return saida;
  } catch {
    return {};
  }
}

/** O texto guardado em `modules.hidden.<id>` → códigos conhecidos. */
export function parseHidden(raw) {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? [...new Set(list.map(String).filter((code) => BY_CODE.has(code)))] : [];
  } catch {
    return [];
  }
}

/**
 * Se a pessoa pode usar o módulo. O proprietário sempre pode; sem regra, todos
 * podem (o padrão de hoje); `deny` da pessoa bloqueia e `allow` libera; senão
 * vale o perfil dela.
 */
export function canUseModule(rule, { userId, role }) {
  if (role === 'owner') return true;
  if (!rule) return true;
  const id = Number(userId);
  if (rule.deny?.includes(id)) return false;
  if (rule.allow?.includes(id)) return true;
  return (rule.roles ?? ACCESS_ROLES).includes(role);
}
