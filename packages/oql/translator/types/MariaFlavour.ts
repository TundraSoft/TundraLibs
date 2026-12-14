/**
 * The server a `MariaTranslator` writes SQL for: `'mariadb'` (the default)
 * or `'mysql'`. The two share the `maria` dialect; a few statements are
 * spelled differently on MySQL, which has no `RETURNING`, no `UUID` column
 * type and no `CREATE INDEX IF NOT EXISTS`.
 */
export type MariaFlavour = 'mariadb' | 'mysql';
