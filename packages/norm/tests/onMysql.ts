/**
 * Whether a `maria` connection reached MySQL rather than MariaDB: only
 * MariaDB names itself in `VERSION()`.
 *
 * @param raw Runs one SQL statement on the connection.
 */
export async function onMysql(
  raw: (
    sql: string,
  ) => Promise<{ data: ReadonlyArray<Record<string, unknown>> }>,
): Promise<boolean> {
  const { data } = await raw('SELECT VERSION() AS v');
  return !/mariadb/i.test(String(data[0]?.v));
}
