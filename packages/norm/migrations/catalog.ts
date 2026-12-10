/**
 * @module
 *
 * Reads what `Migrator.verify()` compares from the database's own
 * catalog: the tables and views, and of each table its columns, foreign
 * keys and indexes. Every statement here is a read. Each dialect's
 * catalog SQL runs through `Executor.raw`, as the rebuild's `PRAGMA`s
 * do; MongoDB, which has no SQL, through `Executor.collections`.
 */

import type { Executor } from '../executor.ts';

type Dialect = Executor['capabilities']['dialect'];
type Row = Record<string, unknown>;

/** One foreign key as the catalog holds it. SQLite keeps no name. */
export type CatalogForeignKey = {
  readonly name?: string;
  /** The key of the referenced table, as {@linkcode Catalog.key} forms it. */
  readonly target: string;
  /** The referenced table as the catalog names it, for messages. */
  readonly targetName: string;
  /** `column>referenced column` per pair, sorted. */
  readonly pairs: ReadonlyArray<string>;
};

/** One table or view. Columns, keys and indexes are read for tables. */
export type CatalogRelation = {
  readonly kind: 'table' | 'view' | 'materialized';
  /** Column name → nullable. */
  readonly columns: ReadonlyMap<string, boolean>;
  readonly foreignKeys: ReadonlyArray<CatalogForeignKey>;
  /** Index name → unique. */
  readonly indexes: ReadonlyMap<string, boolean>;
  /** MongoDB only: index name → its partial filter, as JSON. */
  readonly filters?: ReadonlyMap<string, string>;
};

/** A location to read: a table or view in an optional schema. */
export type Location = { readonly schema?: string; readonly name: string };

/** What the catalog holds for the locations asked about. */
export type Catalog = {
  readonly dialect: Dialect;
  /** The lookup key of a location; names a catalog compares without
   * case are folded. */
  key(loc: Location): string;
  /** Fold a column, constraint or index name the way the engine
   * compares it. */
  fold(name: string): string;
  readonly relations: ReadonlyMap<string, CatalogRelation>;
};

/** Postgres truncates an identifier to 63 bytes, at a character
 * boundary. */
export function pgIdentifier(name: string): string {
  const bytes = new TextEncoder().encode(name);
  if (bytes.length <= 63) return name;
  let end = 63;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return new TextDecoder().decode(bytes.slice(0, end));
}

const str = (v: unknown): string => String(v);
/** A catalog flag: a boolean, a number or bigint 0/1, or Postgres `t`
 * and the information schema's `YES`. */
const truthy = (v: unknown): boolean =>
  v === true || v === 't' || v === 'YES' ||
  ((typeof v === 'number' || typeof v === 'bigint' || typeof v === 'string') &&
    Number(v) === 1);

function pairsOf(rows: ReadonlyArray<{ col: string; ref: string }>): string[] {
  return rows.map((r) => `${r.col}>${r.ref}`).sort();
}

/** Collects rows into relations, then freezes them. */
class Builder {
  readonly rels = new Map<string, {
    kind: CatalogRelation['kind'];
    columns: Map<string, boolean>;
    fks: Map<string, {
      name?: string;
      target: string;
      targetName: string;
      pairs: { col: string; ref: string }[];
    }>;
    indexes: Map<string, boolean>;
    filters: Map<string, string>;
  }>();

  relation(key: string, kind: CatalogRelation['kind']): void {
    this.rels.set(key, {
      kind,
      columns: new Map(),
      fks: new Map(),
      indexes: new Map(),
      filters: new Map(),
    });
  }

  table(key: string) {
    const rel = this.rels.get(key);
    return rel?.kind === 'table' ? rel : undefined;
  }

