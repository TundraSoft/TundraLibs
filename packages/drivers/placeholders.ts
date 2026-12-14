/**
 * @module
 *
 * The one `:name:` placeholder scanner every SQL engine rewrites through, so
 * the engines cannot drift apart on what counts as a placeholder. The same
 * quote and comment rules find an `INTO` keyword for the engines' read/write
 * classification.
 *
 * A placeholder is a colon, a letter or underscore, word characters, and a
 * closing colon. A colon that follows a colon never opens one, so a Postgres
 * cast chain such as `x::date::text` passes through. Placeholders are found
 * only outside quoted text and comments; what quotes and comments look like is
 * per dialect, and the per-dialect rules are listed in
 * `docs/Drivers-SQLEngine.md` under "Named parameters".
 */

/**
 * A `:name:` placeholder; capture group 1 is the name. No pattern here uses a
 * lookbehind, which Safari before 16.4 cannot parse: the character before a
 * match is checked in {@link replacePlaceholders}.
 */
const NAME = String.raw`:([A-Za-z_]\w*):`;
/**
 * The `INTO` keyword, matched with the `i` flag; capture group 1. Whether it
 * stands alone, not inside an identifier, is checked in {@link hasInto}.
 */
const INTO = '(into)';
const SINGLE = String.raw`'[^']*(?:''[^']*)*(?:'|$)`;
const SINGLE_BACKSLASH = String.raw`'[^'\\]*(?:(?:\\[\s\S]|'')[^'\\]*)*(?:'|$)`;
const DOUBLE = String.raw`"[^"]*(?:""[^"]*)*(?:"|$)`;
const DOUBLE_BACKSLASH = String.raw`"[^"\\]*(?:(?:\\[\s\S]|"")[^"\\]*)*(?:"|$)`;
const BACKTICK = '`[^`]*(?:``[^`]*)*(?:`|$)';
const BRACKET = String.raw`\[[^\]]*(?:\]|$)`;
const LINE_COMMENT = String.raw`--[^\n]*`;
const BLOCK_COMMENT = String.raw`\/\*[\s\S]*?(?:\*\/|$)`;
/** The opener of a Postgres `$$…$$` / `$tag$…$tag$`, which its closer repeats. */
const DOLLAR_TAG = String.raw`[A-Za-z_\u0080-\uFFFF][\w\u0080-\uFFFF]*`;
const DOLLAR_OPEN = String.raw`\$(?:${DOLLAR_TAG})?\$`;
/** MariaDB comments: `#`, and `--` only when a space or control character follows. */
const MARIA_LINE_COMMENT = String.raw`(?:#|--(?=[\x00-\x20]|$))[^\n]*`;
/** Postgres `E'…'`, matched from its quote once the `E` is known to open it. */
const ESCAPE_STRING = new RegExp(SINGLE_BACKSLASH, 'y');
/** A character that can end an identifier, so a `$` or `E` after it is part of it. */
const IDENT_CHAR = /[\w$]/;
/** A character of an unquoted identifier in any dialect. */
const WORD_CHAR = /[\w$\u0080-\uFFFF]/;

/** One scanner per dialect for a token, plus one for an unknown dialect. */
type Scanners = { dialects: ReadonlyMap<string, RegExp>; fallback: RegExp };

/** Scanners that match `token`, which must hold capture group 1, or skip a
 * quote or comment. */
const scanners = (token: string, flags: string): Scanners => {
  const scanner = (...skip: string[]): RegExp =>
    new RegExp([token, ...skip].join('|'), flags);
  return {
    dialects: new Map([
      [
        'postgres',
        // Dollar quotes and block comments: the opener alone, the end found
        // by `postgresSkipEnd`.
        scanner(SINGLE, DOUBLE, DOLLAR_OPEN, LINE_COMMENT, String.raw`\/\*`),
      ],
      [
        'maria',
        scanner(
          SINGLE_BACKSLASH,
          DOUBLE_BACKSLASH,
          BACKTICK,
          MARIA_LINE_COMMENT,
          BLOCK_COMMENT,
        ),
      ],
      [
        'sqlite',
        scanner(
          SINGLE,
          DOUBLE,
          BACKTICK,
          BRACKET,
          LINE_COMMENT,
          BLOCK_COMMENT,
        ),
      ],
    ]),
    fallback: scanner(SINGLE, DOUBLE, LINE_COMMENT, BLOCK_COMMENT),
  };
};

const PLACEHOLDER_SCANNERS = scanners(NAME, 'g');
const INTO_SCANNERS = scanners(INTO, 'gi');

/**
 * Calls `onToken` with each match of the scanner's capture group 1 that lies
 * outside quoted text and comments, left to right, until it returns `true`.
 * `onToken` may move the scanner's `lastIndex` to resume elsewhere.
 */
