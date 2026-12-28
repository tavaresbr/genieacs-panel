import Setting from '../models/Setting.js';
import { WaError } from './whatsappConfigService.js';

/**
 * Planos por cidade no formulário de cadastro da indicação: para cada cidade,
 * quais planos do SGP aparecem, com nome amigável, descrição, valor e desconto.
 * Fica em `settings` (JSON), uma linha por provedor. Sem nenhuma cidade, o
 * formulário se comporta como antes (todos os planos do SGP).
 */
export const CATALOG_KEY = 'referral_plan_catalog';

export const LIMITS = Object.freeze({
  cities: 40,
  plansPerCity: 30,
  cityName: 80,
  label: 60,
  description: 120,
  maxPriceCents: 1_000_000,
  // `settings.value` é TEXT (64 KB no MySQL): o JSON salvo nunca passa disso.
  maxJsonBytes: 60_000
});

const invalid = (key, code, status = 400) => new WaError(key, { code, status });
const invalidCatalog = () => invalid('whatsapp.referral.invalidCatalog', 'invalid_catalog');

/**
 * A cidade como o servidor compara: minúsculas, sem acento, espaços colapsados.
 * O formulário público usa a mesma regra (`frontend/src/lib/referral-plan-catalog.ts`).
 */
export function normalizeCity(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanText = (value) => value.replace(/\s+/g, ' ').trim();

/**
 * Valida e normaliza o corpo (`cities`). Só texto, número inteiro e booleano
 * entram; qualquer outra forma é `invalid_catalog`. `sgpPlans` é a lista do
 * SGP: quando não vazia, o `planId` precisa estar nela.
 */
export function validateCatalog(rawCities, sgpPlans = []) {
  if (!Array.isArray(rawCities) || rawCities.length > LIMITS.cities) throw invalidCatalog();
  const knownIds = new Set(sgpPlans.map((plan) => String(plan.id)));
  const seenCities = new Set();
  const cities = [];

  for (const rawCity of rawCities) {
    if (!isPlainObject(rawCity) || typeof rawCity.name !== 'string' || !Array.isArray(rawCity.plans)) throw invalidCatalog();
    const name = cleanText(rawCity.name);
    if (name.length < 1 || name.length > LIMITS.cityName) throw invalidCatalog();
    const key = normalizeCity(name);
    if (!key) throw invalidCatalog();
    if (seenCities.has(key)) throw invalid('whatsapp.referral.duplicateCity', 'duplicate_city');
    seenCities.add(key);
    if (rawCity.plans.length > LIMITS.plansPerCity) throw invalidCatalog();

    const seenPlans = new Set();
    let featuredTaken = false;
    const plans = [];
    for (const rawPlan of rawCity.plans) {
      if (!isPlainObject(rawPlan)
        || typeof rawPlan.planId !== 'string'
        || typeof rawPlan.label !== 'string'
        || (rawPlan.description !== undefined && typeof rawPlan.description !== 'string')
        || (rawPlan.featured !== undefined && typeof rawPlan.featured !== 'boolean')) {
        throw invalidCatalog();
      }
      const planId = rawPlan.planId.trim();
      const label = cleanText(rawPlan.label);
      const description = cleanText(rawPlan.description ?? '');
      if (!planId || planId.length > 64 || label.length < 1 || label.length > LIMITS.label || description.length > LIMITS.description) {
        throw invalidCatalog();
      }
      if (seenPlans.has(planId)) throw invalidCatalog();
      seenPlans.add(planId);
      if (knownIds.size > 0 && !knownIds.has(planId)) throw invalid('whatsapp.referral.invalidCatalogPlan', 'invalid_plan');

      const { priceCents, discountCents } = rawPlan;
      if (typeof priceCents !== 'number' || typeof discountCents !== 'number'
        || !Number.isSafeInteger(priceCents) || !Number.isSafeInteger(discountCents)
        || priceCents < 0 || priceCents > LIMITS.maxPriceCents
        || discountCents < 0 || discountCents > priceCents) {
        throw invalid('whatsapp.referral.invalidPrice', 'invalid_price');
      }
      // No máximo um destaque por cidade: fica o primeiro.
      const featured = rawPlan.featured === true && !featuredTaken;
      if (featured) featuredTaken = true;
      plans.push({ planId, label, description, priceCents, discountCents, featured });
    }
    cities.push({ name, plans });
  }
  if (Buffer.byteLength(JSON.stringify({ cities }), 'utf8') > LIMITS.maxJsonBytes) throw invalidCatalog();
  return { cities };
}

/** Saneamento tolerante do que já está salvo: descarta só o item inválido; não revalida quantidades. */
function sanitizeCatalog(rawCities) {
  const cities = [];
  const seen = new Set();
  for (const rawCity of rawCities) {
    if (!isPlainObject(rawCity) || !Array.isArray(rawCity.plans)) continue;
    const plans = [];
    const planIds = new Set();
    let featuredTaken = false;
    for (const rawPlan of rawCity.plans) {
      try {
        const [city] = validateCatalog([{ name: typeof rawCity.name === 'string' ? rawCity.name : '', plans: [rawPlan] }], []).cities;
        const [plan] = city.plans;
        if (planIds.has(plan.planId)) continue;
        planIds.add(plan.planId);
        plan.featured = plan.featured && !featuredTaken;
        if (plan.featured) featuredTaken = true;
        plans.push(plan);
      } catch {
        // item inválido: fica de fora
      }
    }
    let name;
    try {
      [{ name }] = validateCatalog([{ name: rawCity.name, plans: [] }], []).cities;
    } catch {
      continue;
    }
    const key = normalizeCity(name);
    if (seen.has(key)) continue;
    seen.add(key);
    cities.push({ name, plans });
  }
  return { cities };
}

class ReferralPlanCatalogService {
  /**
   * O catálogo salvo (ou vazio). JSON ilegível vira catálogo vazio, com aviso
   * no log (sem dado do provedor); JSON legível é saneado item a item: só o
   * que não passa na validação sai, o resto fica.
   */
  static async get() {
    const raw = await Setting.getByKey(CATALOG_KEY);
    if (!raw) return { cities: [] };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      console.warn('Referral plan catalog is unreadable; treating it as empty');
      return { cities: [] };
    }
    if (!isPlainObject(parsed) || !Array.isArray(parsed.cities)) {
      console.warn('Referral plan catalog has an unexpected shape; treating it as empty');
      return { cities: [] };
    }
    return sanitizeCatalog(parsed.cities);
  }

  /**
   * Salva (substitui tudo). Planos que já estavam salvos na mesma cidade e não
   * existem mais no SGP saem em silêncio (contados em `dropped`); um `planId`
   * novo que o SGP não conhece segue sendo `invalid_plan`.
   */
  static async save(rawCities, sgpPlans) {
    let dropped = 0;
    let candidate = rawCities;
    if (sgpPlans.length > 0 && Array.isArray(rawCities)) {
      const known = new Set(sgpPlans.map((plan) => String(plan.id)));
      const previous = new Map((await this.get()).cities.map((city) => [normalizeCity(city.name), new Set(city.plans.map((plan) => plan.planId))]));
      candidate = rawCities.map((city) => {
        if (!isPlainObject(city) || typeof city.name !== 'string' || !Array.isArray(city.plans)) return city;
        const before = previous.get(normalizeCity(city.name));
        if (!before) return city;
        const plans = city.plans.filter((plan) => {
          const stale = isPlainObject(plan) && typeof plan.planId === 'string' && !known.has(plan.planId.trim()) && before.has(plan.planId.trim());
          if (stale) dropped += 1;
          return !stale;
        });
        return { ...city, plans };
      });
    }
    const catalog = validateCatalog(candidate, sgpPlans);
    await Setting.upsert(CATALOG_KEY, JSON.stringify(catalog));
    return { catalog, dropped };
  }

  /**
   * O que o formulário público recebe: só os planos cujo `planId` ainda existe
   * no SGP; cidade sem plano restante sai. `finalCents` = valor − desconto.
   */
  static publicCatalog(catalog, sgpPlans) {
    const known = new Set(sgpPlans.map((plan) => String(plan.id)));
    const cities = [];
    for (const city of catalog.cities) {
      const plans = city.plans
        .filter((plan) => known.has(plan.planId))
        .map((plan) => ({
          id: plan.planId,
          label: plan.label,
          description: plan.description,
          priceCents: plan.priceCents,
          discountCents: plan.discountCents,
          finalCents: plan.priceCents - plan.discountCents,
          featured: plan.featured
        }));
      if (plans.length > 0) cities.push({ name: city.name, plans });
    }
    return { cities };
  }

  /**
   * A oferta de um plano numa cidade, ou o motivo da recusa:
   * `{ ok: true, plan }`, ou `{ ok: false, code: 'city_not_served' | 'plan_not_available' }`.
   */
  static offerFor(publicCatalog, city, planId) {
    const key = normalizeCity(city);
    const found = key ? publicCatalog.cities.find((entry) => normalizeCity(entry.name) === key) : null;
    if (!found) return { ok: false, code: 'city_not_served' };
    const plan = typeof planId === 'string' ? found.plans.find((entry) => entry.id === planId.trim()) : null;
    if (!plan) return { ok: false, code: 'plan_not_available' };
    return { ok: true, plan };
  }
}

export default ReferralPlanCatalogService;
