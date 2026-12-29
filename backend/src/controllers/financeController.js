/** Os códigos que o frontend traduz; a ordem é a das listas na tela. */
export const CATEGORIES = Object.freeze([
  'link', 'poles', 'energy', 'rent', 'payroll', 'taxes', 'equipment', 'vehicles', 'services', 'other'
]);
export const PAYMENT_METHODS = Object.freeze(['boleto', 'pix', 'transfer', 'card', 'cash', 'auto_debit']);

class FinanceController {
  static options(req, res) {
    res.json({ success: true, data: { categories: CATEGORIES, paymentMethods: PAYMENT_METHODS } });
  }
}

export default FinanceController;
