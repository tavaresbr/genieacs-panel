import { tdb } from '../config/database.js';
import SgpClient from '../models/SgpClient.js';
import ContactProfileService, { ContactProfileError, checkField, shownValue } from './contactProfileService.js';
import { CITY_MAX_LENGTH, stateCodeOf } from './serviceCitiesService.js';
import WaContactService from './waContactService.js';
import { normalizarTelefoneBr } from '../utils/wa/waDestino.js';
import { toCsvWith } from '../utils/csv.js';
import { isValidCnpj, isValidCpf } from '../utils/taxId.js';

/** The largest spreadsheet the import reads: well over the biggest base this panel serves. */
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
const IMPORT_MAX_ROWS = 20000;
/** How many changed rows the preview lists one by one; the counts cover all of them. */
const PREVIEW_ROWS = 200;

/**
 * The columns of the spreadsheet, in order. The header is Portuguese because
 * the people opening it in Excel read Portuguese; the import also accepts the
 * field name itself (`name`, `street`…), so a sheet built by a script works.
 *
 * `editable` columns are the ones an import may change; the rest come from the
 * SGP (or the panel) and are there to be read.
 */
const COLUMNS = [
  { field: 'key', header: 'Chave' },
  { field: 'contract', header: 'Contrato' },
  { field: 'name', header: 'Nome', editable: true },
  { field: 'personType', header: 'Tipo', editable: true },
  { field: 'document', header: 'CPF/CNPJ', editable: true },
  { field: 'birthDate', header: 'Nascimento', editable: true },
  { field: 'gender', header: 'Sexo', editable: true },
  { field: 'street', header: 'Logradouro', address: true },
  { field: 'number', header: 'Número', address: true },
  { field: 'complement', header: 'Complemento', address: true },
  { field: 'district', header: 'Bairro', address: true },
  { field: 'city', header: 'Cidade', address: true },
  { field: 'state', header: 'UF', address: true },
  { field: 'zip', header: 'CEP', address: true },
  { field: 'reference', header: 'Referência', address: true },
  { field: 'whatsappPhone', header: 'WhatsApp', editable: true },
  { field: 'phones', header: 'Telefones', editable: true, list: true },
  { field: 'emails', header: 'E-mails', editable: true, list: true },
  { field: 'plan', header: 'Plano' },
  { field: 'dueDay', header: 'Vencimento' },
  { field: 'status', header: 'Situação' },
  { field: 'hasDevice', header: 'Tem ONT' },
  { field: 'notes', header: 'Observações', editable: true }
];

const ADDRESS_PARTS = COLUMNS.filter((column) => column.address).map((column) => column.field);
const LIST_SEPARATOR = ', ';

function sheetError(key, vars = null, status = 400) {
  return new ContactProfileError(key, { code: key.split('.').pop(), status, vars });
}

// ── CSV ───────────────────────────────────────────────────────────────────

/** A CSV as Excel in Portuguese opens it — the rules live in `utils/csv.js`. */
export function toCsv(rows) {
  return toCsvWith(COLUMNS, rows);
}

/**
 * Parses a CSV the way Excel and LibreOffice write one: quoted cells with
 * doubled quotes, line breaks inside quotes, and `;` or `,` as the separator —
 * whichever the header line uses.
 */
export function parseCsv(text) {
  const source = String(text ?? '').replace(/^﻿/, '');
  const firstLine = source.split(/\r?\n/, 1)[0] ?? '';
  const separator = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === separator) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((value) => value.trim() !== ''));
}

function normalizeHeader(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
}

const HEADER_INDEX = new Map(COLUMNS.flatMap((column) => [
  [normalizeHeader(column.header), column],
  [normalizeHeader(column.field), column]
]));

function unescapeCell(value) {
  const text = String(value ?? '').trim();
  return /^'[=+\-@]/.test(text) ? text.slice(1) : text;
}

