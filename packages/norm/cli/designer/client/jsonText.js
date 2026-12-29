// Where an issue is in the text of a design file. The text may be broken
// JSON, so this reads it with its own scanner, which keeps what it read
// up to the first error and says where that is.

/** What names an item of each list in an issue path. */
const NAMED_BY = {
  entities: 'key',
  columns: 'name',
  fk: 'alias',
  index: 'name',
  unique: 'name',
};

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const STRING = /"(?:[^"\\\n\r\t]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
const SPACE = /[ \t\n\r]*/y;
const WORD = /true|false|null/y;

/**
 * Scan `text`. A node is `{ start, end, value?, members?, items? }`:
 * `value` for a scalar, `members` (`{ name, start, end, node }`, the range
 * of the quoted name) for an object, `items` for a list. `error` is the
 * offset of the first syntax error.
 */
function scan(text) {
  let at = 0;
  let error;
  const fail = () => {
    error ??= at;
    throw new SyntaxError('stop');
  };
  const take = (pattern) => {
    pattern.lastIndex = at;
    const found = pattern.exec(text)?.[0];
    if (found !== undefined) at += found.length;
    return found;
  };
  const expect = (char) => {
    take(SPACE);
    if (text[at] !== char) fail();
    at++;
  };
  /** The entries of an object or a list, up to its closing `char`. */
  const entries = (char, read) => {
    at++;
    take(SPACE);
    if (text[at] === char) return void at++;
    for (;;) {
      take(SPACE);
      read();
      take(SPACE);
      if (text[at] !== ',') break;
      at++;
    }
    expect(char);
  };
  const value = (node) => {
    take(SPACE);
    node.start = at;
    if (text[at] === '{') {
      node.members = [];
      entries('}', () => {
        const start = at;
        const name = take(STRING) ?? fail();
        const member = { name: JSON.parse(name), start, end: at, node: {} };
        expect(':');
        node.members.push(member);
        value(member.node);
      });
    } else if (text[at] === '[') {
      node.items = [];
      entries(']', () => {
        node.items.push({});
        value(node.items.at(-1));
      });
    } else {
      node.value = JSON.parse(
        take(STRING) ?? take(WORD) ?? take(NUMBER) ?? fail(),
      );
    }
    node.end = at;
  };
  const root = {};
  try {
    value(root);
    take(SPACE);
    if (at < text.length) fail();
  } catch (e) {
    // Nesting too deep to follow (RangeError) is no syntax error.
    if (!(e instanceof RangeError)) error ??= at;
  }
  return { root, error };
}

const memberOf = (node, name) => node.members?.find((m) => m.name === name);

/** The range that stands for `member`: a scalar with its name, or only
 * the name of a list or an object. */
const rangeOf = ({ start, end, node }) =>
  node.members || node.items || node.end === undefined
    ? [start, end]
    : [start, node.end];

/**
 * The `[start, end]` of what `path` names in `text`, or of the nearest
 * thing around it that is there. With an empty path: the first syntax
 * error, when there is one. Undefined when nothing can be pointed at.
 */
export function locate(text, path) {
  const { root, error } = scan(text);
  if (path === '') {
    return error === undefined
      ? undefined
      : [Math.min(error, Math.max(0, text.length - 1)), error + 1];
  }
  let node = root;
  let range;
  let list;
  for (const step of path.split('.')) {
    if (node.items !== undefined) {
      const by = NAMED_BY[list] ?? 'name';
      const item = node.items.find((i) =>
        memberOf(i, by)?.node.value === step
      ) ??
        node.items[/^\d+$/.test(step) ? Number(step) : -1];
      if (item === undefined) break;
      const label = memberOf(item, by);
      range = label === undefined
        ? [item.start, item.start + 1]
        : rangeOf(label);
      node = item;
    } else {
      const member = memberOf(node, step);
      if (member === undefined) break;
      range = rangeOf(member);
      node = member.node;
      list = step;
    }
  }
  return range;
}
