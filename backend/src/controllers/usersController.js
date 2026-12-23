import AuditLog from '../models/AuditLog.js';
import ModuleService from '../services/moduleService.js';
import SubscriptionService, { PlanLimitError } from '../services/subscriptionService.js';
import { planLimitResponse } from '../utils/planLimit.js';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import RefreshToken from '../models/RefreshToken.js';
import TenantUser from '../models/TenantUser.js';
import TenantInvite from '../models/TenantInvite.js';
import PlatformAdmin from '../models/PlatformAdmin.js';
import OperatorProfile, { summary as profileSummary } from '../models/OperatorProfile.js';
import { validateProfileInput, parseAvatarDataUrl, isValidCpf, onlyDigits } from '../utils/operatorProfileValidation.js';
import MfaService from '../services/mfaService.js';
import WaAssignmentService from '../services/waAssignmentService.js';
import { createResponse, createErrorResponse, isValidEmail, usernameProblem, usernameLengthProblem } from '../utils/helpers.js';
import { newPasswordProblem } from '../utils/passwordPolicy.js';
import { ROLES, normalizeRole, roleHas } from '../config/permissions.js';

export { ROLES };

/**
 * Os papéis que podem administrar a equipe — hoje `owner` e `admin`.
 *
 * Derivado da matriz e não escrito à mão: o dia em que `tech` puder mexer em
 * operador, a guarda do "último administrador" acompanha sozinha. Escrito à
 * mão, ela contaria de menos e deixaria o provedor sem ninguém no comando.
 */
const ADMINISTRADORES = ROLES.filter((role) => roleHas(role, 'operators.manage'));

const BCRYPT_ROUNDS = 12;

/**
 * This screen is a provider's team, not the deployment's user list.
 *
 * Everything below reads and writes `tenant_users` for the provider the request
 * resolved to. A person (`users`) is global and may work for more than one
 * provider; what this controller may see and change is the MEMBERSHIP here.
 *
 * The scope comes from `req.tenantId`, which `resolveTenant` puts on every
 * `/api` request. When the access token starts carrying `tenantId`, the scope
 * arrives from the token instead and this line is the only thing that moves:
 * nothing below asks how the provider was decided.
 */
function tenantOf(req) {
  return req.tenantId;
}

function normalizeUsername(value) {
  return String(value ?? '').trim();
}

/**
 * O papel tal como vale aqui.
 *
 * Linhas escritas antes de os papéis serem gerenciáveis carregam `'user'`, que
 * era o default da coluna, e as memberships que a 0028 preencheu carregam o que
 * a pessoa tinha em `users.role`. Qualquer coisa desconhecida cai em `viewer` —
 * a direção segura, e a mesma leitura que este arquivo já fazia quando os
 * papéis eram dois; o que mudou é que a regra agora mora em um lugar só, junto
 * da matriz que decide o que cada papel alcança.
 */
const presentRole = normalizeRole;

/**
 * The person, wearing the role they hold HERE.
 *
 * `users.role` is deliberately not read: somebody can own the ISP they founded
 * and be an ordinary operator at the one they consult for, and this endpoint
 * answers for one provider at a time.
 */
function present(member, profile = null) {
  return {
    id: member.id,
    username: member.username,
    // Mostrado para que a tela consiga responder "quem ainda não cadastrou o
    // e-mail?", que é a pergunta que decide quando dá para exigir e-mail no
    // login sem trancar ninguém do lado de fora.
    email: member.email ?? null,
    role: presentRole(member.role),
    // Só se está ligado: é o que a tela precisa para dizer quem ainda falta
    // quando o dono exige o 2FA, e para oferecer o destravar.
    mfaEnabled: Boolean(member.totp_enabled_at),
    createdAt: member.created_at,
    updatedAt: member.updated_at,
    // O resumo do cadastro (nome, cargo, telefone, CPF mascarado): a lista não
    // decifra nada — o CPF inteiro só sai por `GET /users/:id/profile`.
    profile: profileSummary(profile)
  };
}

