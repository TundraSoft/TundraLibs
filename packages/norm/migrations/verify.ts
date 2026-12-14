/**
 * @module
 *
 * The comparison behind `Migrator.verify()`: the applied head snapshot
 * against what the catalog holds. Pure: the catalog is read beforehand
 * by `readCatalog`.
 */

import { MongoTranslator } from '@tundralibs/oql/translator';
import type {
  Catalog,
  CatalogForeignKey,
  CatalogRelation,
  Location,
} from './catalog.ts';
import { pgIdentifier } from './catalog.ts';
import {
  fkName,
  fkRelationOnlyReason,
  indexActions,
  indexName,
  lookupIndexes,
  lookupIndexName,
  physId,
  uniqueIndexName,
} from './diff.ts';
import type { SnapEntity, SnapForeignKey } from './snapshot.ts';
import type { VerifyFinding } from './types/mod.ts';

/** What each engine's check leaves out. */
export function notCheckedOn(dialect: Catalog['dialect']): string[] {
  if (dialect === 'mongo') {
    return [
      'document fields',
      'the keys of an index other than the primary key',
      'view pipelines',
      'collections the snapshot does not name',
    ];
  }
  return [
    'column types and defaults',
    'the columns of a view',
    'the columns of an index',
    'view queries',
    'tables and views the snapshot does not name',
    ...(dialect === 'sqlite' ? ['foreign-key constraint names'] : []),
  ];
}

/** Where `e` lives, as the catalog locates it. */
export function locationOf(e: SnapEntity): Location {
  return {
    ...(e.dbSchema !== undefined ? { schema: e.dbSchema } : {}),
    name: e.name,
  };
}

/** The display name of a location. */
function shown(loc: Location): string {
  return loc.schema === undefined ? loc.name : `${loc.schema}.${loc.name}`;
}

/** An index or constraint name as the engine stores it. SQLite folds the
 * `dbSchema` into an index name, and Postgres truncates. */
function stored(cat: Catalog, e: SnapEntity, name: string): string {
  if (cat.dialect === 'postgres') return pgIdentifier(name);
  if (cat.dialect === 'sqlite' && e.dbSchema !== undefined) {
    return cat.fold(`${e.dbSchema}_${name}`);
  }
  return cat.fold(name);
}

/** `fk` as the catalog would hold it: target key and sorted pairs. */
function signature(cat: Catalog, fk: SnapForeignKey): string {
  const pairs = fk.columns.map((c, i) =>
    `${cat.fold(c)}>${cat.fold(fk.references.columns[i]!)}`
  ).sort();
  const target = cat.key({
    ...(fk.references.schema !== undefined
      ? { schema: fk.references.schema }
      : {}),
    name: fk.references.table,
  });
  return `${target}|${pairs.join(',')}`;
}

/** The signature of a catalog key, comparable with {@linkcode signature}. */
function actualSignature(fk: CatalogForeignKey): string {
  return `${fk.target}|${fk.pairs.join(',')}`;
}

function describeFk(fk: CatalogForeignKey): string {
  return `${fk.targetName} (${fk.pairs.join(', ')})`;
}

/** The actions an engine reports for a foreign key that names none,
 * the first shown when another is found. MariaDB reports RESTRICT and
 * MySQL NO ACTION, which InnoDB treats alike. */
const DEFAULT_ACTIONS: Record<Catalog['dialect'], ReadonlyArray<string>> = {
  postgres: ['NO_ACTION'],
  maria: ['RESTRICT', 'NO_ACTION'],
  sqlite: ['NO_ACTION'],
  mongo: ['NO_ACTION'],
};

/** `ON DELETE … ON UPDATE …` as SQL spells it. */
function describeActions(onDelete: string, onUpdate: string): string {
  const sql = (a: string) => a.replace('_', ' ');
  return `ON DELETE ${sql(onDelete)}, ON UPDATE ${sql(onUpdate)}`;
}

/** A finding when `actual`'s actions are not what `fk` asks for; an
 * action `fk` leaves out is the engine's default. */
function actionsFinding(
  cat: Catalog,
  fk: SnapForeignKey,
  actual: CatalogForeignKey,
  at: Pick<VerifyFinding, 'entity' | 'name'>,
): VerifyFinding | undefined {
  const defaults = DEFAULT_ACTIONS[cat.dialect];
  const want = (named: string | undefined, found: string): string =>
    named ?? (defaults.includes(found) ? found : defaults[0]!);
  const expected = describeActions(
    want(fk.onDelete, actual.onDelete),
    want(fk.onUpdate, actual.onUpdate),
  );
  const got = describeActions(actual.onDelete, actual.onUpdate);
  return expected === got ? undefined : {
    kind: 'differs',
    object: 'foreignKey',
    ...at,
    expected,
    actual: got,
  };
}

