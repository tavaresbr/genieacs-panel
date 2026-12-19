import { tdb, tinsertReturningId, isUniqueViolation } from '../config/database.js';
import { TranslatableError, translate } from '../i18n/index.js';
import { DEFAULT_LOCALE } from '../i18n/config.js';
import TenantUser from '../models/TenantUser.js';
import AuditLog from '../models/AuditLog.js';
import { currentTenantId } from '../config/tenantContext.js';
import { mailTransport, mailConfigured } from './mail/index.js';
import { REPORT_RUNNERS } from './reports/registry.js';
import { toCsvWith } from '../utils/csv.js';
import { hojeNoFuso } from '../utils/wa/waCobranca.js';

export const FREQUENCIES = Object.freeze(['weekly', 'monthly']);
/** Quantos agendamentos um provedor pode ter: e-mail em demasia vira ruído, e a conta é por provedor. */
export const MAX_SCHEDULES = 10;
/** Quem pode receber: o papel de quem já enxerga os relatórios no painel (`reports.read`). */
const RECIPIENT_ROLES = ['owner', 'admin'];
/** Uma tentativa por dia civil basta; este piso evita duas passadas concorrentes enviarem duas vezes. */
const CLAIM_GUARD_MS = 20 * 3_600_000;
/** "Enviar agora" repetido dentro deste prazo é o mesmo clique duas vezes, e não um segundo pedido. */
const MANUAL_GUARD_MS = 2 * 60_000;
/**
 * Falhas que não se resolvem sozinhas: o destinatário saiu da equipe, perdeu o
 * papel, ou o relatório passou do teto de linhas. E-mail ainda não verificado
 * (`unverified`) NÃO desliga: só não envia, e volta a enviar sozinho assim que
 * a pessoa confirma o endereço. Tentar de novo toda semana só repete a falha em silêncio, então o
 * agendamento é desligado e o motivo fica em `last_status` (a tela mostra).
 * SMTP fora do ar ou ACS lento NÃO entram aqui: esses passam sozinhos.
 */
export const DISABLING_STATUSES = Object.freeze(['recipient_gone', 'too_large']);

const asIso = (v) => (v ? new Date(v).toISOString() : null);
const view = (r) => ({
  id: r.id,
  report: r.report,
  frequency: r.frequency,
  recipient: r.recipient,
  enabled: Boolean(r.enabled),
  lastSentAt: asIso(r.last_sent_at),
  lastStatus: r.last_status ?? null
});

/** O id da URL como inteiro positivo; qualquer outra coisa é "não existe" (404), sem chegar ao banco. */
export function scheduleId(raw) {
  const text = String(raw ?? '');
  const n = Number(text);
  if (!/^\d{1,9}$/.test(text) || !Number.isSafeInteger(n) || n < 1) {
    throw new TranslatableError('reports.schedule.notFound', null, { status: 404, code: 'schedule_not_found' });
  }
  return n;
}

/**
 * Relatórios mandados por e-mail em dia certo: toda segunda (`weekly`) ou todo
 * dia 1 (`monthly`), no dia civil de São Paulo, como o provedor conta.
 *
 * Três decisões, todas por causa de quem recebe:
 *
 * - **Só e-mail da equipe.** A planilha traz dado de assinante; mandá-la para
 *   um endereço digitado seria um canal de saída para qualquer um com acesso à
 *   tela. O destino tem que ser o e-mail de um dono ou administrador DESTE
 *   provedor, conferido no cadastro e de novo a cada envio (quem saiu da
 *   equipe deixa de receber, sem ninguém lembrar de apagar o agendamento).
 * - **Os padrões de cada relatório.** O e-mail leva o que o botão "Baixar CSV"
 *   baixa sem filtro, para os dois não divergirem.
 * - **Uma vez por dia.** A linha é reivindicada (`last_sent_at`) ANTES do
 *   envio; se o SMTP falha, `last_status` diz `failed` e a próxima tentativa é
 *   a seguinte data devida, e não um laço de reenvio a cada minuto.
 */
class ReportScheduleService {
  /**
   * Dono e administrador com e-mail cadastrado, e se o endereço foi provado.
   *
   * `users.email_verified_at` existe em toda edição (a verificação é da conta,
   * não do plano) e volta a nulo a cada troca de e-mail. Só quem provou o
   * endereço (`POST /api/auth/email/verify`, que depende do mesmo SMTP que este
   * recurso já exige) pode receber a planilha: um endereço digitado errado, ou
   * trocado por alguém com a sessão aberta, não vira canal de saída de dados.
   */
  static async team() {
    const equipe = await TenantUser.listForTenant(currentTenantId(), { withVerification: true });
    return equipe
      .filter((p) => RECIPIENT_ROLES.includes(p.role) && p.email)
      .map((p) => ({ email: String(p.email), username: p.username, verified: Boolean(p.email_verified_at) }));
  }