/** A value as the comparison sees it: object keys sorted, an address's one-line form as its street. */
function comparable(field, value) {
  let shaped = value ?? null;
  if (field === 'address' && shaped) {
    const { line, ...parts } = shaped;
    shaped = line && !parts.street ? { ...parts, street: line } : parts;
    // "Pará" no SGP e "PA" na planilha são o mesmo estado, não uma mudança.
    if (shaped.state) shaped = { ...shaped, state: stateCodeOf(shaped.state) ?? shaped.state };
  }
  if (shaped && typeof shaped === 'object' && !Array.isArray(shaped)) {
    return JSON.stringify(Object.fromEntries(Object.entries(shaped).sort(([a], [b]) => a.localeCompare(b))));
  }
  return JSON.stringify(shaped);
}

const splitList = (value) => String(value ?? '').split(/[,;\n]+/).map((item) => item.trim()).filter(Boolean);

/**
 * Identificadores que o Excel transforma em número ao reabrir o CSV. Um
 * WhatsApp de 13 dígitos volta como `5,59399E+12` — os dígitos do fim já se
 * perderam, não há o que recuperar — e um CPF perde o zero da frente.
 */
const NUMERIC_ID_FIELDS = ['document', 'whatsappPhone', 'phones', 'zip'];
const SCIENTIFIC = /^-?\d+(?:[.,]\d+)?E[+-]?\d+$/i;

/**
 * As células de uma linha, antes de servirem de chave ou de edição. Notação
 * científica é tratada como célula vazia (fica o que já está gravado, em vez
 * de gravar um número truncado); o zero que o Excel tirou do CPF (10 dígitos)
 * e do CNPJ (13) volta.
 */
function repairExcelCells(cells) {
  const repaired = { ...cells };
  for (const field of NUMERIC_ID_FIELDS) {
    if (SCIENTIFIC.test(String(repaired[field] ?? '').trim())) delete repaired[field];
  }
  if (repaired.document) {
    const digits = String(repaired.document).replace(/\D/g, '');
    if (digits.length === 10 || digits.length === 13) repaired.document = `0${digits}`;
  }
  return repaired;
}

/** CPF ou CNPJ com os verificadores certos. */
const validDocument = (digits) => isValidCpf(digits) || isValidCnpj(digits);

// ── O que a prévia lê, em lote ────────────────────────────────────────────

const LOOKUP_CHUNK = 500;

/** `whereIn` em lotes (o teto de variáveis do SQLite), na ordem de `id`. */
async function rowsWhereIn(table, column, values) {
  const unique = [...new Set(values)];
  const rows = [];
  for (let i = 0; i < unique.length; i += LOOKUP_CHUNK) {
    // eslint-disable-next-line no-await-in-loop -- poucos lotes
    rows.push(...await tdb(table).whereIn(column, unique.slice(i, i + LOOKUP_CHUNK)));
  }
  return rows.sort((a, b) => Number(a.id) - Number(b.id));
}

/** A primeira linha (menor `id`) de cada valor da coluna. */
function firstBy(rows, column) {
  const map = new Map();
  for (const row of rows) {
    const key = row[column] === null || row[column] === undefined ? null : String(row[column]);
    if (key !== null && !map.has(key)) map.set(key, row);
  }
  return map;
}

const CONTACT_KEY = /^c:(\d+)$/;

/**
 * As fichas que uma planilha toca, lidas de uma vez.
 *
 * `planRow` fazia, POR LINHA, as leituras de `ContactProfileService.rowFor`,
 * `clientFor` e `get` — de cinco a oito consultas, e a planilha aceita até
 * `IMPORT_MAX_ROWS` linhas. Aqui as mesmas perguntas viram poucas consultas
 * `whereIn` antes do laço, e cada método responde exatamente o que a consulta
 * avulsa responderia: o mesmo critério de busca e, onde ela pedia
 * `orderBy('id').first()`, a linha de menor `id`. A prévia não escreve nada,
 * então ler antes do laço vê o mesmo banco que ler dentro dele.
 *
 * Duas notas de fidelidade:
 *  - `tdb('sgp_links').where({ contract }).first()`, o vínculo do WhatsApp em
 *    `present`, não tinha `orderBy`; aqui é o de menor `id`, que é o que o
 *    índice `(tenant_id, contract)` da 0141 devolve primeiro.
 *  - Uma chave ou contrato da planilha que não casa exatamente cai na consulta
 *    avulsa de antes: a igualdade do MySQL ignora caixa e espaço à direita, um
 *    `Map` não. É a linha de erro ("não achei"), rara, e continua igual.
 */