  done(): Map<string, CatalogRelation> {
    const out = new Map<string, CatalogRelation>();
    for (const [key, r] of this.rels) {
      out.set(key, {
        kind: r.kind,
        columns: r.columns,
        indexes: r.indexes,
        filters: r.filters,
        foreignKeys: [...r.fks.values()].map((fk) => ({
          ...(fk.name !== undefined ? { name: fk.name } : {}),
          target: fk.target,
          targetName: fk.targetName,
          pairs: pairsOf(fk.pairs),
        })),
      });
    }
    return out;
  }
}

/** `IN (…)` over named parameters, and the parameters. */
function inList(values: ReadonlyArray<string>): {
  sql: string;
  params: Record<string, string>;
} {
  const params: Record<string, string> = {};
  values.forEach((v, i) => params[`s${i}`] = v);
  return {
    sql: `(${values.map((_, i) => `:s${i}:`).join(', ')})`,
    params,
  };
}

async function postgres(
  ex: Executor,
  schemasOf: (defaultSchema: string) => string[],
): Promise<Catalog> {
  const dflt = str(
    (await ex.raw('SELECT current_schema() AS sch')).data[0]?.sch,
  );
  const key = (loc: Location) => `${loc.schema ?? dflt}.${loc.name}`;
  const { sql: inSchemas, params } = inList(schemasOf(dflt));
  const b = new Builder();
  const rows = async (sql: string) => (await ex.raw<Row>(sql, params)).data;
  for (
    const r of await rows(
      `SELECT n.nspname AS sch, c.relname AS nm, c.relkind AS kind ` +
        `FROM pg_catalog.pg_class c ` +
        `JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ` +
        `WHERE c.relkind IN ('r', 'p', 'v', 'm') AND n.nspname IN ${inSchemas}`,
    )
  ) {
    const kind = str(r.kind);
    b.relation(
      key({ schema: str(r.sch), name: str(r.nm) }),
      kind === 'v' ? 'view' : kind === 'm' ? 'materialized' : 'table',
    );
  }
  for (
    const r of await rows(
      `SELECT n.nspname AS sch, c.relname AS tbl, a.attname AS col, ` +
        `a.attnotnull AS notnull ` +
        `FROM pg_catalog.pg_attribute a ` +
        `JOIN pg_catalog.pg_class c ON c.oid = a.attrelid ` +
        `JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ` +
        `WHERE a.attnum > 0 AND NOT a.attisdropped ` +
        `AND n.nspname IN ${inSchemas}`,
    )
  ) {
    b.table(key({ schema: str(r.sch), name: str(r.tbl) }))?.columns.set(
      str(r.col),
      !truthy(r.notnull),
    );
  }
  for (
    const r of await rows(
      `SELECT n.nspname AS sch, c.relname AS tbl, con.conname AS nm, ` +
        `rn.nspname AS refsch, r.relname AS reftbl, ` +
        `a.attname AS col, ra.attname AS refcol ` +
        `FROM pg_catalog.pg_constraint con ` +
        `JOIN pg_catalog.pg_class c ON c.oid = con.conrelid ` +
        `JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ` +
        `JOIN pg_catalog.pg_class r ON r.oid = con.confrelid ` +
        `JOIN pg_catalog.pg_namespace rn ON rn.oid = r.relnamespace ` +
        `CROSS JOIN LATERAL unnest(con.conkey, con.confkey) ` +
        `AS k(col, refcol) ` +
        `JOIN pg_catalog.pg_attribute a ` +
        `ON a.attrelid = con.conrelid AND a.attnum = k.col ` +
        `JOIN pg_catalog.pg_attribute ra ` +
        `ON ra.attrelid = con.confrelid AND ra.attnum = k.refcol ` +
        `WHERE con.contype = 'f' AND n.nspname IN ${inSchemas}`,
    )
  ) {
    const t = b.table(key({ schema: str(r.sch), name: str(r.tbl) }));
    if (t === undefined) continue;
    const name = str(r.nm);
    const target = { schema: str(r.refsch), name: str(r.reftbl) };
    const fk = t.fks.get(name) ?? {
      name,
      target: key(target),
      targetName: `${target.schema}.${target.name}`,
      pairs: [],
    };
    fk.pairs.push({ col: str(r.col), ref: str(r.refcol) });
    t.fks.set(name, fk);
  }
  for (
    const r of await rows(
      `SELECT n.nspname AS sch, t.relname AS tbl, i.relname AS nm, ` +
        `ix.indisunique AS uniq ` +
        `FROM pg_catalog.pg_index ix ` +
        `JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid ` +
        `JOIN pg_catalog.pg_class t ON t.oid = ix.indrelid ` +
        `JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace ` +
        `WHERE n.nspname IN ${inSchemas}`,
    )
  ) {
    b.table(key({ schema: str(r.sch), name: str(r.tbl) }))?.indexes.set(
      str(r.nm),
      truthy(r.uniq),
    );
  }
  return { dialect: 'postgres', key, fold: (n) => n, relations: b.done() };
}

