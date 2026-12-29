// Checks of raw JSON text for what `JSON.parse` hides: it keeps only the last
// of repeated members and rounds numbers, so their spelling is lost. Every
// check takes text already known to be one valid JSON value.

const NUMBER = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/**
 * One linear pass over `text` with an explicit stack, so nesting of any depth
 * is read without recursion. It calls `onName(name, position, open)` at each
 * member name, decoded, with the index of its opening quote, and
 * `onNumber(source, open)` at each number, as written. `open` holds one
 * `{ names, step }` per open container, outermost first: `step` is the current
 * member name or array index, and `names` is null for an array and otherwise a
 * set, empty at first, in which `onName` can keep the object's names. The first
 * result other than undefined ends the pass and is returned.
 */
function scan(text, { onName, onNumber }) {
  const open = [];
  let expectName = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      let end = index + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      if (expectName) {
        const name = JSON.parse(text.slice(index, end + 1));
        open.at(-1).step = name;
        expectName = false;
        const result = onName?.(name, index, open);
        if (result !== undefined) return result;
      }
      index = end;
    } else if (char === '{') {
      open.push({ names: new Set(), step: null });
      expectName = true;
    } else if (char === '[') {
      open.push({ names: null, step: 0 });
    } else if (char === '}' || char === ']') {
      open.pop();
      expectName = false;
    } else if (char === ',') {
      const container = open.at(-1);
      if (container.names) expectName = true;
      else container.step += 1;
    } else if (onNumber && (char === '-' || (char >= '0' && char <= '9'))) {
      NUMBER.lastIndex = index;
      const [source] = NUMBER.exec(text);
      const result = onNumber(source, open);
      if (result !== undefined) return result;
      index += source.length - 1;
    }
  }
  return undefined;
}

/**
 * The first member name that one object of `text` repeats, as
 * `{ name, position, path }`, or null when none does. `name` is the decoded
 * name, so `"path"` and `"\u0070ath"` are one member; `position` is the index of
 * the repeated name's opening quote; `path` holds the decoded steps from the
 * root to the repeated member: names for objects and indexes for arrays.
 */
export function repeatedMember(text) {
  const onName = (name, position, open) => {
    const { names } = open.at(-1);
    if (names.has(name)) return { name, position, path: open.map(({ step }) => step) };
    names.add(name);
    return undefined;
  };
  return scan(text, { onName }) ?? null;
}

/**
 * The number at the member path `names`, exactly as `text` writes it, or
 * undefined when that member is missing or is not a number. `names` are decoded
 * names from the root, each a member of an object. `text` must repeat no member.
 */
export function numberSource(text, names) {
  const onNumber = (source, open) =>
    open.length === names.length && names.every((name, depth) => open[depth].step === name) ? source : undefined;
  return scan(text, { onNumber });
}

/**
 * Whether `text` writes every number as `JSON.stringify` would. `1.0`, `1e2`,
 * `-0` and `1.0000000000000001` are not canonical.
 */
export function hasCanonicalNumbers(text) {
  const onNumber = (source) => (source === String(Number(source)) ? undefined : false);
  return scan(text, { onNumber }) ?? true;
}
