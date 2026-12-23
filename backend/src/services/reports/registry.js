import DeviceService from '../deviceService.js';
import { weakSignalReport, WEAK_SIGNAL_COLUMNS, weakSignalCsvRow } from './weakSignalReport.js';
import { capCityFilter, customerBaseReport, CUSTOMER_COLUMNS } from './customerBaseReport.js';
import { delinquencyReport, DELINQUENCY_COLUMNS, delinquencyCsvRow } from './delinquencyReport.js';
import { offlineReport, OFFLINE_COLUMNS, offlineCsvRow } from './offlineReport.js';
import { modelsReport, MODELS_COLUMNS, modelsCsvRow } from './modelsReport.js';
import { swapsReport, SWAPS_COLUMNS, swapsCsvRow } from './swapsReport.js';
import { linkGapsReport, LINK_GAPS_COLUMNS, linkGapsCsvRow } from './linkGapsReport.js';
import { churnReport, CHURN_COLUMNS } from './churnReport.js';
import { dunningReport, DUNNING_COLUMNS, dunningCsvRow } from './dunningReport.js';
import { satisfactionReport, SATISFACTION_COLUMNS } from './satisfactionReport.js';
import { receiptsReport, RECEIPTS_COLUMNS, receiptsCsvRow } from './receiptsReport.js';
import { forecastReport, FORECAST_COLUMNS, forecastCsvRow } from './forecastReport.js';
import { outagesReport, OUTAGES_COLUMNS, outagesCsvRow } from './outagesReport.js';
import { intParam } from './dates.js';
import { withPrevious, daysAgo, shiftDay, monthsBack } from './compare.js';
import { hojeNoFuso } from '../../utils/wa/waCobranca.js';
import { TranslatableError } from '../../i18n/index.js';

/** Aparelhos como a planilha do inventário os lê (sem criar conta de assinante). */
const fleet = async () => (await DeviceService.getDevicesForExport({})).devices;

const identity = (row) => row;

/**
 * Cada relatório que tem planilha, num lugar só: o `name` do arquivo, as
 * colunas, como uma linha vira linha de planilha e como o relatório é montado
 * a partir dos parâmetros (`query`: o que veio na URL, ou nada — o agendamento
 * por e-mail roda com os padrões). A rota e o agendamento usam a mesma tabela,
 * para o arquivo que chega por e-mail ser o que o botão "Baixar CSV" baixa.
 *
 * @type {Record<string, { name: string, columns: ReadonlyArray<{header: string, field: string}>,
 *   csvRow: (row: object) => object, run: (query?: Record<string, unknown>) => Promise<{ rows: object[] }> }>}
 */
export const REPORT_RUNNERS = Object.freeze({
  customers: {
    name: 'base-de-clientes', columns: CUSTOMER_COLUMNS, csvRow: identity,
    run: (q = {}) => customerBaseReport({ status: q.status, plan: q.plan, city: capCityFilter(q.city), q: q.q })
  },
  delinquency: {
    name: 'inadimplencia', columns: DELINQUENCY_COLUMNS, csvRow: delinquencyCsvRow,
    run: (q = {}) => delinquencyReport({ range: q.range, q: q.q, city: q.city, plan: q.plan })
  },
  'weak-signal': {
    name: 'sinal-optico', columns: WEAK_SIGNAL_COLUMNS, csvRow: weakSignalCsvRow,
    run: async (q = {}) => {
      // `focus: weak-signal` limita a leitura ao recorte que a lista já conhece.
      const { devices } = await DeviceService.getDevicesForExport({ focus: 'weak-signal' });
      return weakSignalReport(devices, { bucket: q.bucket === 'poor' ? 'poor' : 'danger' });
    }
  },
  offline: {
    name: 'offline', columns: OFFLINE_COLUMNS, csvRow: offlineCsvRow,
    run: async (q = {}) => offlineReport(await fleet(), { days: intParam(q.days, { def: 7, min: 1, max: 365 }) })
  },
  models: {
    name: 'modelos-e-firmwares', columns: MODELS_COLUMNS, csvRow: modelsCsvRow,
    run: async () => modelsReport(await fleet())
  },
  swaps: {
    name: 'trocas-de-aparelho', columns: SWAPS_COLUMNS, csvRow: swapsCsvRow,
    run: (q = {}) => swapsReport({ days: intParam(q.days, { def: 90, min: 1, max: 730 }) })
  },
  'no-device': {
    name: 'clientes-sem-equipamento', columns: LINK_GAPS_COLUMNS, csvRow: linkGapsCsvRow,
    run: (q = {}) => linkGapsReport({ kind: ['noDevice', 'inactiveWithDevice'].includes(q.kind) ? q.kind : undefined })
  },
  churn: {
    name: 'novos-e-cancelamentos', columns: CHURN_COLUMNS, csvRow: identity,
    run: (q = {}) => {
      const months = intParam(q.months, { def: 12, min: 1, max: 36 });
      const hoje = hojeNoFuso(new Date());
      return withPrevious(q, churnReport({ months, today: hoje }), () => churnReport({ months, today: monthsBack(hoje, months) }));
    }
  },
  outages: {
    name: 'quedas', columns: OUTAGES_COLUMNS, csvRow: outagesCsvRow,
    run: (q = {}) => {
      const days = intParam(q.days, { def: 30, min: 1, max: 365 });
      const now = new Date();
      return withPrevious(q, outagesReport({ days, now }), () => outagesReport({ days, now: daysAgo(now, days) }));
    }
  },
  dunning: {
    name: 'eficiencia-da-regua', columns: DUNNING_COLUMNS, csvRow: dunningCsvRow,
    run: (q = {}) => {
      const days = intParam(q.days, { def: 90, min: 1, max: 365 });
      const now = new Date();
      return withPrevious(q, dunningReport({ days, now }), () => dunningReport({ days, now: daysAgo(now, days) }));
    }
  },
  satisfaction: {
    name: 'satisfacao-do-atendimento', columns: SATISFACTION_COLUMNS, csvRow: identity,
    run: (q = {}) => {
      const days = intParam(q.days, { def: 90, min: 1, max: 365 });
      const now = new Date();
      return withPrevious(q, satisfactionReport({ days, now }), () => satisfactionReport({ days, now: daysAgo(now, days) }));
    }
  },
  receipts: {
    name: 'recebimentos', columns: RECEIPTS_COLUMNS, csvRow: receiptsCsvRow,
    run: async (q = {}) => {
      const days = intParam(q.days, { def: 30, min: 1, max: 365 });
      const hoje = hojeNoFuso(new Date());
      const report = await withPrevious(q, receiptsReport({ days, today: hoje }), () => receiptsReport({ days, today: shiftDay(hoje, -days) }));
      // Na tela, o corte avisa (`summary.truncated`); na planilha e no e-mail
      // agendado um total abaixo do real seguiria como se fosse inteiro.
      if (report.summary.truncated && q.format === 'csv') {
        throw new TranslatableError('reports.exportTooLarge', null, { status: 413, code: 'export_too_large' });
      }
      return report;
    }
  },
  forecast: {
    name: 'previsao-de-receita', columns: FORECAST_COLUMNS, csvRow: forecastCsvRow,
    run: () => forecastReport()
  }
});

export const REPORT_SLUGS = Object.freeze(Object.keys(REPORT_RUNNERS));