async function maria(
  ex: Executor,
  schemasOf: (defaultSchema: string) => string[],
): Promise<Catalog> {
  const dflt = str((await ex.raw('SELECT DATABASE() AS sch')).data[0]?.sch);
  // Names are compared without case: a server with
  // lower_case_table_names stores them folded, and column, index and
  // constraint names never differ by case alone.
  const fold = (n: string) => n.toLowerCase();
  const key = (loc: Location) => fold(`${loc.schema ?? dflt}.${loc.name}`);
  const { sql: inSchemas, params } = inList(schemasOf(dflt));
  const b = new Builder();
  const rows = async (sql: string) => (await ex.raw<Row>(sql, params)).data;
  for (
    const r of await rows(
      `SELECT TABLE_SCHEMA AS sch, TABLE_NAME AS nm, TABLE_TYPE AS kind ` +
        `FROM information_schema.TABLES WHERE TABLE_SCHEMA IN ${inSchemas}`,
    )
  ) {
    b.relation(
      key({ schema: str(r.sch), name: str(r.nm) }),
      str(r.kind) === 'VIEW' ? 'view' : 'table',
    );
  }
  for (
    const r of await rows(
      `SELECT TABLE_SCHEMA AS sch, TABLE_NAME AS tbl, COLUMN_NAME AS col, ` +
        `IS_NULLABLE AS nullable ` +
        `FROM information_schema.COLUMNS WHERE TABLE_SCHEMA IN ${inSchemas}`,
    )
  ) {
    b.table(key({ schema: str(r.sch), name: str(r.tbl) }))?.columns.set(
      fold(str(r.col)),
      truthy(r.nullable),
    );
  }
  for (
    const r of await rows(
      `SELECT TABLE_SCHEMA AS sch, TABLE_NAME AS tbl, ` +
        `CONSTRAINT_NAME AS nm, ` +
        `COLUMN_NAME AS col, REFERENCED_TABLE_SCHEMA AS refsch, ` +
        `REFERENCED_TABLE_NAME AS reftbl, ` +
        `REFERENCED_COLUMN_NAME AS refcol ` +
        `FROM information_schema.KEY_COLUMN_USAGE ` +
        `WHERE REFERENCED_TABLE_NAME IS NOT NULL ` +
        `AND TABLE_SCHEMA IN ${inSchemas}`,
    )
  ) {
    const t = b.table(key({ schema: str(r.sch), name: str(r.tbl) }));
    if (t === undefined) continue;
    const name = fold(str(r.nm));
    const target = { schema: str(r.refsch), name: str(r.reftbl) };
    const fk = t.fks.get(name) ?? {
      name,
      target: key(target),
      targetName: `${target.schema}.${target.name}`,
      pairs: [],
    };
    fk.pairs.push({ col: fold(str(r.col)), ref: fold(str(r.refcol)) });
    t.fks.set(name, fk);
  }
  for (
    const r of await rows(
      `SELECT DISTINCT TABLE_SCHEMA AS sch, TABLE_NAME AS tbl, ` +
        `INDEX_NAME AS nm, NON_UNIQUE AS nonuniq ` +
        `FROM information_schema.STATISTICS WHERE TABLE_SCHEMA IN ${inSchemas}`,
    )
  ) {
    b.table(key({ schema: str(r.sch), name: str(r.tbl) }))?.indexes.set(
      fold(str(r.nm)),
      !truthy(r.nonuniq),
    );
  }
  return { dialect: 'maria', key, fold, relations: b.done() };
}

