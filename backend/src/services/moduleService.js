import Setting from '../models/Setting.js';
import Plan from '../models/Plan.js';
import PlanModule from '../models/PlanModule.js';
import AddonService from './addonService.js';
import SubscriptionService from './subscriptionService.js';
import { TenantCache } from '../config/tenantCache.js';
import { TranslatableError } from '../i18n/index.js';
import TenantUser from '../models/TenantUser.js';
import { currentTenantId } from '../config/tenantContext.js';
import { normalizeRole } from '../config/permissions.js';
import {
  ACCESS_ROLES, ACCESS_SETTING_KEY, DISABLED_SETTING_KEY, MODULES, canUseModule, dependentsOf, findModule,
  hiddenSettingKey, isEnabled, normalizeAccessRule, parseAccess, parseDisabled, parseHidden
} from '../config/modules.js';

/**
 * Ligar e desligar módulos (Configurações > Módulos).
 *
 * O estado é a lista de códigos DESLIGADOS na tabela `settings` do provedor:
 * sem linha, tudo está ligado. Guardado quinze segundos por provedor (como o
 * direito dos add-ons); quem muda a lista chama `invalidate`.
 */
const cache = new TenantCache(15_000);
const accessCache = new TenantCache(15_000);

export class ModuleError extends TranslatableError {
  constructor(key, { code, status, vars = null, detail = null } = {}) {
    super(key, vars, { code, status });
    this.name = 'ModuleError';
    this.detail = detail;
  }
}

/** A regra sem as pessoas que já não são da equipe (`null` quando não há regra). */
function pruneAccess(rule, memberIds) {
  if (!rule) return null;
  if (!memberIds) return rule;
  return {
    ...rule,
    allow: rule.allow.filter((id) => memberIds.has(id)),
    deny: rule.deny.filter((id) => memberIds.has(id))
  };
}

class ModuleService {
  static async disabledSet() {
    const guardado = cache.get();
    if (guardado) return guardado;
    return cache.set(parseDisabled(await Setting.getByKey(DISABLED_SETTING_KEY)));
  }

  /** As regras de "quem pode usar" do provedor: `{ [code]: { roles, allow, deny } }`. */
  static async accessRules() {
    const guardado = accessCache.get();
    if (guardado) return guardado;
    return accessCache.set(parseAccess(await Setting.getByKey(ACCESS_SETTING_KEY)));
  }

  /** Se a sessão pode usar o módulo (a do console passa sempre). */
  static async userAllowed(code, user) {
    if (user?.platform) return true;
    return canUseModule((await ModuleService.accessRules())[code], { userId: user?.userId, role: normalizeRole(user?.role) });
  }

  /** O que a pessoa escondeu do próprio menu. */
  static async hiddenFor(userId) {
    return parseHidden(await Setting.getByKey(hiddenSettingKey(userId)));
  }

  /** Troca o que a pessoa esconde do próprio menu; códigos desconhecidos são ignorados. */
  static async setHidden(userId, codes) {
    const limpos = parseHidden(JSON.stringify(Array.isArray(codes) ? codes : []));
    await Setting.upsert(hiddenSettingKey(userId), JSON.stringify(limpos));
    return limpos;
  }