/**
 * Espelha o papel na coluna antiga quando isso ainda é honesto, e derruba as
 * sessões abertas para que a mudança valha agora.
 *
 * `users.role` não é mais a verdade — a membership é, e a guarda de rota lê a
 * capacidade do papel que o token carrega. A coluna sobrevive como fallback do
 * token antigo, que não traz `tenantId`, e por isso continua valendo a pena
 * mantê-la em dia: deixá-la para trás faria alguém rebaixado aqui continuar
 * alcançando rota de administrador enquanto o token velho não expira. Espelhar
 * só é honesto enquanto a pessoa trabalha para este provedor sozinho: com
 * várias memberships uma coluna não guarda dois papéis, e escrevê-la deixaria
 * este provedor mudar o que aquela pessoa pode fazer em outro. Aí a coluna fica
 * como está e só as sessões caem — as DESTE provedor (`tenantId`): as que a
 * pessoa tem em outro provedor não são deste para encerrar.
 */
/**
 * Tudo o que encerrar o vínculo de alguém com ESTE provedor leva junto. Roda no
 * escopo de provedor em curso (a requisição do painel, ou o `runInTenant` do
 * console da plataforma), e é a mesma lista nas duas portas: a pessoa fica, o
 * que era do vínculo vai.
 */
/**
 * Quem deixa de atender o WhatsApp solta as conversas abertas dele (ver
 * `WaAssignmentService.releaseAgent`). Nunca lança: a remoção ou a troca de
 * papel já aconteceu, e uma falha aqui não pode desfazê-la nem virar 500 —
 * a entrada seguinte do cliente limpa o dono que ficou (`afterInbound`).
 */
async function releaseWhatsAppAgent(userId) {
  try {
    await WaAssignmentService.releaseAgent(userId);
  } catch (error) {
    console.warn(`[wa] conversas do atendente ${Number(userId) || 0} não foram soltas: ${String(error?.message || error).slice(0, 200)}`);
  }
}

export async function endMembership(tenantId, userId) {
  await TenantUser.remove(tenantId, userId);
  // As conversas de WhatsApp que eram dela voltam para "sem atendente".
  await releaseWhatsAppAgent(userId);
  // O que ela escondeu do menu e as exceções de módulo acabam com o vínculo.
  await ModuleService.forgetUser(userId);
  // Sem vínculo, nenhum convite que ela cunhou aqui vale mais: sem isto um
  // `admin` desligado guardaria um link de `admin` e voltaria com conta
  // nova. O aceite também confere; aqui a lista deixa de mentir.
  await TenantInvite.revokeUngrantableBy(userId, tenantId);
  // O cadastro (CPF, endereço…) é deste provedor e acaba com o vínculo.
  await OperatorProfile.remove(userId);
  // Suas sessões abertas aqui acabam agora. Só aqui: a mesma pessoa pode
  // trabalhar em outro provedor, e as sessões de lá não são deste. O vínculo é
  // relido a cada requisição, então mesmo uma sessão sem família de refresh
  // para na próxima chamada.
  await RefreshToken.revokeForTenant(userId, tenantId);
}

export async function applyRoleSideEffects(userId, role, tenantId) {
  // O papel novo não responde no WhatsApp: as conversas abertas dela são soltas.
  if (!roleHas(role, 'whatsapp.send')) await releaseWhatsAppAgent(userId);
  const memberships = await TenantUser.listForUser(userId);
  if (memberships.length <= 1) {
    await User.updateRole(userId, role);
    return;
  }
  await RefreshToken.revokeForTenant(userId, tenantId);
}

class UsersController {
  static async list(req, res) {
    try {
      // A busca por CPF da lista: `?cpf=<11 dígitos>` diz QUEM da equipe tem esse
      // CPF — pelo hash guardado, sem decifrar nem expor nenhum CPF. É a mesma
      // pergunta que o aviso de CPF repetido já responde a quem edita
      // cadastros, então exige a mesma permissão (`operators.manage`), e não a
      // de só ler a lista.
      let cpfMatchUserId;
      if (req.query?.cpf !== undefined) {
        if (!roleHas(req.user.role, 'operators.manage')) {
          return res.status(403).json(createErrorResponse(req.t('auth.insufficientPermissions')));
        }
        const digits = onlyDigits(req.query.cpf);
        if (!isValidCpf(digits)) {
          return res.status(400).json(createErrorResponse(req.t('users.profile.cpfInvalid'), null, 'cpfInvalid'));
        }
        cpfMatchUserId = await OperatorProfile.findByCpf(digits);
      }
      const members = await TenantUser.listForTenant(tenantOf(req));
      const perfis = await OperatorProfile.summaries();
      return res.json(createResponse(req.t('users.listed'), {
        users: members.map((member) => present(member, perfis.get(Number(member.id)) ?? null)),
        // Presente só quando a busca por CPF foi pedida; `null` = ninguém tem.
        ...(cpfMatchUserId === undefined ? {} : { cpfMatchUserId })
      }));
    } catch (error) {
      console.error('List users error:', error);
      return res.status(500).json(
        createErrorResponse(req.t('users.listFailed'), error.message)
      );
    }
  }

