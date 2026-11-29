import Setting from '../models/Setting.js';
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

  /** O que a tela mostra: cada módulo com o interruptor do provedor e o estado de fato. */
  static async list() {
    const desligados = await ModuleService.disabledSet();
    return MODULES.map((modulo) => ({
      code: modulo.code,
      icon: modulo.icon,
      settingsTab: modulo.settingsTab,
      permission: modulo.permission,
      dependsOn: [...modulo.dependsOn],
      switchedOn: !desligados.has(modulo.code),
      enabled: isEnabled(modulo.code, desligados),
      source: 'included'
    }));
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