function scan(
  sql: string,
  dialect: string,
  from: Scanners,
  onToken: (m: RegExpExecArray, re: RegExp) => boolean,
): void {
  const re = from.dialects.get(dialect) ?? from.fallback;
  const postgres = dialect === 'postgres';
  re.lastIndex = 0;
  for (let m = re.exec(sql); m !== null; m = re.exec(sql)) {
    if (m[1] !== undefined) {
      if (onToken(m, re)) return;
    } else if (postgres && sql[m.index] !== '"') {
      // A quoted identifier, the commonest match in OQL's SQL, needs no more
      // work. The text is read from `sql`, not `m[0]`, which is slow on Bun.
      re.lastIndex = postgresSkipEnd(sql, m.index, re.lastIndex);
    }
  }
}

/**
 * Replaces every `:name:` placeholder outside quoted text and comments with
 * what `replace` returns for its name, calling `replace` once per occurrence,
 * left to right. The scanners are shared, so `replace` must not call back in.
 *
 * @param sql - The statement.
 * @param dialect - The engine's translator dialect; an unknown one gets the
 *   standard SQL quoting rules.
 * @param replace - Returns the text that stands in for one placeholder.
 * @returns The statement with every placeholder replaced.
 */
export function replacePlaceholders(
  sql: string,
  dialect: string,
  replace: (name: string) => string,
): string {
  let out = '';
  let last = 0;
  scan(sql, dialect, PLACEHOLDER_SCANNERS, (m, re) => {
    const at = m.index;
    // A colon that follows a colon never opens a placeholder.
    if (sql[at - 1] === ':') {
      re.lastIndex = at + 1;
      return false;
    }
    out += sql.slice(last, at) + replace(m[1]!);
    last = re.lastIndex;
    return false;
  });
  return last === 0 ? sql : out + sql.slice(last);
}

/**
 * Whether `sql` has the keyword `INTO`, in any case, outside quoted text and
 * comments, by the quoting rules of `dialect`. `INTO` inside a longer
 * identifier, such as `pinto` or `into_x`, does not count.
 *
 * @param sql - The statement.
 * @param dialect - The engine's translator dialect; an unknown one gets the
 *   standard SQL quoting rules.
 */
export function hasInto(sql: string, dialect: string): boolean {
  let found = false;
  scan(sql, dialect, INTO_SCANNERS, (m, re) => {
    found = !WORD_CHAR.test(sql[m.index - 1] ?? ' ') &&
      !WORD_CHAR.test(sql[re.lastIndex] ?? ' ');
    return found;
  });
  return found;
}

/** Whether the character before `index` can end an identifier. */
const endsIdent = (sql: string, index: number): boolean =>
  index > 0 && IDENT_CHAR.test(sql[index - 1]!);

/**
 * Where scanning resumes after the Postgres quote, quote opener or comment
 * opener that the scanner regex matched from `at` to `end`.
 *
 * - A dollar quote ends at the next copy of its opener. A `$` that ends an
 *   identifier opens none, so `a$b$c` is left alone: resume one character
 *   on.
 * - A `'` after an `E` that does not end an identifier opens an `E'…'`
 *   string, where a backslash escapes.
 * - A block comment nests, so it ends at the `*` + `/` that closes its own
 *   opener.
 */
function postgresSkipEnd(
  sql: string,
  at: number,
  end: number,
): number {
  const c = sql[at];
  if (c === '$') {
    if (endsIdent(sql, at)) return at + 1;
    const close = sql.indexOf(sql.slice(at, end), end);
    return close === -1 ? sql.length : close + end - at;
  }
  if (c === "'") {
    const e = sql[at - 1];
    if ((e !== 'e' && e !== 'E') || endsIdent(sql, at - 1)) return end;
    ESCAPE_STRING.lastIndex = at;
    // No match only for a string left open after a trailing backslash.
    return ESCAPE_STRING.exec(sql) === null
      ? sql.length
      : ESCAPE_STRING.lastIndex;
  }
  if (c === '/') return nestedCommentEnd(sql, end);
  return end;
}

/**
 * The index after the `*` + `/` that closes a block comment whose opener ends
 * at `from`, counting the openers nested inside it; the statement's length
 * when it never closes.
 */
function nestedCommentEnd(sql: string, from: number): number {
  let depth = 1;
  for (let i = from; i < sql.length - 1; i++) {
    const c = sql[i];
    if (c === '/' && sql[i + 1] === '*') {
      depth++;
      i++;
    } else if (c === '*' && sql[i + 1] === '/') {
      if (--depth === 0) return i + 2;
      i++;
    }
  }
  return sql.length;
}