export class SheetLookup {
  static async load(sheetCells) {
    const lookup = new SheetLookup();
    lookup.loaded = new WeakSet();
    const ids = [];
    const contracts = [];
    const documents = [];
    for (const cells of sheetCells) {
      const key = cells.key ? String(cells.key).trim() : null;
      const named = key || (cells.contract ? String(cells.contract).trim() : null);
      if (named) {
        const byId = named.match(CONTACT_KEY);
        if (byId) ids.push(Number.parseInt(byId[1], 10));
        else contracts.push(named);
        continue;
      }
      const digits = String(cells.document ?? '').replace(/\D/g, '');
      if (digits) documents.push(digits);
    }

    lookup.contactById = new Map((await rowsWhereIn('sgp_contacts', 'id', ids.filter((id) => id > 0)))
      .map((row) => [Number(row.id), row]));
    lookup.contactByContract = firstBy(await rowsWhereIn('sgp_contacts', 'contract', contracts), 'contract');
    lookup.linkByContract = firstBy(await rowsWhereIn('sgp_links', 'contract', contracts), 'contract');

    // O caminho do CPF/CNPJ de `findRow`: a ficha pelo documento, e dela a
    // linha de contato; ou a linha de contato pelo documento.
    const docClients = (await rowsWhereIn('sgp_clients', 'document', documents)).map((c) => SgpClient.parse(c));
    lookup.docClientByDocument = firstBy(docClients, 'document');
    const docClientIds = [...lookup.docClientByDocument.values()].map((client) => String(client.sgp_client_id));
    const byRef = await rowsWhereIn('sgp_contacts', 'client_ref', docClientIds);
    const byOwnId = (await rowsWhereIn('sgp_contacts', 'sgp_client_id', docClientIds)).filter((row) => row.contract === null);
    lookup.clientRowsByClient = new Map();
    for (const row of [...byRef, ...byOwnId].sort((a, b) => Number(a.id) - Number(b.id))) {
      for (const owner of [row.client_ref, row.contract === null ? row.sgp_client_id : null]) {
        if (owner === null || owner === undefined) continue;
        const k = String(owner);
        if (!lookup.clientRowsByClient.has(k)) lookup.clientRowsByClient.set(k, row);
      }
    }
    lookup.contactByDocument = firstBy(await rowsWhereIn('sgp_contacts', 'document', documents), 'document');
    for (const map of [lookup.contactById, lookup.contactByContract, lookup.clientRowsByClient, lookup.contactByDocument]) {
      for (const row of map.values()) lookup.remember(row);
    }

    // O que `clientFor` e o vínculo do WhatsApp de `present` leem, para as
    // linhas achadas acima. A linha substituta que `rowFor` monta da ONT
    // entra pelo documento dela.
    const found = [
      ...lookup.contactById.values(), ...lookup.contactByContract.values(),
      ...lookup.clientRowsByClient.values(), ...lookup.contactByDocument.values(),
      ...[...lookup.linkByContract.values()].map((link) => ContactProfileService.standInFromLink(link))
    ];
    const clientKeys = found.map((row) => row.client_ref || (!row.contract ? row.sgp_client_id : null)).filter(Boolean).map(String);
    lookup.clientBySgpId = firstBy((await rowsWhereIn('sgp_clients', 'sgp_client_id', clientKeys)).map((c) => SgpClient.parse(c)), 'sgp_client_id');
    const rowDocuments = found.map((row) => String(row.document ?? '').replace(/\D/g, '')).filter(Boolean);
    lookup.clientByDocument = firstBy((await rowsWhereIn('sgp_clients', 'document', rowDocuments)).map((c) => SgpClient.parse(c)), 'document');
    const rowContracts = found.filter((row) => !row.fromLink && row.contract).map((row) => String(row.contract));
    for (const [contract, link] of firstBy(await rowsWhereIn('sgp_links', 'contract', rowContracts), 'contract')) {
      if (!lookup.linkByContract.has(contract)) lookup.linkByContract.set(contract, link);
    }
    return lookup;
  }

