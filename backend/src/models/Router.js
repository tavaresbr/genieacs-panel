import { tdb, tinsertReturningId } from '../config/database.js';

/**
 * Um roteador MikroTik do provedor. A senha da conta do painel na RB fica
 * cifrada na coluna e não sai do servidor: quem entrega a RB ao navegador passa
 * por `RouterService.publicRouter()`.
 */
class Router {
  static async list() {
    return tdb('routers').orderBy('name', 'asc');
  }

  static async find(id) {
    return (await tdb('routers').where({ id }).first()) || null;
  }

  static async create(row) {
    const id = await tinsertReturningId('routers', row);
    return Router.find(id);
  }

  static async update(id, patch) {
    await tdb('routers').where({ id }).update({ ...patch, updated_at: new Date() });
    return Router.find(id);
  }

  /** Alguma RB do provedor em escopo é alcançada pelo agente? */
  static async anyUsesAgent() {
    return Boolean(await tdb('routers').where({ transport: 'agent' }).first('id'));
  }

  static async remove(id) {
    return tdb('routers').where({ id }).del();
  }
}

export default Router;