  /**
   * Troca a regra de "quem pode usar" de um módulo. Perfil desconhecido e
   * pessoa que não é do provedor são recusados; a pessoa não pode estar em
   * `allow` e `deny` ao mesmo tempo.
   *
   * @returns {Promise<{ module: object, rule: object|null, before: object|null }>}
   */
  static async setAccess(code, { roles, allow, deny }) {
    const modulo = findModule(code);
    if (!modulo) throw new ModuleError('modules.notFound', { code: 'module_not_found', status: 404 });
    const listaRoles = Array.isArray(roles) ? roles.map(String) : [];
    if (listaRoles.some((role) => !ACCESS_ROLES.includes(role))) {
      throw new ModuleError('modules.invalidRole', { code: 'invalid_role', status: 400 });
    }
    const pedidoAllow = Array.isArray(allow) ? allow.map(Number) : [];
    const pedidoDeny = Array.isArray(deny) ? deny.map(Number) : [];
    if (pedidoAllow.some((id) => pedidoDeny.includes(id))) {
      throw new ModuleError('modules.accessConflict', { code: 'access_conflict', status: 400 });
    }
    const membros = new Set((await TenantUser.listForTenant(currentTenantId())).map((m) => Number(m.id)));
    // Lê do banco, e não do cache: a troca parte do que está gravado agora.
    const regras = { ...parseAccess(await Setting.getByKey(ACCESS_SETTING_KEY)) };
    const antes = regras[code] ?? null;
    // Quem já estava na regra e saiu da equipe é descartado em silêncio: sem isso
    // a regra do módulo nunca mais poderia ser salva. Um id que NUNCA esteve na
    // regra e não é da equipe continua sendo recusado.
    const jaNaRegra = new Set([...(antes?.allow ?? []), ...(antes?.deny ?? [])]);
    const sairam = (id) => !membros.has(id) && jaNaRegra.has(id);
    if ([...pedidoAllow, ...pedidoDeny].some((id) => !membros.has(id) && !jaNaRegra.has(id))) {
      throw new ModuleError('modules.invalidMember', { code: 'invalid_member', status: 400 });
    }
    const regra = normalizeAccessRule({
      roles: listaRoles,
      allow: pedidoAllow.filter((id) => !sairam(id)),
      deny: pedidoDeny.filter((id) => !sairam(id))
    });
    if (regra) regras[code] = regra;
    else delete regras[code];
    await Setting.upsert(ACCESS_SETTING_KEY, JSON.stringify(regras));
    accessCache.invalidate();
    return { module: modulo, rule: regra, before: antes };
  }

  /**
   * A pessoa saiu da equipe: some o que ela escondeu do próprio menu e ela sai
   * das exceções de "quem pode usar". Chamado de dentro do escopo do provedor.
   */
  static async forgetUser(userId) {
    const id = Number(userId);
    await Setting.delete(hiddenSettingKey(id));
    const regras = parseAccess(await Setting.getByKey(ACCESS_SETTING_KEY));
    let mudou = false;
    for (const [code, regra] of Object.entries(regras)) {
      if (!regra.allow.includes(id) && !regra.deny.includes(id)) continue;
      mudou = true;
      const limpa = normalizeAccessRule({
        roles: regra.roles,
        allow: regra.allow.filter((x) => x !== id),
        deny: regra.deny.filter((x) => x !== id)
      });
      if (limpa) regras[code] = limpa;
      else delete regras[code];
    }
    if (mudou) {
      await Setting.upsert(ACCESS_SETTING_KEY, JSON.stringify(regras));
      accessCache.invalidate();
    }
  }

  /** O módulo está ligado para ESTE provedor (a dependência conta). */
  static async isEnabled(code) {
    return isEnabled(code, await ModuleService.disabledSet());
  }

  /**
   * O que a tela mostra: cada módulo com o interruptor do provedor, a origem do
   * acesso e o estado de fato.
   *
   * `source`: `included` (no plano, ou o recurso não exige add-on), `addon`
   * (contratado avulso), `free` (liberado pelo console) ou `locked` (o recurso
   * exige add-on, o plano não o inclui e o provedor não o tem). Um módulo
   * `locked` nunca está `enabled`, mesmo com o interruptor ligado.
   */
  static async list() {
    return (await ModuleService.overview()).modules;
  }