  /** `ContactProfileService.rowFor`, das linhas já lidas. */
  async rowFor(key) {
    const raw = String(key ?? '').trim();
    if (!raw) return null;
    const byId = raw.match(CONTACT_KEY);
    // Por id não há o que a igualdade do banco acharia e o `Map` não.
    if (byId) return this.contactById.get(Number.parseInt(byId[1], 10)) ?? null;
    const contact = this.contactByContract.get(raw);
    if (contact) return contact;
    const link = this.linkByContract.get(raw);
    if (link) return this.remember(ContactProfileService.standInFromLink(link));
    return ContactProfileService.rowFor(raw);
  }

  /** O caminho do documento de `findRow`. */
  rowForDocument(digits) {
    const client = this.docClientByDocument.get(digits);
    if (client) {
      const row = this.clientRowsByClient.get(String(client.sgp_client_id));
      if (row) return row;
    }
    return this.contactByDocument.get(digits) ?? null;
  }

  /** `ContactProfileService.clientFor`. */
  clientFor(row) {
    if (!row) return null;
    const clientKey = row.client_ref || (!row.contract ? row.sgp_client_id : null);
    if (clientKey) {
      const client = this.clientBySgpId.get(String(clientKey));
      if (client) return client;
    }
    const digits = String(row.document ?? '').replace(/\D/g, '');
    return digits ? this.clientByDocument.get(digits) ?? null : null;
  }

  /**
   * A parte de `ContactProfileService.get` que a comparação lê: os campos, as
   * notas e o WhatsApp — pelos mesmos `fieldsOf` e `whatsappOf`.
   */
  async profileFor(row) {
    let client = this.clientFor(row);
    let link = row.fromLink || !row.contract ? null : this.linkByContract.get(String(row.contract)) ?? null;
    // Linha que veio da consulta avulsa (o `rowFor` de reserva acima): as
    // leituras dela também são avulsas.
    if (!this.loaded.has(row)) {
      client = await ContactProfileService.clientFor(row);
      link = row.fromLink || !row.contract ? null : await tdb('sgp_links').where({ contract: String(row.contract) }).first();
    }
    const whatsapp = ContactProfileService.whatsappOf(row, link);
    return {
      fields: ContactProfileService.fieldsOf(row, client),
      notes: client?.notes ?? null,
      whatsappPhone: whatsapp.phone
    };
  }

  /** Marca uma linha como lida aqui — as leituras dela estão no lote. */
  remember(row) {
    if (row) this.loaded.add(row);
    return row;
  }
}

// ── The service ───────────────────────────────────────────────────────────

/**
 * The contacts as a spreadsheet, out and back in.
 *
 * Export writes one row per contract (and one per client with none), with
 * what the record shows — an operator's edit where there is one. Import reads
 * the same columns back: every changed cell becomes an edit of the record,
 * exactly as if typed in the panel, so the next sync leaves it alone. An empty
 * cell means "leave as is", never "clear": a sheet with fewer columns must not
 * wipe what it did not carry.
 */
class ContactSheetService {
  static COLUMNS = COLUMNS;

