import express from 'express';
import DbManagementController from '../controllers/dbManagementController.js';
import { authenticateToken, requirePermission } from '../middleware/auth.js';
import { ownPasswordMatches } from '../middleware/confirmPassword.js';
import { createErrorResponse } from '../utils/helpers.js';

const router = express.Router();

/**
 * Pede a senha da PRÓPRIA pessoa antes de trocar ou sondar um banco.
 *
 * `confirmOwnPassword` lê `body.password`, que aqui é a senha do banco de
 * DESTINO — por isso a da pessoa vem em `currentPassword`, e sai do corpo antes
 * de o controlador ver o resto. Mesmo contador de tentativas e mesmos códigos
 * da confirmação de senha dos demais pontos do painel.
 */
function confirmCurrentPassword(req, res, next) {
  const password = req.body?.currentPassword;
  if (req.body) delete req.body.currentPassword;
  if (typeof password !== 'string' || !password) {
    return res.status(400).json({ ...createErrorResponse(req.t('auth.confirmPasswordRequired')), code: 'password_required' });
  }
  return ownPasswordMatches(req, password).then((ok) => {
    if (!ok) {
      return res.status(403).json({ ...createErrorResponse(req.t('auth.confirmPasswordIncorrect')), code: 'password_incorrect' });
    }
    return next();
  }).catch(next);
}

router.get('/config', authenticateToken, requirePermission('database.manage'), DbManagementController.getConfig);
router.post('/test', authenticateToken, requirePermission('database.manage'), confirmCurrentPassword, DbManagementController.testConnection);
// Trocar copia o painel inteiro (hashes, segredos cifrados) para o host do
// corpo: além da senha, só o dono — ou o admin onde não há dono.
router.post('/switch', authenticateToken, requirePermission('database.manage'), DbManagementController.requireOwner, confirmCurrentPassword, DbManagementController.switchDatabase);

export default router;