  static async create(req, res) {
    try {
      const tenantId = tenantOf(req);
      const username = normalizeUsername(req.body?.username);
      const password = String(req.body?.password ?? '');
      const role = presentRole(req.body?.role);
      // Conta nova nasce com e-mail. Contas sem endereço existem só como
      // herança de antes desta versão, e a tela de operadores mostra quais são
      // — é assim que se sabe quando dá para virar `LOGIN_REQUIRES_EMAIL`.
      const email = User.normalizeEmail(req.body?.email);

      // Mesma regra da promoção: quem não é `owner` não cunha um.
      if (role === 'owner' && presentRole(req.user.role) !== 'owner') {
        return res.status(403).json(
          createErrorResponse(req.t('users.ownerOnly'))
        );
      }

      const nomeRuim = usernameProblem(username);
      if (nomeRuim) {
        return res.status(400).json(createErrorResponse(req.t(nomeRuim)));
      }
      // A regra da senha nova (ver `utils/passwordPolicy.js`).
      const senhaRuim = newPasswordProblem(password, { username, email });
      if (senhaRuim) {
        return res.status(400).json(
          createErrorResponse(req.t(senhaRuim.key), null, senhaRuim.code)
        );
      }
      if (!email || !isValidEmail(email)) {
        return res.status(400).json(createErrorResponse(req.t('auth.emailInvalid')));
      }
      if (!ROLES.includes(req.body?.role)) {
        return res.status(400).json(
          createErrorResponse(req.t('users.roleInvalid', { roles: ROLES.join(', ') }))
        );
      }

      // A username that is already taken is refused, whether the person works
      // here or for another provider entirely — and with the same words either
      // way, so the answer never says which.
      //
      // The tempting alternative is to attach the existing person to this
      // provider. It is wrong from this endpoint: the request carries a
      // PASSWORD, and there is exactly one password per person, so "create
      // maria" typed by this provider's admin would reset the password of a
      // stranger who works for somebody else, log her out everywhere
      // (`updatePassword` bumps `token_version`), and hand this admin working
      // credentials for another ISP's panel. Joining an existing person to a
      // second provider is a real act that needs that person's consent; it is
      // not the accidental outcome of guessing a username here.
      // Nome e e-mail conferidos juntos, contra o mesmo espaço de nomes: um
      // e-mail igual ao nome de outra pessoa (ou o contrário) tornaria o
      // identificador de login ambíguo, e `findByLogin` recusaria os dois.
      //
      // E UMA resposta só para os dois casos, byte por byte: com "e-mail já
      // usado" distinto de "nome já usado", o administrador de um provedor
      // descobriria, tentativa a tentativa, quais e-mails têm conta em OUTRO
      // painel — o cadastro inteiro da instalação, enumerável daqui. A
      // mensagem aponta o caminho certo (o convite), sem dizer qual dos dois
      // colidiu nem onde. O console da plataforma (`platformMemberController`)
      // segue distinguindo: quem está lá enxerga todos os cadastros mesmo.
      const conflito = await User.loginConflict({ username, email });
      if (conflito) {
        return res.status(409).json(createErrorResponse(req.t('users.loginUnavailable')));
      }

      // O limite do plano, conferido ANTES de escrever qualquer coisa: uma
      // pessoa criada e depois recusada seria um username tomado para sempre.
      try {
        await SubscriptionService.assertCanAddOperator();
      } catch (error) {
        if (error instanceof PlanLimitError) return planLimitResponse(req, res, error);
        throw error;
      }

      const id = await User.create({
        username,
        password: await bcrypt.hash(password, BCRYPT_ROUNDS),
        role,
        email
      });
      try {
        await TenantUser.create({ tenantId, userId: id, role });
      } catch (error) {
        // The person was created only to be given this membership. Without it
        // they belong to nobody and no screen can reach them again, while their
        // username stays taken forever. Undoing is safe precisely here: the row
        // is seconds old and nothing points at it yet.
        await User.remove(id);
        throw error;
      }

      const created = await User.findById(id);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.OPERATOR_CREATED,
        subjectType: 'tenant_user',
        subjectId: id,
        detail: { username, role }
      });
      return res.status(201).json(
        createResponse(req.t('users.created'), {
          user: present({ ...created, role })
        })
      );
    } catch (error) {
      console.error('Create user error:', error);
      return res.status(500).json(
        createErrorResponse(req.t('users.createFailed'), error.message)
      );
    }
  }

  static async update(req, res) {
    try {
      const tenantId = tenantOf(req);
      const id = Number(req.params?.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json(createErrorResponse(req.t('users.invalidId')));
      }

      // Somebody who does not work here answers as nonexistent, never as
      // forbidden: "you may not touch this operator" would confirm to whoever
      // asked that the id belongs to a real person at another provider.
      const membership = await TenantUser.find(tenantId, id);
      const user = membership ? await User.findById(id) : null;
      if (!membership || !user) {
        return res.status(404).json(createErrorResponse(req.t('users.notFound')));
      }

      const nextRole = req.body?.role;
      const nextPassword = req.body?.password;
      const nextUsername = req.body?.username === undefined ? undefined : normalizeUsername(req.body.username);
      const nextEmail = req.body?.email === undefined ? undefined : User.normalizeEmail(req.body.email);
      if (nextRole === undefined && nextPassword === undefined
        && nextUsername === undefined && nextEmail === undefined) {
        return res.status(400).json(
          createErrorResponse(req.t('users.nothingToUpdate'))
        );
      }

      // A senha de um `owner` é dele (ou de outro `owner`) para trocar. Sem
      // isto, um `admin` definia a senha do dono e entrava como ele — tomava a
      // conta pela porta ao lado das que já estão fechadas (papel, vínculo,
      // 2FA). Conferido ANTES de qualquer escrita: um PATCH com papel e senha
      // juntos não pode trocar o papel e só depois recusar a senha.
      if (nextPassword !== undefined
        && presentRole(membership.role) === 'owner'
        && presentRole(req.user.role) !== 'owner') {
        return res.status(403).json(
          createErrorResponse(req.t('users.ownerOnly'))
        );
      }
      // A própria senha se troca pelo perfil, que pede a senha atual. Por
      // aqui bastava o token de acesso: quem roubasse um de uma hora definia
      // uma senha nova e ficava com a conta.
      if (nextPassword !== undefined && id === req.user.userId) {
        return res.status(400).json(
          createErrorResponse(req.t('users.passwordSelf'), null, 'password_self')
        );
      }
      // Quem administra a plataforma entra no console com esta mesma senha.
      // Deixar um provedor defini-la seria entregar a ele o console inteiro —
      // todos os provedores, personificação, cobrança. A mesma regra do
      // `resetMfa`, e também antes de qualquer escrita.
      if (nextPassword !== undefined && await PlatformAdmin.has(id)) {
        return res.status(409).json(
          createErrorResponse(req.t('users.passwordPlatform'), null, 'password_platform')
        );
      }

      // Usuário e e-mail são o LOGIN da pessoa, e a pessoa é uma só em todos os
      // provedores. As mesmas portas fechadas da senha, antes de qualquer
      // escrita: dono só por dono, a si mesmo pelo perfil, quem trabalha em
      // outro provedor ou administra a plataforma só pela própria mão — senão
      // trocar o e-mail de alguém seria o caminho para tomar a conta dela.
      const trocaLogin = nextUsername !== undefined || nextEmail !== undefined;
      let loginMudou = false;
      // Os fatos que decidem a recusa são lidos SEMPRE, e o corpo da requisição
      // só escolhe se a recusa vale — nunca se a pergunta é feita. É a mesma
      // decisão de antes, escrita de modo que um valor do usuário não controle
      // uma consulta de segurança (e o CodeQL não precise adivinhar isso).
      const [daPlataforma, vinculos, conflitoLogin] = await Promise.all([
        PlatformAdmin.has(id),
        TenantUser.listForUser(id),
        User.loginConflict({
          username: nextUsername === undefined || nextUsername === user.username ? null : nextUsername,
          email: nextEmail === undefined || nextEmail === (user.email ?? null) ? null : nextEmail,
          exceptId: id
        })
      ]);
      const problemaLogin = (() => {
        if (presentRole(membership.role) === 'owner' && presentRole(req.user.role) !== 'owner') {
          return { status: 403, key: 'users.ownerOnly' };
        }
        if (id === req.user.userId) return { status: 400, key: 'users.loginSelf', code: 'login_self' };
        if (daPlataforma) return { status: 409, key: 'users.loginPlatform', code: 'login_platform' };
        if (vinculos.length > 1) return { status: 409, key: 'users.loginElsewhere', code: 'login_elsewhere' };
        // Só o valor NOVO: o nome que a pessoa já tem (com `@`, de antes desta
        // regra) não é recusado quando o PATCH o repete.
        const nomeRuim = nextUsername !== undefined && nextUsername !== user.username
          ? usernameProblem(nextUsername)
          : (nextUsername !== undefined ? usernameLengthProblem(nextUsername) : null);
        if (nomeRuim) {
          return { status: 400, key: nomeRuim };
        }
        if (nextEmail !== undefined && (!nextEmail || !isValidEmail(nextEmail))) {
          return { status: 400, key: 'auth.emailInvalid' };
        }
        if (conflitoLogin) return { status: 409, key: 'users.loginUnavailable' };
        return null;
      })();
      if (trocaLogin && problemaLogin) {
        return res.status(problemaLogin.status).json(
          createErrorResponse(req.t(problemaLogin.key), null, problemaLogin.code)
        );
      }

      if (nextRole !== undefined) {
        if (!ROLES.includes(nextRole)) {
          return res.status(400).json(
            createErrorResponse(req.t('users.roleInvalid', { roles: ROLES.join(', ') }))
          );
        }
        // Só um `owner` mexe no papel de `owner` — para dar e para tirar. Sem
        // isto, um `admin` promoveria a si mesmo ao papel de cima com um PATCH,
        // e a distinção entre os dois não existiria de fato. 403 e não 404: o
        // operador alvo está na mesma equipe de quem pergunta, e a resposta não
        // revela nada que quem trabalha ali já não veja na tela.
        const mexeEmOwner = nextRole === 'owner' || presentRole(membership.role) === 'owner';
        if (mexeEmOwner && presentRole(req.user.role) !== 'owner') {
          return res.status(403).json(
            createErrorResponse(req.t('users.ownerOnly'))
          );
        }
        // Rebaixar-se a si mesmo abaixo de quem administra a equipe é sair pela
        // porta e deixar a chave dentro: a pessoa perde a própria tela de
        // operadores no mesmo request. A condição é a CAPACIDADE e não o nome
        // do papel — um `owner` virando `admin` continua administrando e passa
        // direto, que é o que se quer.
        if (id === req.user.userId && !roleHas(nextRole, 'operators.manage')) {
          return res.status(409).json(
            createErrorResponse(req.t('users.ownAdminRole'))
          );
        }
        // Losing the last administrator would leave THIS provider unmanageable.
        // Counted over the whole deployment, as it was before memberships
        // existed, this guard was wrong in both directions at once: another
        // ISP's administrators kept this one from demoting its last, and this
        // one's last could go while the count stayed positive on somebody
        // else's staff.
        //
        // Inalcançável por esta rota como ela está, e mantido de propósito:
        // `requirePermission('operators.manage')` garante que quem pede já
        // administra AQUI, então um alvo que também administra faz a conta ser
        // dois. É o invariante que importa, não o ramo — o dia em que `tech`
        // puder mexer na equipe, é isto que impede o provedor de ficar trancado
        // por fora, e nada mais impediria.
        if (roleHas(membership.role, 'operators.manage')
          && !roleHas(nextRole, 'operators.manage')
          && await TenantUser.countByRoles(tenantId, ADMINISTRADORES) <= 1) {
          return res.status(409).json(
            createErrorResponse(req.t('users.lastAdmin'))
          );
        }
        await TenantUser.setRole(tenantId, id, nextRole);
        await applyRoleSideEffects(id, nextRole, tenantId);
        // Os convites em aberto que ela cunhou e que o papel novo não cunharia
        // morrem junto: o aceite já os recusaria, mas a tela os mostraria
        // abertos.
        await TenantInvite.revokeUngrantableBy(id, tenantId);
        await AuditLog.fromRequest(req, {
          action: AuditLog.ACTIONS.OPERATOR_ROLE_CHANGED,
          subjectType: 'tenant_user',
          subjectId: id,
          detail: { username: user.username, from: presentRole(membership.role), to: nextRole }
        });
      }

      if (nextPassword !== undefined) {
        const password = String(nextPassword);
        const senhaRuim = newPasswordProblem(password, { username: user.username, email: user.email });
        if (senhaRuim) {
          return res.status(400).json(
            createErrorResponse(req.t(senhaRuim.key), null, senhaRuim.code)
          );
        }
        // A person has one password, for every provider they work for. Setting
        // it here for somebody who also works elsewhere would be this provider
        // handing itself a login at another one, so that is refused rather than
        // done quietly; the person changes their own password from their
        // profile, which reaches all of their providers at once and is theirs
        // to do.
        if ((await TenantUser.listForUser(id)).length > 1) {
          return res.status(409).json(
            createErrorResponse(req.t('users.passwordElsewhere'))
          );
        }
        // updatePassword also revokes the operator's existing sessions.
        await User.updatePassword(id, await bcrypt.hash(password, BCRYPT_ROUNDS));
        await AuditLog.fromRequest(req, {
          action: AuditLog.ACTIONS.OPERATOR_PASSWORD_SET,
          subjectType: 'tenant_user',
          subjectId: id,
          detail: { username: user.username }
        });
      }

      if (trocaLogin) {
        const campos = [];
        if (nextUsername !== undefined && nextUsername !== user.username) {
          await User.updateUsername(id, nextUsername);
          campos.push('username');
        }
        if (nextEmail !== undefined && nextEmail !== (user.email ?? null)) {
          await User.updateEmail(id, nextEmail);
          campos.push('email');
        }
        if (campos.length) {
          loginMudou = true;
          // O login mudou: as sessões abertas com o antigo caem.
          await User.revokeSessions(id);
          await AuditLog.fromRequest(req, {
            action: AuditLog.ACTIONS.OPERATOR_UPDATED,
            subjectType: 'tenant_user',
            subjectId: id,
            detail: { fields: campos }
          });
        }
      }

      const updated = await User.findById(id);
      const current = await TenantUser.find(tenantId, id);
      return res.json(createResponse(req.t('users.updated'), {
        user: present({ ...updated, role: current?.role }, null),
        loginChanged: loginMudou
      }));
    } catch (error) {
      console.error('Update user error:', error);
      return res.status(500).json(
        createErrorResponse(req.t('users.updateFailed'), error.message)
      );
    }
  }

  /**
   * Quem pode ver/editar o cadastro de `id`: a própria pessoa, ou quem
   * administra a equipe (`operators.manage`) — e o cadastro de um `owner` só o
   * próprio ou outro `owner`, a mesma régua do papel e da senha. Quem não é
   * daqui responde como inexistente.
   *
   * Devolve `{ membership, user }` ou escreve a recusa e devolve null.
   */
  static async profileTarget(req, res) {
    const tenantId = tenantOf(req);
    const id = Number(req.params?.id);
    if (!Number.isInteger(id)) {
      res.status(400).json(createErrorResponse(req.t('users.invalidId')));
      return null;
    }
    const self = id === req.user.userId;
    if (!self && !roleHas(req.user.role, 'operators.manage')) {
      res.status(403).json(createErrorResponse(req.t('auth.insufficientPermissions')));
      return null;
    }
    const membership = await TenantUser.find(tenantId, id);
    const user = membership ? await User.findById(id) : null;
    if (!membership || !user) {
      res.status(404).json(createErrorResponse(req.t('users.notFound')));
      return null;
    }
    if (!self && presentRole(membership.role) === 'owner' && presentRole(req.user.role) !== 'owner') {
      res.status(403).json(createErrorResponse(req.t('users.ownerOnly')));
      return null;
    }
    return { id, membership, user };
  }

  static async getProfile(req, res) {
    try {
      const alvo = await UsersController.profileTarget(req, res);
      if (!alvo) return undefined;
      const profile = await OperatorProfile.get(alvo.id);
      return res.json(createResponse(null, {
        profile: profile ?? { userId: alvo.id, profileComplete: false }
      }));
    } catch (error) {
      console.error('Get operator profile error:', error);
      return res.status(500).json(createErrorResponse(req.t('users.profile.loadFailed'), error.message));
    }
  }

  static async updateProfile(req, res) {
    try {
      // A personificação (suporte da plataforma) não edita dado pessoal da equipe.
      if (req.user.impersonation) {
        return res.status(403).json(createErrorResponse(req.t('auth.impersonationReadOnly'), null, 'impersonation_read_only'));
      }
      const alvo = await UsersController.profileTarget(req, res);
      if (!alvo) return undefined;

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { values, cpf, error } = validateProfileInput(body);
      if (error) {
        return res.status(400).json(createErrorResponse(req.t(error.key), null, error.code));
      }
      if (!Object.keys(values).length && cpf === undefined) {
        return res.status(400).json(createErrorResponse(req.t('users.nothingToUpdate')));
      }
      if (cpf) {
        // Aviso de CPF repetido na equipe. Nomeia só que já existe — não quem.
        if (await OperatorProfile.findCpfConflict(cpf, alvo.id)) {
          return res.status(409).json(createErrorResponse(req.t('users.profile.cpfInUse'), null, 'cpf_in_use'));
        }
      }

      const campos = await OperatorProfile.upsert(alvo.id, values, cpf);
      if (campos.length) {
        // Campos, nunca valores: a trilha não pode virar uma segunda cópia do CPF.
        await AuditLog.fromRequest(req, {
          action: AuditLog.ACTIONS.OPERATOR_PROFILE_UPDATED,
          subjectType: 'tenant_user',
          subjectId: alvo.id,
          detail: { fields: campos }
        });
      }
      return res.json(createResponse(req.t('users.profile.saved'), {
        profile: await OperatorProfile.get(alvo.id)
      }));
    } catch (error) {
      console.error('Update operator profile error:', error);
      return res.status(500).json(createErrorResponse(req.t('users.profile.saveFailed'), error.message));
    }
  }

  /** `PUT /users/:id/avatar` — `{ image: "data:image/jpeg;base64,…" }`. As mesmas regras do cadastro. */
  static async setAvatar(req, res) {
    try {
      if (req.user.impersonation) {
        return res.status(403).json(createErrorResponse(req.t('auth.impersonationReadOnly'), null, 'impersonation_read_only'));
      }
      const alvo = await UsersController.profileTarget(req, res);
      if (!alvo) return undefined;
      const parsed = parseAvatarDataUrl(req.body?.image);
      if (parsed.error) {
        return res.status(parsed.error.status).json(createErrorResponse(req.t(parsed.error.key), null, parsed.error.code));
      }
      await OperatorProfile.setAvatar(alvo.id, parsed);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.OPERATOR_PROFILE_UPDATED,
        subjectType: 'tenant_user',
        subjectId: alvo.id,
        detail: { fields: ['avatar'] }
      });
      return res.json(createResponse(req.t('users.profile.avatarSaved'), {
        profile: await OperatorProfile.get(alvo.id)
      }));
    } catch (error) {
      console.error('Set operator avatar error:', error);
      return res.status(500).json(createErrorResponse(req.t('users.profile.saveFailed'), error.message));
    }
  }

  static async removeAvatar(req, res) {
    try {
      if (req.user.impersonation) {
        return res.status(403).json(createErrorResponse(req.t('auth.impersonationReadOnly'), null, 'impersonation_read_only'));
      }
      const alvo = await UsersController.profileTarget(req, res);
      if (!alvo) return undefined;
      const mudou = await OperatorProfile.removeAvatar(alvo.id);
      if (mudou) {
        await AuditLog.fromRequest(req, {
          action: AuditLog.ACTIONS.OPERATOR_PROFILE_UPDATED,
          subjectType: 'tenant_user',
          subjectId: alvo.id,
          detail: { fields: ['avatar'] }
        });
      }
      return res.json(createResponse(req.t('users.profile.avatarRemoved'), {
        profile: await OperatorProfile.get(alvo.id)
      }));
    } catch (error) {
      console.error('Remove operator avatar error:', error);
      return res.status(500).json(createErrorResponse(req.t('users.profile.saveFailed'), error.message));
    }
  }

  /**
   * Ends the membership. The person stays.
   *
   * They may work for another provider, and their name is on history that
   * points at `users.id` — who sent that message, who revoked that opt-out, who
   * created that campaign. Deleting the row would blank all of it (the foreign
   * keys are ON DELETE SET NULL) at another provider as well as here.
   */
  static async remove(req, res) {
    try {
      const tenantId = tenantOf(req);
      const id = Number(req.params?.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json(createErrorResponse(req.t('users.invalidId')));
      }
      if (id === req.user.userId) {
        return res.status(409).json(
          createErrorResponse(req.t('users.deleteSelf'))
        );
      }
      const membership = await TenantUser.find(tenantId, id);
      if (!membership) {
        return res.status(404).json(createErrorResponse(req.t('users.notFound')));
      }
      // A mesma regra do PATCH, e ela precisa estar nos dois: encerrar o
      // vínculo de um `owner` é estritamente pior que rebaixá-lo, e proteger só
      // a promoção deixaria um `admin` conseguindo pela porta ao lado
      // exatamente o que a outra recusa — tirar o dono do provedor de cena.
      if (presentRole(membership.role) === 'owner' && presentRole(req.user.role) !== 'owner') {
        return res.status(403).json(
          createErrorResponse(req.t('users.ownerOnly'))
        );
      }
      // Same invariant as the demotion above, and unreachable for the same
      // reason: the caller is an administrator here, so removing a different
      // one leaves at least themselves.
      if (roleHas(membership.role, 'operators.manage')
        && await TenantUser.countByRoles(tenantId, ADMINISTRADORES) <= 1) {
        return res.status(409).json(
          createErrorResponse(req.t('users.lastAdmin'))
        );
      }

      await endMembership(tenantId, id);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.OPERATOR_REMOVED,
        subjectType: 'tenant_user',
        subjectId: id,
        detail: { role: presentRole(membership.role) }
      });
      return res.json(createResponse(req.t('users.deleted'), { id }));
    } catch (error) {
      console.error('Delete user error:', error);
      return res.status(500).json(
        createErrorResponse(req.t('users.deleteFailed'), error.message)
      );
    }
  }

  /**
   * Desliga o 2FA de alguém da equipe que perdeu o celular e os códigos.
   *
   * As regras são as da troca de senha pela equipe, logo acima, pelo mesmo
   * motivo — o 2FA, como a senha, é da PESSOA:
   * - quem não é daqui responde como inexistente;
   * - quem trabalha também em outro provedor é recusado: desligar aqui
   *   desligaria a proteção dela lá, e este provedor não decide por aquele;
   * - o 2FA de um `owner` só um `owner` desliga — senão um `admin` tiraria o
   *   segundo fator do dono e, com a troca de senha ao lado, tomaria a conta;
   * - quem opera a plataforma é recusado: o 2FA dela protege o console;
   * - a si mesmo, não: o cartão da própria conta faz isso com senha e código.
   * Nesses casos, o comando do servidor (`skygenpanel reset-mfa`) é a saída.
   */
  static async resetMfa(req, res) {
    try {
      const tenantId = tenantOf(req);
      const id = Number(req.params?.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json(createErrorResponse(req.t('users.invalidId')));
      }
      if (id === req.user.userId) {
        return res.status(400).json(createErrorResponse(req.t('users.mfaResetSelf')));
      }
      const membership = await TenantUser.find(tenantId, id);
      const user = membership ? await User.findById(id) : null;
      if (!membership || !user) {
        return res.status(404).json(createErrorResponse(req.t('users.notFound')));
      }
      if (presentRole(membership.role) === 'owner' && presentRole(req.user.role) !== 'owner') {
        return res.status(403).json(createErrorResponse(req.t('users.ownerOnly')));
      }
      if ((await TenantUser.listForUser(id)).length > 1) {
        return res.status(409).json(createErrorResponse(req.t('users.mfaElsewhere'), null, 'mfa_elsewhere'));
      }
      if (await PlatformAdmin.has(id)) {
        return res.status(409).json(createErrorResponse(req.t('users.mfaPlatform'), null, 'mfa_platform'));
      }
      if (!user.totp_enabled_at) {
        return res.status(409).json(createErrorResponse(req.t('auth.mfaNotEnabled'), null, 'mfa_not_enabled'));
      }

      await MfaService.resetForUser(id);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.OPERATOR_MFA_RESET,
        subjectType: 'tenant_user',
        subjectId: id,
        detail: { username: user.username }
      });
      return res.json(createResponse(req.t('users.mfaReset'), { id, mfaEnabled: false }));
    } catch (error) {
      console.error('Reset MFA error:', error);
      return res.status(500).json(
        createErrorResponse(req.t('users.updateFailed'), error.message)
      );
    }
  }
}

export default UsersController;