  /** The rows of the export, for the contacts the list shows with this search and state. */
  static async exportRows({ search = '', state = '', noPhone = false, imported = false, device = '', asaas = false, teiahHigh = false, city = '' } = {}) {
    const subscribers = await WaContactService.collect({ search, state, noPhone, imported, device, asaas, teiahHigh, city });
    if (subscribers.length === 0) return [];

    const contacts = await tdb('sgp_contacts');
    const byContract = new Map(contacts.filter((row) => row.contract).map((row) => [String(row.contract), row]));
    const byId = new Map(contacts.map((row) => [Number(row.id), row]));
    const links = await tdb('sgp_links').select('contract', 'plan', 'device_id');
    const linkByContract = new Map(links.map((link) => [String(link.contract), link]));
    const clients = (await tdb('sgp_clients')).map((client) => SgpClient.parse(client));
    const clientByKey = new Map(clients.map((client) => [client.sgp_client_id, client]));
    const clientByDocument = new Map(clients.filter((client) => client.document).map((client) => [client.document, client]));

    return subscribers.map((subscriber) => {
      const row = subscriber.contract
        ? byContract.get(String(subscriber.contract)) ?? {
          contract: subscriber.contract, client_name: subscriber.clientName, document: subscriber.document
        }
        : byId.get(Number(subscriber.contactId)) ?? {};
      const clientKey = row.client_ref || (!row.contract ? row.sgp_client_id : null);
      const client = (clientKey && clientByKey.get(clientKey))
        || (row.document && clientByDocument.get(row.document))
        || null;
      const address = shownValue('address', client, row) ?? {};
      const link = subscriber.contract ? linkByContract.get(String(subscriber.contract)) : null;
      return {
        key: subscriber.contract ? String(subscriber.contract) : `c:${subscriber.contactId}`,
        contract: subscriber.contract ?? '',
        name: shownValue('name', client, row) ?? subscriber.clientName ?? '',
        personType: shownValue('personType', client, row) ?? '',
        document: shownValue('document', client, row) ?? '',
        birthDate: shownValue('birthDate', client, row) ?? '',
        gender: shownValue('gender', client, row) ?? '',
        ...Object.fromEntries(ADDRESS_PARTS.map((part) => [
          part, part === 'street' && !address.street && address.line ? address.line : (address[part] ?? '')
        ])),
        whatsappPhone: subscriber.phone ?? '',
        phones: (shownValue('phones', client, row) ?? []).join(LIST_SEPARATOR),
        emails: (shownValue('emails', client, row) ?? []).join(LIST_SEPARATOR),
        plan: row.plan ?? link?.plan ?? '',
        dueDay: row.due_day ?? '',
        status: row.status_label || row.status || subscriber.state || '',
        hasDevice: subscriber.deviceId ? 'sim' : 'não',
        notes: client?.notes ?? ''
      };
    });
  }

  static async exportCsv(filters) {
    const rows = await this.exportRows(filters);
    return { csv: toCsv(rows), count: rows.length };
  }

