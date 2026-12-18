import { getDb, tdb } from '../../config/database.js';

export const SATISFACTION_COLUMNS = Object.freeze([
  { header: 'Atendente', field: 'agent' },
  { header: 'Respostas', field: 'answered' },
  { header: 'Nota média', field: 'avg' },
  { header: 'Comentários', field: 'comments' }
]);

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Satisfação do atendimento: a nota de 1 a 5 que o assinante dá ao fim de uma
 * conversa (`wa_satisfaction`), por atendente. Não é NPS (0 a 10).
 */
export async function satisfactionReport({ days = 90, now = new Date() } = {}) {
  const since = new Date(now.getTime() - days * 86_400_000);
  const asked = await tdb('wa_satisfaction').where('asked_at', '>=', since).where('asked_at', '<', now).select('agent_user_id', 'status', 'score');
  const answered = asked.filter((r) => r.status === 'answered' && Number(r.score) >= 1);
  const distribution = [1, 2, 3, 4, 5].map((score) => ({ score, count: answered.filter((r) => Number(r.score) === score).length }));
  const comments = await tdb('wa_satisfaction').where('asked_at', '>=', since).where('asked_at', '<', now).whereNotNull('comment')
    .where('comment', '<>', '').select('agent_user_id');
  const commentsBy = new Map();
  for (const c of comments) commentsBy.set(c.agent_user_id ?? 0, (commentsBy.get(c.agent_user_id ?? 0) ?? 0) + 1);

  const by = new Map();
  for (const r of answered) {
    const k = r.agent_user_id ?? 0;
    const acc = by.get(k) ?? { id: k, answered: 0, sum: 0 };
    acc.answered += 1;
    acc.sum += Number(r.score);
    by.set(k, acc);
  }
  const ids = [...by.keys()].filter(Boolean);
  const names = ids.length ? await getDb()('users').whereIn('id', ids).select('id', 'username') : [];
  const nameOf = new Map(names.map((u) => [u.id, u.username]));
  const rows = [...by.values()]
    .map((a) => ({
      agent: a.id ? (nameOf.get(a.id) ?? `#${a.id}`) : '',
      answered: a.answered,
      avg: round1(a.sum / a.answered),
      comments: commentsBy.get(a.id) ?? 0
    }))
    .sort((a, b) => b.answered - a.answered);
  const total = answered.reduce((n, r) => n + Number(r.score), 0);
  return {
    summary: {
      asked: asked.length,
      answered: answered.length,
      responsePct: asked.length ? Math.round((answered.length / asked.length) * 100) : 0,
      avg: answered.length ? round1(total / answered.length) : 0,
      distribution
    },
    rows
  };
}