function describeExpected(fk: SnapForeignKey): string {
  const target = fk.references.schema === undefined
    ? fk.references.table
    : `${fk.references.schema}.${fk.references.table}`;
  const pairs = fk.columns.map((c, i) => `${c}>${fk.references.columns[i]}`)
    .sort();
  return `${target} (${pairs.join(', ')})`;
}

/**
 * Every difference between `head` and `cat`. `earlier` holds the applied
 * snapshots before the head, oldest first, to recognize a view left
 * under an earlier name.
 */
export function compare(
  cat: Catalog,
  head: Record<string, SnapEntity>,
  earlier: ReadonlyArray<Record<string, SnapEntity>>,
): VerifyFinding[] {
  const out: VerifyFinding[] = [];
  const byPhys = new Map<string, SnapEntity>();
  for (const e of Object.values(head)) byPhys.set(physId(e), e);

  for (const entity of Object.keys(head).sort()) {
    const e = head[entity]!;
    const loc = locationOf(e);
    const rel = cat.relations.get(cat.key(loc));
    const object = e.kind === 'VIEW' ? 'view' : 'table';
    const expectedKind = e.kind === 'TABLE'
      ? 'table'
      : e.materialized === true && cat.dialect === 'postgres'
      ? 'materialized'
      : 'view';

    if (rel === undefined) {
      const old = e.kind === 'VIEW'
        ? earlier.map((s) => s[entity]).findLast((p) =>
          p?.kind === 'VIEW' && physId(p) !== physId(e) &&
          cat.relations.has(cat.key(locationOf(p)))
        )
        : undefined;
      // Before 1.16 a MongoDB collection took no `dbSchema` prefix.
      const bare = cat.dialect === 'mongo' && e.dbSchema !== undefined &&
        cat.relations.has(cat.key({ name: e.name }));
      out.push({
        kind: 'missing',
        object,
        entity,
        name: shown(loc),
        ...(old !== undefined
          ? { actual: shown(locationOf(old)), leftover: 'VIEW_RENAME' }
          : bare
          ? { actual: e.name, leftover: 'UNPREFIXED_COLLECTION' }
          : {}),
      });
      continue;
    }
    if (rel.kind !== expectedKind) {
      out.push({
        kind: 'differs',
        object,
        entity,
        name: shown(loc),
        expected: expectedKind,
        actual: rel.kind,
        ...(rel.kind !== 'table' && expectedKind !== 'table'
          ? { leftover: 'MATERIALIZED_FLIP' }
          : {}),
      });
      continue;
    }
    if (e.kind !== 'TABLE') continue;

    primaryKey(cat, entity, e, rel, out);
    if (cat.dialect !== 'mongo') {
      const wanted = new Set<string>();
      for (const [col, c] of Object.entries(e.columns)) {
        wanted.add(cat.fold(col));
        const nullable = c.nullable === true;
        const actual = rel.columns.get(cat.fold(col));
        const name = `${e.name}.${col}`;
        if (actual === undefined) {
          out.push({ kind: 'missing', object: 'column', entity, name });
        } else if (actual !== nullable) {
          out.push({
            kind: 'differs',
            object: 'column',
            entity,
            name,
            expected: nullable ? 'NULL' : 'NOT NULL',
            actual: actual ? 'NULL' : 'NOT NULL',
          });
        }
      }
      for (const col of rel.columns.keys()) {
        // An audit replica keeps a column its source dropped as
        // `_<column>_`, which the snapshot does not list.
        if (e.auditOf !== undefined && /^_.+_$/.test(col)) continue;
        if (!wanted.has(col)) {
          out.push({
            kind: 'extra',
            object: 'column',
            entity,
            name: `${e.name}.${col}`,
          });
        }
      }
      foreignKeys(cat, entity, e, rel.foreignKeys, byPhys, out);
    }
    indexes(cat, entity, e, rel, out);
  }
  return out;
}