  /**
   * Reads the sheet and works out what each row would do. Nothing is written:
   * `apply` runs the same plan and then writes it.
   */
  static async plan(text) {
    if (Buffer.byteLength(String(text ?? ''), 'utf8') > IMPORT_MAX_BYTES) {
      throw sheetError('contacts.import.tooLarge', { megabytes: IMPORT_MAX_BYTES / 1024 / 1024 }, 413);
    }
    const [header, ...lines] = parseCsv(text);
    if (!header || lines.length === 0) throw sheetError('contacts.import.empty');
    if (lines.length > IMPORT_MAX_ROWS) throw sheetError('contacts.import.tooManyRows', { rows: IMPORT_MAX_ROWS });
    const columns = header.map((name) => HEADER_INDEX.get(normalizeHeader(name)) ?? null);
    const known = new Set(columns.filter(Boolean).map((column) => column.field));
    if (!known.has('key') && !known.has('contract') && !known.has('document') && !known.has('name')) {
      throw sheetError('contacts.import.badHeader');
    }

    const plan = { total: lines.length, updates: [], creates: [], unchanged: 0, errors: [] };
    const newRows = new Set();
    const sheet = lines.map((cellsOfLine) => {
      const cells = {};
      columns.forEach((column, position) => {
        if (column) cells[column.field] = unescapeCell(cellsOfLine[position]);
      });
      return cells;
    });
    // As fichas que a planilha toca, numa dúzia de consultas e não cinco a
    // oito por linha — ver `SheetLookup`. Com as células já consertadas, que é
    // o que `planRow` procura.
    const lookup = await SheetLookup.load(sheet.map((cells) => repairExcelCells(cells)));
    for (let index = 0; index < sheet.length; index += 1) {
      const line = index + 2; // the header is line 1, as the spreadsheet numbers it
      const cells = sheet[index];
      try {
        // eslint-disable-next-line no-await-in-loop -- só cai no banco na linha que o lote não achou
        const step = await this.planRow(cells, lookup);
        if (step.kind === 'create') {
          // A mesma linha nova repetida na planilha (copiar e colar, duas
          // abas juntadas) é um cliente só, não dois cadastros iguais.
          const signature = comparable('create', step.patch);
          if (newRows.has(signature)) {
            plan.unchanged += 1;
          } else {
            newRows.add(signature);
            plan.creates.push({ line, ...step });
          }
        } else if (step.changed.length > 0) plan.updates.push({ line, ...step });
        else plan.unchanged += 1;
      } catch (error) {
        if (!(error instanceof ContactProfileError)) throw error;
        plan.errors.push({ line, key: error.translationKey, vars: error.translationVars });
      }
    }
    return plan;
  }

  /** What one row would do: update which fields of which record, or create one. */
  static async planRow(rawCells, lookup = null) {
    // Antes de procurar o registro: o CPF sem o zero da frente não acharia
    // ninguém e a linha viraria um cliente novo, duplicado.
    const cells = repairExcelCells(rawCells);
    const row = await this.findRow(cells, lookup);
    const patch = this.patchFrom(cells);
    // Documento com verificador errado não grava. Só vira erro quando mudaria
    // algo: o que o SGP mandou torto e a planilha só devolveu não é culpa dela.
    const badDocument = patch.document && !validDocument(patch.document);
    // WhatsApp, só brasileiro completo (55 + DDD + 8 ou 9 dígitos): um número
    // que o Excel cortou ainda "normaliza" para 8 a 15 dígitos e mandaria a
    // conversa do cliente para outra pessoa. Mesma regra: erro só se mudaria.
    const badPhone = patch.whatsappPhone && !/^55\d{10,11}$/.test(patch.whatsappPhone);
    // Estado e cidade, a mesma regra: erro só se mudaria o que está gravado.
    const { state, city } = patch.address ?? {};
    let badPlace = null;
    if (state && !stateCodeOf(state)) badPlace = 'state';
    else if (city && city.length > CITY_MAX_LENGTH) badPlace = 'city';

    if (!row) {
      if (cells.key || cells.contract) throw sheetError('contacts.import.rowNotFound');
      if (!patch.name) throw sheetError('contacts.import.rowNoName');
      if (badDocument) throw sheetError('contacts.error.invalidField', { field: 'document' });
      if (badPhone) throw sheetError('contacts.error.invalidField', { field: 'whatsappPhone' });
      if (badPlace) throw sheetError('contacts.error.invalidField', { field: badPlace });
      return { kind: 'create', name: patch.name, patch, changed: Object.keys(patch) };
    }

    const key = row.contract ? String(row.contract) : `c:${row.id}`;
    // `get(key)` acharia a mesma linha de novo: o contrato é único por
    // provedor, e sem contrato a chave é o próprio id.
    const profile = lookup ? await lookup.profileFor(row) : await ContactProfileService.get(key);
    const changed = Object.keys(patch).filter((field) => {
      if (field === 'notes') return (patch.notes ?? null) !== (profile.notes ?? null);
      if (field === 'whatsappPhone') return patch.whatsappPhone !== profile.whatsappPhone;
      return comparable(field, patch[field]) !== comparable(field, profile.fields[field]?.value);
    });
    if (badDocument && changed.includes('document')) throw sheetError('contacts.error.invalidField', { field: 'document' });
    if (badPhone && changed.includes('whatsappPhone')) throw sheetError('contacts.error.invalidField', { field: 'whatsappPhone' });
    if (badPlace && changed.includes('address')) throw sheetError('contacts.error.invalidField', { field: badPlace });
    return {
      kind: 'update',
      key,
      name: profile.fields.name.value,
      patch: Object.fromEntries(changed.map((field) => [field, patch[field]])),
      changed
    };
  }

