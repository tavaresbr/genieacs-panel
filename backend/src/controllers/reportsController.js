import { createResponse, createErrorResponse } from '../utils/helpers.js';
import { REPORT_CATALOG } from '../services/reports/catalog.js';
import { REPORT_RUNNERS } from '../services/reports/registry.js';
import { reportError, sendReportCsv, auditReportViewed } from '../services/reports/respond.js';
import { toCsvWith } from '../utils/csv.js';
import AuditLog from '../models/AuditLog.js';
import ReportScheduleService, { MAX_SCHEDULES, FREQUENCIES } from '../services/reportScheduleService.js';
import { mailConfigured } from '../services/mail/index.js';

/**
 * Relatórios do painel. Só leitura; cada relatório é uma rota própria
 * (`routes/reports.js`) sobre um serviço em `services/reports/`.
 */
class ReportsController {
  static async catalog(req, res) {
    try {
      return res.json(createResponse(req.t('reports.listed'), REPORT_CATALOG));
    } catch (error) {
      console.error('List reports error:', error);
      return res.status(500).json(createErrorResponse(req.t('reports.failed')));
    }
  }

  /**
   * O corpo comum dos relatórios: monta pelo registro e devolve JSON ou
   * planilha (`?format=csv`). Os filtros de cada um estão em `registry.js`.
   */
  static async serveReport(slug, req, res) {
    try {
      const runner = REPORT_RUNNERS[slug];
      const csvRequested = req.query?.format === 'csv';
      // A planilha nunca leva o período anterior: não se calcula.
      const report = await runner.run(csvRequested ? { ...req.query, compare: '0' } : (req.query ?? {}));
      if (csvRequested) {
        const csv = toCsvWith(runner.columns, report.rows.map(runner.csvRow));
        return await sendReportCsv(req, res, { report: runner.name, count: report.rows.length, csv });
      }
      await auditReportViewed(req, { slug, report: runner.name, count: report.rows.length });
      return res.json(createResponse(req.t('reports.listed'), report));
    } catch (error) {
      return reportError(req, res, error);
    }
  }

  /** Os agendamentos, quem pode receber e se o deploy manda e-mail. */
  static async schedules(req, res) {
    try {
      return res.json(createResponse(req.t('reports.schedule.listed'), {
        schedules: await ReportScheduleService.list(),
        recipients: await ReportScheduleService.recipients(),
        reports: Object.keys(REPORT_RUNNERS),
        frequencies: FREQUENCIES,
        max: MAX_SCHEDULES,
        mailConfigured: mailConfigured()
      }));
    } catch (error) {
      return reportError(req, res, error);
    }
  }

  static async scheduleAudit(req, op, schedule) {
    await AuditLog.fromRequest(req, {
      action: AuditLog.ACTIONS.REPORT_SCHEDULE_CHANGED,
      subjectType: 'report',
      subjectId: schedule.report,
      detail: { op, report: schedule.report, frequency: schedule.frequency }
    });
  }

  static async createSchedule(req, res) {
    try {
      const { report, frequency, recipient } = req.body ?? {};
      const schedule = await ReportScheduleService.create({ report, frequency, recipient, userId: req.user?.userId ?? null });
      await ReportsController.scheduleAudit(req, 'created', schedule);
      return res.status(201).json(createResponse(req.t('reports.schedule.created'), schedule));
    } catch (error) {
      return reportError(req, res, error);
    }
  }

  static async updateSchedule(req, res) {
    try {
      const enabled = req.body?.enabled;
      if (typeof enabled !== 'boolean') {
        return res.status(400).json(createErrorResponse(req.t('reports.schedule.invalidEnabled'), null, 'invalid_enabled'));
      }
      const schedule = await ReportScheduleService.setEnabled(req.params.id, enabled);
      await ReportsController.scheduleAudit(req, schedule.enabled ? 'enabled' : 'disabled', schedule);
      return res.json(createResponse(req.t('reports.schedule.updated'), schedule));
    } catch (error) {
      return reportError(req, res, error);
    }
  }

  static async deleteSchedule(req, res) {
    try {
      const schedule = await ReportScheduleService.remove(req.params.id);
      await ReportsController.scheduleAudit(req, 'removed', schedule);
      return res.json(createResponse(req.t('reports.schedule.removed'), null));
    } catch (error) {
      return reportError(req, res, error);
    }
  }

  /** Manda agora. 200 com `status`: o resultado do envio é parte da resposta, não um erro de rota. */
  static async sendSchedule(req, res) {
    try {
      const status = await ReportScheduleService.sendNow(req.params.id, { req });
      return res.json(createResponse(req.t(`reports.schedule.${status === 'no_mail' ? 'noMail' : status}`), { status }));
    } catch (error) {
      return reportError(req, res, error);
    }
  }

  // Uma rota por relatório (`routes/reports.js`), cada uma com a guarda à vista.
  static weakSignal(req, res) { return ReportsController.serveReport('weak-signal', req, res); }
  static customers(req, res) { return ReportsController.serveReport('customers', req, res); }
  static delinquency(req, res) { return ReportsController.serveReport('delinquency', req, res); }
  static offline(req, res) { return ReportsController.serveReport('offline', req, res); }
  static models(req, res) { return ReportsController.serveReport('models', req, res); }
  static swaps(req, res) { return ReportsController.serveReport('swaps', req, res); }
  static noDevice(req, res) { return ReportsController.serveReport('no-device', req, res); }
  static churn(req, res) { return ReportsController.serveReport('churn', req, res); }
  static outages(req, res) { return ReportsController.serveReport('outages', req, res); }
  static dunning(req, res) { return ReportsController.serveReport('dunning', req, res); }
  static satisfaction(req, res) { return ReportsController.serveReport('satisfaction', req, res); }
  static receipts(req, res) { return ReportsController.serveReport('receipts', req, res); }
  static forecast(req, res) { return ReportsController.serveReport('forecast', req, res); }
}

export default ReportsController;
