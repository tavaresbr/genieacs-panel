import { createResponse, createErrorResponse } from '../utils/helpers.js';
import { REPORT_CATALOG } from '../services/reports/catalog.js';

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
   * Envia a planilha de um relatório. Um só lugar para o cabeçalho, para que
   * nenhum relatório esqueça o `no-store` de um arquivo com dados de assinantes.
   */
  static sendCsv(res, name, csv) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(csv);
  }
}

export default ReportsController;
