import { createResponse, createErrorResponse } from '../utils/helpers.js';
import { REPORT_CATALOG } from '../services/reports/catalog.js';
import { REPORT_RUNNERS } from '../services/reports/registry.js';
import { reportError, sendReportCsv } from '../services/reports/respond.js';
import { toCsvWith } from '../utils/csv.js';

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
      return res.status(500).json(createErrorResponse(req.t('reports.failed'), error.message));
    }
  }

  /**
   * O corpo comum dos relatórios: monta pelo registro e devolve JSON ou
   * planilha (`?format=csv`). Os filtros de cada um estão em `registry.js`.
   */
  static async serveReport(slug, req, res) {
    try {
      const runner = REPORT_RUNNERS[slug];
      const report = await runner.run(req.query ?? {});
      if (req.query?.format === 'csv') {
        const csv = toCsvWith(runner.columns, report.rows.map(runner.csvRow));
        return await sendReportCsv(req, res, { report: runner.name, count: report.rows.length, csv });
      }
      return res.json(createResponse(req.t('reports.listed'), report));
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