/** A double-quoted SQLite identifier. */
function quoted(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

async function sqlite(
  ex: Executor,
  tablesOf: () => ReadonlyArray<string>,
): Promise<Catalog> {
  // SQLite compares identifiers without ASCII case.
  const fold = (n: string) => n.toLowerCase();
  const key = (loc: Location) =>
    fold(loc.schema === undefined ? loc.name : `${loc.schema}_${loc.name}`);
  const b = new Builder();
  const names = new Map<string, string>();
  for (
    const r of (await ex.raw<Row>(
      `SELECT type AS kind, name AS nm FROM sqlite_master ` +
        `WHERE type IN ('table', 'view')`,
    )).data
  ) {
    b.relation(fold(str(r.nm)), str(r.kind) === 'view' ? 'view' : 'table');
    names.set(fold(str(r.nm)), str(r.nm));
  }
  for (const wanted of tablesOf()) {
    const k = fold(wanted);
    const t = b.table(k);
    if (t === undefined) continue;
    const table = quoted(names.get(k)!);
    for (const r of (await ex.raw<Row>(`PRAGMA table_info(${table})`)).data) {
      t.columns.set(fold(str(r.name)), !truthy(r.notnull));
    }
    for (
      const r of (await ex.raw<Row>(`PRAGMA foreign_key_list(${table})`)).data
    ) {
      const id = str(r.id);
      const target = str(r.table);
      const fk = t.fks.get(id) ?? {
        target: fold(target),
        targetName: target,
        pairs: [],
      };
      fk.pairs.push({ col: fold(str(r.from)), ref: fold(str(r.to)) });
      t.fks.set(id, fk);
    }
    for (const r of (await ex.raw<Row>(`PRAGMA index_list(${table})`)).data) {
      t.indexes.set(fold(str(r.name)), truthy(r.unique));
    }
  }
  return { dialect: 'sqlite', key, fold, relations: b.done() };
}

async function mongo(ex: Executor): Promise<Catalog> {
  const key = (loc: Location) =>
    loc.schema === undefined ? loc.name : `${loc.schema}_${loc.name}`;
  const b = new Builder();
  for (const c of await ex.collections!()) {
    b.relation(c.name, c.view ? 'view' : 'table');
    for (const ix of c.indexes) {
      b.table(c.name)?.indexes.set(ix.name, ix.unique);
      if (ix.partialFilterExpression !== undefined) {
        b.table(c.name)?.filters.set(
          ix.name,
          JSON.stringify(ix.partialFilterExpression),
        );
      }
    }
  }
  return { dialect: 'mongo', key, fold: (n) => n, relations: b.done() };
}

/**
 * Read the catalog for `locations`: every table and view in their
 * schemas, and the columns, foreign keys and indexes of the tables among
 * them. Reads only.
 */
export function readCatalog(
  ex: Executor,
  locations: ReadonlyArray<Location>,
): Promise<Catalog> {
  const schemasOf = (dflt: string) => [
    ...new Set(locations.map((l) => l.schema ?? dflt)),
  ];
  switch (ex.capabilities.dialect) {
    case 'postgres':
      return postgres(ex, schemasOf);
    case 'maria':
      return maria(ex, schemasOf);
    case 'sqlite':
      return sqlite(
        ex,
        () =>
          locations.map((l) =>
            l.schema === undefined ? l.name : `${l.schema}_${l.name}`
          ),
      );
    case 'mongo':
      return mongo(ex);
  }
}