function foreignKeys(
  cat: Catalog,
  entity: string,
  e: SnapEntity,
  actual: ReadonlyArray<CatalogForeignKey>,
  byPhys: ReadonlyMap<string, SnapEntity>,
  out: VerifyFinding[],
): void {
  const wanted: { alias: string; fk: SnapForeignKey; sig: string }[] = [];
  const relationOnly = new Map<string, VerifyFinding['leftover']>();
  for (const [alias, fk] of Object.entries(e.foreignKeys ?? {})) {
    const reason = fkRelationOnlyReason(fk, byPhys);
    const sig = signature(cat, fk);
    if (reason === undefined) wanted.push({ alias, fk, sig });
    else {
      relationOnly.set(
        sig,
        reason.includes('VIEW') ? 'FK_TO_VIEW' : 'FK_NOT_UNIQUE',
      );
    }
  }
  const leftoverOf = (fk: CatalogForeignKey): VerifyFinding['leftover'] => {
    if (fk.target.endsWith('__pre_migrate')) return 'PRE_MIGRATE_FK';
    for (const [sig, leftover] of relationOnly) {
      if (actualSignature(fk) === sig) return leftover;
    }
    return undefined;
  };

  if (cat.dialect === 'sqlite') {
    // SQLite keeps no constraint names: match keys by what they join.
    const left = [...actual];
    for (const w of wanted) {
      const i = left.findIndex((fk) => actualSignature(fk) === w.sig);
      if (i >= 0) {
        const name = `${e.name} → ${describeExpected(w.fk)}`;
        const differs = actionsFinding(cat, w.fk, left[i]!, { entity, name });
        if (differs !== undefined) out.push(differs);
        left.splice(i, 1);
      } else {
        // A rebuild under 1.15 re-pointed the key at the dropped copy.
        const [target, pairs] = w.sig.split('|');
        const aside = left.some((fk) =>
          fk.target === `${target}__pre_migrate` && fk.pairs.join(',') === pairs
        );
        out.push({
          kind: 'missing',
          object: 'foreignKey',
          entity,
          name: `${e.name} → ${describeExpected(w.fk)}`,
          ...(aside ? { leftover: 'PRE_MIGRATE_FK' } : {}),
        });
      }
    }
    for (const fk of left) {
      const leftover = leftoverOf(fk);
      out.push({
        kind: 'extra',
        object: 'foreignKey',
        entity,
        name: `${e.name} → ${describeFk(fk)}`,
        ...(leftover !== undefined ? { leftover } : {}),
      });
    }
    return;
  }

  const byName = new Map(actual.map((fk) => [fk.name!, fk]));
  const expectedNames = new Set<string>();
  const renamed = new Set<string>();
  for (const w of wanted) {
    const name = stored(cat, e, fkName(e.name, w.alias));
    expectedNames.add(name);
    const fk = byName.get(name);
    if (fk === undefined) {
      // A rename under 1.15 left the key under the table's old name.
      const old = actual.find((a) =>
        a.name !== name && a.name!.endsWith(cat.fold(`_${w.alias}`)) &&
        a.name!.startsWith('fk_') && actualSignature(a) === w.sig
      );
      if (old !== undefined) renamed.add(old.name!);
      out.push({
        kind: 'missing',
        object: 'foreignKey',
        entity,
        name,
        ...(old !== undefined
          ? { actual: old.name!, leftover: 'RENAMED_TABLE_FK' }
          : {}),
      });
    } else if (actualSignature(fk) !== w.sig) {
      const wrongDb = cat.dialect === 'maria' &&
        w.fk.references.schema === undefined && e.dbSchema !== undefined &&
        fk.target ===
          cat.key({ schema: e.dbSchema, name: w.fk.references.table });
      out.push({
        kind: 'differs',
        object: 'foreignKey',
        entity,
        name,
        expected: describeExpected(w.fk),
        actual: describeFk(fk),
        ...(wrongDb ? { leftover: 'FK_WRONG_DATABASE' } : {}),
      });
    } else {
      const differs = actionsFinding(cat, w.fk, fk, { entity, name });
      if (differs !== undefined) out.push(differs);
    }
  }
  for (const fk of actual) {
    if (expectedNames.has(fk.name!)) continue;
    const leftover = renamed.has(fk.name!)
      ? 'RENAMED_TABLE_FK'
      : leftoverOf(fk);
    out.push({
      kind: 'extra',
      object: 'foreignKey',
      entity,
      name: fk.name!,
      actual: describeFk(fk),
      ...(leftover !== undefined ? { leftover } : {}),
    });
  }
}

/** Whether `rel` has the primary key `e` asks for, in key order. On
 * MongoDB only the keys of an existing `_pk` index are compared: a
 * missing one is reported as a missing index. */
