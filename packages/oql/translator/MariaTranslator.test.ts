import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { MariaTranslator } from './MariaTranslator.ts';
import type { Query } from '../types/mod.ts';

const mariadb = new MariaTranslator();
const mysql = new MariaTranslator({ flavour: 'mysql' });

describe('oql.MariaTranslator flavour', () => {
  it('defaults to mariadb', () => {
    asserts.assertEquals(mariadb.Flavour, 'mariadb');
    asserts.assertEquals(mysql.Flavour, 'mysql');
  });

  it('writes no RETURNING for mysql on INSERT and UPSERT', () => {
    const insert = {
      type: 'INSERT',
      table: 'users',
      columns: ['id', 'name'],
      data: { id: 1, name: 'Ada' },
    } satisfies Query<'INSERT'>;
    const upsert = {
      type: 'UPSERT',
      table: 'users',
      columns: ['id', 'name'],
      data: { id: 1, name: 'Ada' },
      conflictKeys: ['@id'],
    } satisfies Query<'UPSERT'>;
    const insertSql =
      'INSERT INTO `users` (`id`, `name`) VALUES (:p_0:, :p_1:)';
    const upsertSql = insertSql +
      ' ON DUPLICATE KEY UPDATE `name` = VALUES(`name`)';
    asserts.assertEquals(
      mariadb.insert(insert).sql,
      `${insertSql} RETURNING \`id\`, \`name\``,
    );
    asserts.assertEquals(mysql.insert(insert).sql, insertSql);
    asserts.assertEquals(
      mariadb.upsert(upsert).sql,
      `${upsertSql} RETURNING \`id\`, \`name\``,
    );
    asserts.assertEquals(mysql.upsert(upsert).sql, upsertSql);
  });

  it('writes a UUID column as CHAR(36) for mysql, in CREATE and ALTER', () => {
    const create = {
      type: 'CREATE_TABLE',
      table: 'tokens',
      columns: { id: { type: 'UUID', nullable: false } },
    } satisfies Query<'CREATE_TABLE'>;
    const alter = {
      type: 'ALTER_TABLE',
      table: 'tokens',
      addColumns: { owner: { type: 'UUID' } },
    } satisfies Query<'ALTER_TABLE'>;
    asserts.assertEquals(
      mariadb.createTable(create).map((s) => s.sql),
      ['CREATE TABLE `tokens` (`id` UUID NOT NULL)'],
    );
    asserts.assertEquals(
      mysql.createTable(create).map((s) => s.sql),
      ['CREATE TABLE `tokens` (`id` CHAR(36) NOT NULL)'],
    );
    asserts.assertEquals(
      mysql.alterTable(alter).map((s) => s.sql),
      ['ALTER TABLE `tokens` ADD COLUMN `owner` CHAR(36)'],
    );
  });

  it('writes CREATE INDEX without IF NOT EXISTS for mysql', () => {
    const q = {
      type: 'CREATE_INDEX',
      table: 'users',
      index: 'users_name',
      columns: ['@name'],
      ifNotExists: true,
    } satisfies Query<'CREATE_INDEX'>;
    asserts.assertEquals(
      mariadb.createIndex(q).sql,
      'CREATE INDEX IF NOT EXISTS `users_name` ON `users` (`name`)',
    );
    asserts.assertEquals(
      mysql.createIndex(q).sql,
      'CREATE INDEX `users_name` ON `users` (`name`)',
    );
  });

  it('casts a LITERAL JSON value to JSON for mysql, so a JSON column compares by value', () => {
    const q = {
      type: 'SELECT',
      table: 'items',
      columns: ['id', 'meta'],
      projection: { '@id': true },
      where: {
        '@meta': { $eq: { $$_expression: 'LITERAL', args: { a: 2 } } },
        '@id': { $eq: { $$_expression: 'LITERAL', args: 2 } },
      },
    } satisfies Query<'SELECT'>;
    const where = (sql: string) => sql.slice(sql.indexOf(' WHERE '));
    asserts.assertEquals(
      where(mariadb.select(q).sql),
      ' WHERE `meta` = :p_0: AND `id` = :p_1:',
    );
    asserts.assertEquals(
      where(mysql.select(q).sql),
      ' WHERE `meta` = CAST(:p_0: AS JSON) AND `id` = :p_1:',
    );
  });

  it('ends a forUpdate SELECT with FOR UPDATE for mysql too', () => {
    asserts.assertEquals(
      mysql.select({
        type: 'SELECT',
        table: 'jobs',
        columns: ['id'],
        projection: { '@id': true },
        limit: 1,
        forUpdate: true,
      }).sql,
      'SELECT `id` AS `id` FROM `jobs` LIMIT 1 FOR UPDATE',
    );
  });

  it('values() selects each value under its key, an expression as its SQL', () => {
    asserts.assertEquals(
      mysql.values({ id: { $$_expression: 'UUID' }, name: 'Ada' }),
      { sql: 'SELECT UUID() AS `id`, :p_0: AS `name`', params: { p_0: 'Ada' } },
    );
  });
});
