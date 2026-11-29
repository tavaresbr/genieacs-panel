import Setting from '../models/Setting.js';
import Plan from '../models/Plan.js';
import PlanModule from '../models/PlanModule.js';
import AddonService from './addonService.js';
import SubscriptionService from './subscriptionService.js';
import { TenantCache } from '../config/tenantCache.js';
import { TranslatableError } from '../i18n/index.js';
import {
  DISABLED_SETTING_KEY, MODULES, dependentsOf, findModule, isEnabled, parseDisabled
} from '../config/modules.js';

/**
 * Ligar e desligar módulos (Configurações > Módulos).
 *
 * O estado é a lista de códigos DESLIGADOS na tabela `settings` do provedor:
 * sem linha, tudo está ligado. Guardado quinze segundos por provedor (como o
 * direito dos add-ons); quem muda a lista chama `invalidate`.
 */
const cache = new TenantCache(15_000);

export class ModuleError extends TranslatableError {
  constructor(key, { code, status, vars = null, detail = null } = {}) {
    super(key, vars, { code, status });
    this.name = 'ModuleError';
    this.detail = detail;
  }
}

class ModuleService {
  static async disabledSet() {
    const guardado = cache.get();
    if (guardado) return guardado;
    return cache.set(parseDisabled(await Setting.getByKey(DISABLED_SETTING_KEY)));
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
  static async overview() {
    const desligados = await ModuleService.disabledSet();
    const { subscription } = await SubscriptionService.current();
    const plan = subscription?.plan_id ? await Plan.findById(subscription.plan_id) : null;
    const doPlano = new Set(subscription?.plan_id ? await PlanModule.listForPlan(subscription.plan_id) : []);
    const vitrine = await AddonService.listForTenant();
    const modules = [];
    for (const modulo of MODULES) {
      const portas = await AddonService.gatesFor(modulo.feature);
      const trava = portas.length ? await AddonService.refusalFor(modulo.feature) : null;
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
    const desligados = new Set(await ModuleService.disabledSet());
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
