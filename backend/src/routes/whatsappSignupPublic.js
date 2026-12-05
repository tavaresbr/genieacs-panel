import express from 'express';
import WhatsAppController from '../controllers/whatsappController.js';
import { whatsappSignupLimiter } from '../middleware/rateLimit.js';

const router = express.Router();

/**
 * A conferência da página do popup do Embedded Signup. PÚBLICA, montada antes
 * do `resolveTenant`: a página roda no domínio cadastrado no app da Meta
 * (o ápice da plataforma), onde não há provedor em escopo e não há sessão. A
 * única credencial é o `state` (256 bits, vale 10 min); a resposta é só
 * `{ ok: true|false }` e nada consome o `state`.
 */
router.get('/verify', whatsappSignupLimiter, WhatsAppController.verifyEmbeddedSignup);

export default router;