  /** Quem pode receber agora: a equipe elegível com o e-mail verificado. */
  static async recipients() {
    return (await this.team())
      .filter((p) => p.verified)
      .map(({ email, username }) => ({ email, username }));
  }

  static async list() {
    const rows = await tdb('report_schedules').orderBy('id', 'asc');
    return rows.map(view);
  }

  static async create({ report, frequency, recipient, userId = null }) {
    if (!Object.hasOwn(REPORT_RUNNERS, report) || !FREQUENCIES.includes(frequency)) {
      throw new TranslatableError('reports.schedule.invalid', null, { status: 400, code: 'invalid_schedule' });
    }
    const wanted = String(recipient ?? '').trim().toLowerCase();
    const allowed = (await this.team()).find((p) => p.email.toLowerCase() === wanted);
    if (!allowed) {
      throw new TranslatableError('reports.schedule.recipientNotAllowed', null, { status: 400, code: 'recipient_not_allowed' });
    }
    if (!allowed.verified) {
      throw new TranslatableError('reports.schedule.recipientUnverified', null, { status: 400, code: 'recipient_unverified' });
    }
    const [{ n }] = await tdb('report_schedules').count({ n: '*' });
    if (Number(n) >= MAX_SCHEDULES) {
      throw new TranslatableError('reports.schedule.limit', { max: MAX_SCHEDULES }, { status: 409, code: 'schedule_limit' });
    }
    try {
      const id = await tinsertReturningId('report_schedules', {
        report, frequency, recipient: allowed.email, enabled: true, created_by: userId
      });
      return view(await tdb('report_schedules').where({ id }).first());
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new TranslatableError('reports.schedule.duplicate', null, { status: 409, code: 'schedule_duplicate' });
      }
      throw error;
    }
  }

  static async setEnabled(id, enabled) {
    const n = await tdb('report_schedules').where({ id: scheduleId(id) }).update({ enabled: Boolean(enabled), updated_at: new Date() });
    if (!n) throw new TranslatableError('reports.schedule.notFound', null, { status: 404, code: 'schedule_not_found' });
    return view(await tdb('report_schedules').where({ id: scheduleId(id) }).first());
  }

  static async remove(id) {
    const row = await tdb('report_schedules').where({ id: scheduleId(id) }).first();
    if (!row) throw new TranslatableError('reports.schedule.notFound', null, { status: 404, code: 'schedule_not_found' });
    await tdb('report_schedules').where({ id: row.id }).del();
    return view(row);
  }

  /** Está na hora? Segunda (semanal) ou dia 1 (mensal) no fuso do provedor, e ainda não saiu hoje. */
  static isDue(schedule, now = new Date()) {
    if (!schedule.enabled) return false;
    const today = hojeNoFuso(now);
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const matches = schedule.frequency === 'weekly' ? weekday === 1 : today.slice(8) === '01';
    if (!matches) return false;
    return !(schedule.last_sent_at && hojeNoFuso(new Date(schedule.last_sent_at)) === today);
  }

  /**
   * Monta o relatório e manda. Devolve `sent`, `failed`, `no_mail` ou um dos
   * motivos de `DISABLING_STATUSES`, e grava na trilha qual relatório saiu,
   * quantas linhas, por qual canal e quem pediu (`req` no envio manual; sem
   * ele, o agendador, como `system`).
   */
  static async deliver(schedule, { now = new Date(), req = null } = {}) {
    const runner = REPORT_RUNNERS[schedule.report];
    if (!runner) return 'failed';
    if (!mailConfigured()) return 'no_mail';
    // Quem saiu da equipe, perdeu o papel ou trocou de e-mail sem provar o novo
    // deixa de receber sem apagar nada — e o agendamento é desligado pelo chamador.
    const mine = (await this.team()).find((p) => p.email.toLowerCase() === String(schedule.recipient).toLowerCase());
    if (!mine) return 'recipient_gone';
    if (!mine.verified) return 'unverified';
    let report;
    try {
      report = await runner.run({ format: 'csv' });
    } catch (error) {
      if (error?.code === 'export_too_large') return 'too_large';
      throw error;
    }
    const csv = toCsvWith(runner.columns, report.rows.map(runner.csvRow));
    const day = hojeNoFuso(now);
    const vars = { report: runner.name, count: report.rows.length, date: day };
    const ok = await mailTransport().send({
      to: schedule.recipient,
      subject: translate(DEFAULT_LOCALE, 'reports.schedule.mailSubject', vars),
      text: translate(DEFAULT_LOCALE, 'reports.schedule.mailBody', vars),
      attachments: [{ filename: `${runner.name}-${day}.csv`, content: csv, contentType: 'text/csv; charset=utf-8' }]
    });
    const entry = {
      action: AuditLog.ACTIONS.REPORT_EXPORTED,
      subjectType: 'report',
      subjectId: runner.name,
      detail: {
        report: runner.name, count: report.rows.length, channel: 'email', delivered: Boolean(ok), trigger: req ? 'manual' : 'schedule'
      }
    };
    if (req) await AuditLog.fromRequest(req, entry);
    else await AuditLog.record({ ...entry, actorKind: 'system' });
    return ok ? 'sent' : 'failed';
  }

  /** Grava o resultado; um motivo permanente desliga o agendamento e fica em `last_status`. */
  static async settle(id, status, extra = {}) {
    await tdb('report_schedules').where({ id }).update({
      last_status: status,
      ...(DISABLING_STATUSES.includes(status) ? { enabled: false } : {}),
      ...extra,
      updated_at: new Date()
    });
  }

  /**
   * Manda agora, a pedido de quem agendou — o botão "Enviar agora".
   *
   * - Agendamento desligado não envia (409): desligar é "não mande".
   * - A linha é reivindicada de forma atômica, como no agendador, com um piso
   *   curto (2 min): dois cliques seguidos mandam um e-mail, e o segundo recebe 409.
   * - Falha não gasta o dia: o `last_sent_at` anterior volta, e o envio
   *   automático da segunda continua devido.
   */
  static async sendNow(id, { now = new Date(), req = null } = {}) {
    const row = await tdb('report_schedules').where({ id: scheduleId(id) }).first();
    if (!row) throw new TranslatableError('reports.schedule.notFound', null, { status: 404, code: 'schedule_not_found' });
    if (!row.enabled) throw new TranslatableError('reports.schedule.disabled', null, { status: 409, code: 'schedule_disabled' });
    // Sem milissegundos: a coluna pode não guardá-los, e a devolução abaixo compara o carimbo.
    now = new Date(Math.floor(now.getTime() / 1000) * 1000);
    const won = await tdb('report_schedules').where({ id: row.id, enabled: true })
      .where((q) => q.whereNull('last_sent_at').orWhere('last_sent_at', '<', new Date(now.getTime() - MANUAL_GUARD_MS)))
      .update({ last_sent_at: now, updated_at: now });
    if (!won) throw new TranslatableError('reports.schedule.busy', null, { status: 409, code: 'schedule_busy' });
    let status = 'failed';
    try {
      status = await this.deliver(row, { now, req });
    } finally {
      if (status === 'sent') {
        await this.settle(row.id, status);
      } else {
        // Devolve o carimbo anterior, e só se ainda for o nosso (outra passada pode ter reivindicado depois).
        await tdb('report_schedules').where({ id: row.id, last_sent_at: now }).update({ last_sent_at: row.last_sent_at ?? null });
        await this.settle(row.id, status);
      }
    }
    return status;
  }

  /** O agendador chama a cada volta, uma vez por provedor ativo. */
  static async schedulerPass({ now = new Date() } = {}) {
    const rows = await tdb('report_schedules').where({ enabled: true });
    let sent = 0;
    for (const row of rows) {
      if (!this.isDue(row, now)) continue;
      // Sem SMTP não há o que mandar: anota uma vez, sem gastar o dia — quem
      // configurar o e-mail ainda hoje recebe na volta seguinte.
      if (!mailConfigured()) {
        if (row.last_status !== 'no_mail') {
          // eslint-disable-next-line no-await-in-loop -- poucos agendamentos por provedor
          await tdb('report_schedules').where({ id: row.id }).update({ last_status: 'no_mail', updated_at: now });
        }
        continue;
      }
      // A reivindicação: só uma passada muda a linha, e quem perde não manda.
      // eslint-disable-next-line no-await-in-loop
      const won = await tdb('report_schedules').where({ id: row.id })
        .where((q) => q.whereNull('last_sent_at').orWhere('last_sent_at', '<', new Date(now.getTime() - CLAIM_GUARD_MS)))
        .update({ last_sent_at: now, updated_at: now });
      if (!won) continue;
      let status;
      try {
        // eslint-disable-next-line no-await-in-loop -- um e-mail por vez: o SMTP é o gargalo
        status = await this.deliver(row, { now });
      } catch (error) {
        console.warn(`Report schedule ${row.id} failed: ${error.code || error.message}`);
        status = 'failed';
      }
      // eslint-disable-next-line no-await-in-loop
      await this.settle(row.id, status);
      if (status === 'sent') sent += 1;
    }
    return { sent };
  }
}

export default ReportScheduleService;