function primaryKey(
  cat: Catalog,
  entity: string,
  e: SnapEntity,
  rel: CatalogRelation,
  out: VerifyFinding[],
): void {
  const expected = (e.primaryKeys ?? []).map((c) => cat.fold(c));
  const actual = rel.primaryKey;
  if (
    cat.dialect === 'mongo' && (actual.length === 0 || expected.length === 0)
  ) {
    return;
  }
  if (expected.join(',') === actual.join(',')) return;
  const name = shown(locationOf(e));
  const cols = (keys: ReadonlyArray<string>) => `(${keys.join(', ')})`;
  out.push(
    actual.length === 0
      ? { kind: 'missing', object: 'primaryKey', entity, name }
      : expected.length === 0
      ? {
        kind: 'extra',
        object: 'primaryKey',
        entity,
        name,
        actual: cols(actual),
      }
      : {
        kind: 'differs',
        object: 'primaryKey',
        entity,
        name,
        expected: cols(expected),
        actual: cols(actual),
      },
  );
}

/** On MongoDB, the partial filter of each unique index of `e` as norm
 * creates it, as JSON, by index name. */
function mongoFilters(e: SnapEntity): Map<string, string> {
  const out = new Map<string, string>();
  const t = new MongoTranslator();
  for (const q of indexActions(e)) {
    if (q.type !== 'CREATE_INDEX' || q.unique !== true) continue;
    const filter = t.createIndex(q).params.options.partialFilterExpression;
    if (filter !== undefined) out.set(q.index, JSON.stringify(filter));
  }
  return out;
}

function indexes(
  cat: Catalog,
  entity: string,
  e: SnapEntity,
  rel: CatalogRelation,
  out: VerifyFinding[],
): void {
  const actual = rel.indexes;
  const wanted = new Map<string, boolean>();
  for (const key of Object.keys(e.indexes ?? {})) {
    wanted.set(stored(cat, e, indexName(e.name, key)), false);
  }
  for (const key of Object.keys(e.uniques ?? {})) {
    wanted.set(stored(cat, e, uniqueIndexName(e.name, key)), true);
  }
  // On MongoDB, a lookup index an earlier version did not create.
  const lookups = new Set<string>();
  if (cat.dialect === 'mongo') {
    if ((e.primaryKeys?.length ?? 0) > 0) wanted.set('_pk', true);
    for (const key of Object.keys(lookupIndexes(e))) {
      lookups.add(lookupIndexName(e.name, key));
      wanted.set(lookupIndexName(e.name, key), false);
    }
  }
  const filters = cat.dialect === 'mongo' ? mongoFilters(e) : new Map();
  const uniqueWhere = (filter: string | undefined) =>
    filter === undefined ? 'unique' : `unique where ${filter}`;
  for (const [name, unique] of wanted) {
    const got = actual.get(name);
    const filter = filters.get(name);
    const gotFilter = rel.filters?.get(name);
    if (got === undefined) {
      out.push({
        kind: 'missing',
        object: 'index',
        entity,
        name,
        ...(lookups.has(name) ? { leftover: 'NULLABLE_UNIQUE' } : {}),
      });
    } else if (got !== unique) {
      out.push({
        kind: 'differs',
        object: 'index',
        entity,
        name,
        expected: unique ? 'unique' : 'not unique',
        actual: got ? 'unique' : 'not unique',
      });
    } else if (unique && cat.dialect === 'mongo' && gotFilter !== filter) {
      out.push({
        kind: 'differs',
        object: 'index',
        entity,
        name,
        expected: uniqueWhere(filter),
        actual: uniqueWhere(gotFilter),
        ...(gotFilter === undefined ? { leftover: 'NULLABLE_UNIQUE' } : {}),
      });
    }
  }
  // Only an index named the way norm names one is counted as extra: the
  // engine adds its own, for a primary key or a foreign key.
  const prefix = stored(cat, e, '');
  for (const name of actual.keys()) {
    const rest = name.slice(prefix.length);
    if (
      name.startsWith(prefix) &&
      (rest.startsWith(cat.fold(`ix_${e.name}_`)) ||
        rest.startsWith(cat.fold(`ux_${e.name}_`)) ||
        (cat.dialect === 'mongo' && rest.startsWith(`ul_${e.name}_`))) &&
      !wanted.has(name)
    ) {
      out.push({ kind: 'extra', object: 'index', entity, name });
    }
  }
}