  /** A lista mais o que a tela diz em cima: o plano e o que os módulos avulsos somam. */
  static async overview({ user = null, includeAccess = false } = {}) {
    const desligados = await ModuleService.disabledSet();
    const regras = await ModuleService.accessRules();
    // A regra mostrada ao administrador não lista quem já saiu da equipe.
    const membrosIds = includeAccess
      ? new Set((await TenantUser.listForTenant(currentTenantId())).map((m) => Number(m.id)))
      : null;
    const escondidos = user?.userId && !user.platform ? new Set(await ModuleService.hiddenFor(user.userId)) : new Set();
    const { subscription } = await SubscriptionService.current();
    const plan = subscription?.plan_id ? await Plan.findById(subscription.plan_id) : null;
    const doPlano = new Set(subscription?.plan_id ? await PlanModule.listForPlan(subscription.plan_id) : []);
    const vitrine = await AddonService.listForTenant({ finalize: false });
    const modules = [];
    for (const modulo of MODULES) {
      const portas = await AddonService.gatesFor(modulo.feature);
      const trava = portas.length ? await AddonService.refusalFor(modulo.feature, { module: modulo.code }) : null;
      const addon = vitrine.addons.find((a) => a.kind === 'feature' && a.feature === modulo.feature) ?? null;
      const linha = addon?.subscription?.live ? addon.subscription : null;
      let source = 'included';
      if (!doPlano.has(modulo.code)) {
        if (trava) source = 'locked';
        else if (linha) source = linha.free ? 'free' : 'addon';
      }
      modules.push({
        code: modulo.code,
        icon: modulo.icon,
        settingsTab: modulo.settingsTab,
        permission: modulo.permission,
        dependsOn: [...modulo.dependsOn],
        switchedOn: !desligados.has(modulo.code),
        enabled: !trava && isEnabled(modulo.code, desligados),
        locked: Boolean(trava),
        // Camada 3: a pessoa que pergunta pode usar? (sem pessoa, o padrão é sim.)
        allowed: user ? Boolean(user.platform) || canUseModule(regras[modulo.code], { userId: user.userId, role: normalizeRole(user.role) }) : true,
        // Camada 4: o que ela escondeu do próprio menu.
        hidden: escondidos.has(modulo.code),
        ...(includeAccess ? { access: pruneAccess(regras[modulo.code], membrosIds) } : {}),
        source,
        addon: addon ? {
          code: addon.code,
          name: addon.name,
          currency: addon.currency,
          cycleCents: addon.cycleCents,
          available: addon.available,
          proration: addon.proration,
          subscription: addon.subscription
            ? { free: addon.subscription.free, cancelAt: addon.subscription.cancelAt }
            : null
        } : null
      });
    }
    // Um add-on que vende vários módulos (WhatsApp, Messenger, Telegram) cobra uma vez só.
    return {
      modules,
      plan: plan ? { name: plan.name } : null,
      billingCycle: vitrine.billingCycle,
      addonsCents: modules.some((m) => m.source === 'addon')
        ? [...new Map(modules.filter((m) => m.source === 'addon' && m.addon).map((m) => [m.addon.code, m.addon.cycleCents])).values()]
          .reduce((a, b) => a + b, 0)
        : 0
    };
  }

  /**
   * Liga ou desliga. Desligar um módulo de que outros dependem exige `force`;
   * sem ele a resposta é 409 `has_dependents` com a lista. Ligar um módulo
   * cuja dependência está desligada é recusado.
   *
   * @returns {Promise<{ module: object, changed: boolean, stopped: string[] }>}
   */
  static async setEnabled(code, enabled, { force = false } = {}) {
    const modulo = findModule(code);
    if (!modulo) throw new ModuleError('modules.notFound', { code: 'module_not_found', status: 404 });
    // Lê do banco, e não do cache: a troca parte do que está gravado agora.
    const desligados = new Set(parseDisabled(await Setting.getByKey(DISABLED_SETTING_KEY)));
    const jaLigado = !desligados.has(code);
    if (enabled && (await ModuleService.list()).find((m) => m.code === code)?.locked) {
      throw new ModuleError('modules.locked', { code: 'module_locked', status: 409 });
    }
    if (enabled === jaLigado) {
      return { module: modulo, changed: false, stopped: [] };
    }
    let paradas = [];
    if (enabled) {
      const faltando = modulo.dependsOn.filter((dep) => !isEnabled(dep, desligados));
      if (faltando.length) {
        throw new ModuleError('modules.dependencyOff', {
          code: 'dependency_off', status: 409, detail: { dependencies: faltando }
        });
      }
      desligados.delete(code);
    } else {
      paradas = dependentsOf(code, desligados);
      if (paradas.length && !force) {
        throw new ModuleError('modules.hasDependents', {
          code: 'has_dependents', status: 409, detail: { dependents: paradas }
        });
      }
      desligados.add(code);
    }
    await Setting.upsert(DISABLED_SETTING_KEY, JSON.stringify([...desligados].sort()));
    cache.invalidate();
    return { module: modulo, changed: true, stopped: paradas };
  }

  /** Para o teste: esquece o que está em cache do provedor atual. */
  static invalidate() {
    cache.invalidate();
  }
}

export default ModuleService;