  /** The record a row names: by its key, its contract, or — lacking both — its CPF/CNPJ. */
  static async findRow(cells, lookup = null) {
    if (cells.key) return lookup ? lookup.rowFor(cells.key) : ContactProfileService.rowFor(cells.key);
    if (cells.contract) return lookup ? lookup.rowFor(cells.contract) : ContactProfileService.rowFor(cells.contract);
    const digits = String(cells.document ?? '').replace(/\D/g, '');
    if (!digits) return null;
    if (lookup) return lookup.rowForDocument(digits);
    const client = await SgpClient.getByDocument(digits);
    if (client) {
      const [row] = await tdb('sgp_contacts')
        .where((query) => query.where({ client_ref: client.sgp_client_id })
          .orWhere((inner) => inner.whereNull('contract').where({ sgp_client_id: client.sgp_client_id })))
        .orderBy('id')
        .limit(1);
      if (row) return row;
    }
    return (await tdb('sgp_contacts').where({ document: digits }).orderBy('id').first()) || null;
  }

  /** The edit a row carries, checked like a PATCH. Empty cells are left out. */
  static patchFrom(cells) {
    const patch = {};
    for (const column of COLUMNS) {
      if (!column.editable) continue;
      const value = cells[column.field];
      if (value === undefined || value === '') continue;
      if (column.field === 'notes') {
        patch.notes = value.slice(0, 5000);
      } else if (column.field === 'whatsappPhone') {
        const phone = normalizarTelefoneBr(value);
        if (!phone) throw sheetError('contacts.error.invalidField', { field: 'whatsappPhone' });
        patch.whatsappPhone = phone;
      } else {
        patch[column.field] = checkField(column.field, column.list ? splitList(value) : value);
      }
    }
    const parts = ADDRESS_PARTS.filter((part) => cells[part]);
    if (parts.length > 0) {
      // Estado ou cidade tortos passam aqui; `planRow` recusa se mudarem algo.
      patch.address = checkField('address', Object.fromEntries(parts.map((part) => [part, cells[part]])), { lenientPlace: true });
    }
    return patch;
  }

  /** Writes a plan: every update as an edit of the record, every new client as one typed in the panel. */
  static async apply(text, actor) {
    const plan = await this.plan(text);
    let updated = 0;
    let created = 0;
    for (const step of plan.updates) {
      // eslint-disable-next-line no-await-in-loop -- each edit reads and writes its own record
      await ContactProfileService.update(step.key, step.patch, actor);
      updated += 1;
    }
    for (const step of plan.creates) {
      // eslint-disable-next-line no-await-in-loop -- same
      await ContactProfileService.create(step.patch, actor, { importSource: 'sheet' });
      created += 1;
    }
    return { ...this.summary(plan), updated, created };
  }

  /** The plan as the screen shows it: counts, errors, and the first changed rows. */
  static summary(plan) {
    return {
      total: plan.total,
      updates: plan.updates.length,
      creates: plan.creates.length,
      unchanged: plan.unchanged,
      errors: plan.errors,
      rows: [...plan.updates, ...plan.creates]
        .sort((left, right) => left.line - right.line)
        .slice(0, PREVIEW_ROWS)
        .map((step) => ({ line: step.line, kind: step.kind, key: step.key ?? null, name: step.name ?? null, fields: step.changed }))
    };
  }
}

export default ContactSheetService;
