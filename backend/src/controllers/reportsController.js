import { createResponse, createErrorResponse } from '../utils/helpers.js';
import { REPORT_CATALOG } from '../services/reports/catalog.js';
import { reportError, sendReportCsv } from '../services/reports/respond.js';
import { weakSignalReport, WEAK_SIGNAL_COLUMNS, weakSignalCsvRow } from '../services/reports/weakSignalReport.js';
import { customerBaseReport, CUSTOMER_COLUMNS } from '../services/reports/customerBaseReport.js';
import { delinquencyReport, DELINQUENCY_COLUMNS, delinquencyCsvRow } from '../services/reports/delinquencyReport.js';
import DeviceService from '../services/deviceService.js';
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

  /** Sinal óptico fora do padrão. `?bucket=poor` inclui a faixa ruim; `?format=csv` baixa. */
  static async weakSignal(req, res) {
    try {
      const bucket = req.query?.bucket === 'poor' ? 'poor' : 'danger';
      // `focus: weak-signal` limita a leitura ao recorte que a lista já conhece.
      const { devices } = await DeviceService.getDevicesForExport({ focus: 'weak-signal' });
      const report = weakSignalReport(devices, { bucket });
      if (req.query?.format === 'csv') {
        const csv = toCsvWith(WEAK_SIGNAL_COLUMNS, report.rows.map(weakSignalCsvRow));
        return await sendReportCsv(req, res, { report: 'sinal-optico', count: report.rows.length, csv });
      }
      return res.json(createResponse(req.t('reports.listed'), report));
    } catch (error) {
      return reportError(req, res, error);
    }
  }

  /** Base de clientes. Filtros: `status`, `plan`, `q`; `?format=csv` baixa. */
  static async customers(req, res) {
    try {
      const report = await customerBaseReport({ status: req.query?.status, plan: req.query?.plan, q: req.query?.q });
      if (req.query?.format === 'csv') {
        const csv = toCsvWith(CUSTOMER_COLUMNS, report.rows);
        return await sendReportCsv(req, res, { report: 'base-de-clientes', count: report.rows.length, csv });
      }
      return res.json(createResponse(req.t('reports.listed'), report));
    } catch (error) {
      return reportError(req, res, error);
    }
  }

  /** Inadimplência. Filtros: `range` (1-7, 8-30, 31-60, 60+), `q`; `?format=csv` baixa. */
  static async delinquency(req, res) {
    try {
      const report = await delinquencyReport({ range: req.query?.range, q: req.query?.q });
      if (req.query?.format === 'csv') {
        const csv = toCsvWith(DELINQUENCY_COLUMNS, report.rows.map(delinquencyCsvRow));
        return await sendReportCsv(req, res, { report: 'inadimplencia', count: report.rows.length, csv });
      }
      return res.json(createResponse(req.t('reports.listed'), report));
    } catch (error) {
      return reportError(req, res, error);
    }
  }
}

export default ReportsController;
