/**
 * One place where the live database differs from the applied head
 * snapshot, as `Migrator.verify()` reports it.
 *
 * @since 1.16.0
 */
export type VerifyFinding = {
  /** `missing`: the snapshot has it and the database does not.
   * `extra`: the database has it on a table the snapshot names, and the
   * snapshot does not. `differs`: both have it, and `expected` and
   * `actual` say how it differs. */
  readonly kind: 'missing' | 'extra' | 'differs';
  /** What kind of database object differs. */
  readonly object:
    | 'table'
    | 'view'
    | 'column'
    | 'primaryKey'
    | 'foreignKey'
    | 'index';
  /** The registry key of the entity the object belongs to. */
  readonly entity: string;
  /** The physical name: `schema.table` for a table, view or primary
   * key, `table.column`, a constraint or index name, or on SQLite, which
   * keeps no foreign-key names, `table → target (columns)`. */
  readonly name: string;
  /** What the snapshot asks for, for `differs`. */
  readonly expected?: string;
  /** What the database holds, for `differs`. */
  readonly actual?: string;
  /** Set when the finding is what a migration by norm 1.15 or earlier
   * left behind, which 1.16 does not repair:
   * - `MATERIALIZED_FLIP`: a view of the kind it had before its
   *   `materialized` flag changed.
   * - `VIEW_RENAME`: a view missing because it is still under the name
   *   or `dbSchema` an earlier version gave it; `actual` names it.
   * - `RENAMED_TABLE_FK`: a foreign key still named after the table's
   *   name before a rename.
   * - `FK_TO_VIEW`: a constraint for a foreign key whose target is a
   *   view.
   * - `FK_NOT_UNIQUE`: a constraint for a foreign key to columns that
   *   are not a primary key or unique group.
   * - `PRE_MIGRATE_FK`: on SQLite, a foreign key pointing at the
   *   `<table>__pre_migrate` copy a rebuild dropped.
   * - `FK_WRONG_DATABASE`: on MariaDB, a foreign key from a table with a
   *   `dbSchema` bound to a same-named table in that database instead of
   *   the connection's.
   * - `UNPREFIXED_COLLECTION`: on MongoDB, a collection of an entity
   *   with a `dbSchema` still under the bare name an earlier version
   *   used; `actual` names it.
   * - `NULLABLE_UNIQUE`: on MongoDB, a unique index over a nullable
   *   column built without the partial filter that lets in any number
   *   of documents with no value in it, or missing the plain `ul_`
   *   lookup index beside it. */
  readonly leftover?:
    | 'MATERIALIZED_FLIP'
    | 'VIEW_RENAME'
    | 'RENAMED_TABLE_FK'
    | 'FK_TO_VIEW'
    | 'FK_NOT_UNIQUE'
    | 'PRE_MIGRATE_FK'
    | 'FK_WRONG_DATABASE'
    | 'UNPREFIXED_COLLECTION'
    | 'NULLABLE_UNIQUE';
};
