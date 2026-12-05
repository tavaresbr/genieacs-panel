import ModuleService from '../services/moduleService.js';
import { authenticateToken } from './auth.js';
import { hasTenantContext } from '../config/tenantContext.js';
import { IS_SAAS } from '../config/edition.js';

/**
 * A porta dos módulos: `requireModule('whatsapp')` na frente de um grupo de
 * rotas recusa com 403 `module_disabled` o provedor que desligou o módulo.
 *
 * Como `requireAddon`, montada num prefixo ela roda antes da autenticação de
 * cada rota. Com o módulo desligado ela autentica primeiro (quem não tem
 * sessão ouve o 401 de sempre, e o estado do módulo nunca vira resposta a um
 * anônimo). Com o módulo ligado — o padrão — é um `next()` sem custo.
 * A sessão do console passa sempre.
 *
 * `except` são os caminhos (relativos ao ponto de montagem) que continuam
 * abertos, para prefixos que misturam recursos.
 */
export function requireModule(code, { except = [] } = {}) {
  const livres = except.map((caminho) => String(caminho).replace(/\/+$/, ''));
  const livre = (caminho) => livres.some((base) => caminho === base || caminho.startsWith(`${base}/`));
  return async (req, res, next) => {
    try {
      if (livres.length && livre(String(req.path || ''))) return next();
      // Sem provedor no escopo (host da plataforma) não há módulo a conferir.
      if (!hasTenantContext()) return next();
      // Na SaaS, quando o host NÃO nomeia provedor (endereço único, sem
      // domínio-base), o escopo aberto pelo resolvedor é o do primeiro provedor
      // da tabela, e não o de quem está chamando. Estado de módulo e regras lidos
      // ali valeriam para o provedor errado, então nada é lido antes da
      // autenticação: o `authenticateToken` reabre o escopo da SESSÃO e é dentro
      // dele que se confere. Onde o host nomeia o provedor (subdomínio) ou há um
      // provedor só (self-hosted), o escopo já é o certo e o caminho barato vale.
      const escopoDaSessao = IS_SAAS && req.hostTenantId == null;
      const conferir = async () => {
        try {
          if (req.user?.platform) return next();
          const ligado = await ModuleService.isEnabled(code);
          if (ligado && !(await ModuleService.accessRules())[code]) return next();
          if (!ligado) {
            return res.status(403).json({
              success: false,
              code: 'module_disabled',
              message: req.t ? req.t('modules.disabled') : 'module_disabled',
              module: code
            });
          }
          if (await ModuleService.userAllowed(code, req.user)) return next();
          return res.status(403).json({
            success: false,
            code: 'module_forbidden',
            message: req.t ? req.t('modules.forbidden') : 'module_forbidden',
            module: code
          });
        } catch (error) {
          return next(error);
        }
      };
      if (!escopoDaSessao) {
        // Ligado e sem regra de "quem pode usar" (o padrão): passa sem custo.
        const ligado = await ModuleService.isEnabled(code);
        if (ligado && !(await ModuleService.accessRules())[code]) return next();
      }
      if (req.user) return conferir();
      return authenticateToken(req, res, (erro) => (erro ? next(erro) : conferir()));
    } catch (error) {
      return next(error);
    }
  };
}

export default requireModule;
