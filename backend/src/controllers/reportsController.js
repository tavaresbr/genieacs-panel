import { createResponse, createErrorResponse } from '../utils/helpers.js';
import { REPORT_CATALOG } from '../services/reports/catalog.js';
import { reportError, sendReportCsv } from '../services/reports/respond.js';
import { weakSignalReport, WEAK_SIGNAL_COLUMNS, weakSignalCsvRow } from '../services/reports/weakSignalReport.js';
import { customerBaseReport, CUSTOMER_COLUMNS } from '../services/reports/customerBaseReport.js';
import { delinquencyReport, DELINQUENCY_COLUMNS, delinquencyCsvRow } from '../services/reports/delinquencyReport.js';
import { offlineReport, OFFLINE_COLUMNS, offlineCsvRow } from '../services/reports/offlineReport.js';
import { modelsReport, MODELS_COLUMNS, modelsCsvRow } from '../services/reports/modelsReport.js';
import { swapsReport, SWAPS_COLUMNS, swapsCsvRow } from '../services/reports/swapsReport.js';
import { linkGapsReport, LINK_GAPS_COLUMNS, linkGapsCsvRow } from '../services/reports/linkGapsReport.js';
import { churnReport, CHURN_COLUMNS } from '../services/reports/churnReport.js';
import { dunningReport, DUNNING_COLUMNS, dunningCsvRow } from '../services/reports/dunningReport.js';
import { satisfactionReport, SATISFACTION_COLUMNS } from '../services/reports/satisfactionReport.js';
import { receiptsReport, RECEIPTS_COLUMNS, receiptsCsvRow } from '../services/reports/receiptsReport.js';
import { forecastReport, FORECAST_COLUMNS, forecastCsvRow } from '../services/reports/forecastReport.js';
import { outagesReport, OUTAGES_COLUMNS, outagesCsvRow } from '../services/reports/outagesReport.js';
import { intParam } from '../services/reports/dates.js';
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

  /** Base de clientes. Filtros: `status`, `plan`, `city`, `q`; `?format=csv` baixa. */
  static async customers(req, res) {
    try {
      const report = await customerBaseReport({ status: req.query?.status, plan: req.query?.plan, city: req.query?.city, q: req.query?.q });
      if (req.query?.format === 'csv') {
        const csv = toCsvWith(CUSTOMER_COLUMNS, report.rows);
        return await sendReportCsv(req, res, { report: 'base-de-clientes', count: report.rows.length, csv });
      }
      return res.json(createResponse(req.t('reports.listed'), report));
    } catch (error) {
      return reportError(req, res, error);
    }
  }

  /** Inadimplência. Filtros: `range` (1-7, 8-30, 31-60, 60+), `city`, `plan`, `q`; `?format=csv` baixa. */
  static async delinquency(req, res) {
    try {
      const report = await delinquencyReport({ range: req.query?.range, q: req.query?.q, city: req.query?.city, plan: req.query?.plan });
      if (req.query?.format === 'csv') {
        const csv = toCsvWith(DELINQUENCY_COLUMNS, report.rows.map(delinquencyCsvRow));
        return await sendReportCsv(req, res, { report: 'inadimplencia', count: report.rows.length, csv });
      }
      return res.json(createResponse(req.t('reports.listed'), report));
    } catch (error) {
      return reportError(req, res, error);
    }
  }

  /**
   * O corpo comum dos relatórios: monta, e devolve JSON ou planilha (`?format=csv`).
   * `build` devolve o relatório; `columns`/`csvRow` dizem como ele vira planilha.
   */
  static async serve(req, res, { name, build, columns, csvRow = (row) => row }) {
    try {
      const report = await build();
      if (req.query?.format === 'csv') {
        const csv = toCsvWith(columns, report.rows.map(csvRow));
        return await sendReportCsv(req, res, { report: name, count: report.rows.length, csv });
      }
      return res.json(createResponse(req.t('reports.listed'), report));
    } catch (error) {
      return reportError(req, res, error);
    }
  }

  /** Aparelhos como a planilha do inventário os lê (sem criar conta de assinante). */
  static async fleet() {
    return (await DeviceService.getDevicesForExport({})).devices;
  }

  static offline(req, res) {
    const days = intParam(req.query?.days, { def: 7, min: 1, max: 365 });
    return ReportsController.serve(req, res, {
      name: 'offline', columns: OFFLINE_COLUMNS, csvRow: offlineCsvRow,
      build: async () => offlineReport(await ReportsController.fleet(), { days })
    });
  }

  static models(req, res) {
    return ReportsController.serve(req, res, {
      name: 'modelos-e-firmwares', columns: MODELS_COLUMNS, csvRow: modelsCsvRow,
      build: async () => modelsReport(await ReportsController.fleet())
    });
  }

  static swaps(req, res) {
    const days = intParam(req.query?.days, { def: 90, min: 1, max: 730 });
    return ReportsController.serve(req, res, {
      name: 'trocas-de-aparelho', columns: SWAPS_COLUMNS, csvRow: swapsCsvRow,
      build: () => swapsReport({ days })
    });
  }

  static noDevice(req, res) {
    const kind = ['noDevice', 'inactiveWithDevice'].includes(req.query?.kind) ? req.query.kind : undefined;
    return ReportsController.serve(req, res, {
      name: 'clientes-sem-equipamento', columns: LINK_GAPS_COLUMNS, csvRow: linkGapsCsvRow,
      build: () => linkGapsReport({ kind })
    });
  }

  static churn(req, res) {
    const months = intParam(req.query?.months, { def: 12, min: 1, max: 36 });
    return ReportsController.serve(req, res, {
      name: 'novos-e-cancelamentos', columns: CHURN_COLUMNS,
      build: () => churnReport({ months })
    });
  }

  static outages(req, res) {
    const days = intParam(req.query?.days, { def: 30, min: 1, max: 365 });
    return ReportsController.serve(req, res, {
      name: 'quedas', columns: OUTAGES_COLUMNS, csvRow: outagesCsvRow,
      build: () => outagesReport({ days })
    });
  }

  static receipts(req, res) {
    const days = intParam(req.query?.days, { def: 30, min: 1, max: 365 });
    return ReportsController.serve(req, res, {
      name: 'recebimentos', columns: RECEIPTS_COLUMNS, csvRow: receiptsCsvRow,
      build: () => receiptsReport({ days })
    });
  }

  static forecast(req, res) {
    return ReportsController.serve(req, res, {
      name: 'previsao-de-receita', columns: FORECAST_COLUMNS, csvRow: forecastCsvRow,
      build: () => forecastReport()
    });
  }

  static dunning(req, res) {
    const days = intParam(req.query?.days, { def: 90, min: 1, max: 365 });
    return ReportsController.serve(req, res, {
      name: 'eficiencia-da-regua', columns: DUNNING_COLUMNS, csvRow: dunningCsvRow,
      build: () => dunningReport({ days })
    });
  }

  static satisfaction(req, res) {
    const days = intParam(req.query?.days, { def: 90, min: 1, max: 365 });
    return ReportsController.serve(req, res, {
      name: 'satisfacao-do-atendimento', columns: SATISFACTION_COLUMNS,
      build: () => satisfactionReport({ days })
    });
  }
}

export default ReportsController;
