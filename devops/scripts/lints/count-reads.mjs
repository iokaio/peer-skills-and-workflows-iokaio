// Count observable text reads made by a synchronous parser run, so linear-work
// tests do not depend on wall-clock time or machine load.
//
// Coverage and weighting: every instrumented call adds at least 1, and every
// instrumented property is restored in `finally`.
// - `charCodeAt`, `codePointAt`, `charAt`, `slice`, `substring`, `substr`:
//   returned string length (minimum 1) for string results, or 1 otherwise.
// - `indexOf`, `includes`: forward search distance from normalized start
//   position `clamp(trunc(Number(pos) || 0), 0, length)` to match end
//   (`found + needle.length`) or text end (`length`), minimum 1 (`includes`
//   locates the match through the saved uninstrumented `indexOf`).
// - `lastIndexOf`: 1 when `needle.length > length`; otherwise reverse distance
//   from the end of the first candidate tried (`from + needle.length`, with
//   `from = clamp(trunc(isNaN(pos) ? length : pos), 0, length - needle.length)`)
//   back to `max(result, 0)`, minimum 1.
// - `split`: `max(length, 1)`.
// - Vendored YAML `Lexer.prototype.buffer` property reads: 1 per read.
//
// Uncounted operations: direct bracket indexing outside the YAML lexer's
// `buffer`, reads performed internally by regular expressions, and
// uninstrumented `String.prototype` methods such as `startsWith`, `endsWith`,
// `match`, `matchAll`, `search`, `replace`, and `replaceAll`.

import { loadYaml } from '../../../tools/lib/yaml.mjs';

const SIMPLE_METHODS = ['charCodeAt', 'codePointAt', 'charAt', 'slice', 'substring', 'substr'];
const ALL_METHODS = [...SIMPLE_METHODS, 'indexOf', 'includes', 'lastIndexOf', 'split'];

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

function forwardSearchWeight(length, needleLength, rawPos, found) {
  const from = clamp(Math.trunc(Number(rawPos) || 0), 0, length);
  const end = found === -1 ? length : found + needleLength;
  return Math.max(end - from, 1);
}

function reverseSearchWeight(length, needleLength, rawPos, found) {
  if (needleLength > length) return 1;
  const position = Number(rawPos);
  const from = clamp(Math.trunc(Number.isNaN(position) ? length : position), 0, length - needleLength);
  return Math.max(from - Math.max(found, 0) + needleLength, 1);
}

/**
 * Run synchronous `work` while counting observable text reads, restoring every
 * instrumented property even when `work` throws.
 */
export function countReads(work) {
  const { Lexer } = loadYaml();
  let count = 0;
  const savedStrings = {};
  for (const name of ALL_METHODS) savedStrings[name] = String.prototype[name];

  for (const name of SIMPLE_METHODS) {
    const original = savedStrings[name];
    String.prototype[name] = function countedStringMethod(...args) {
      const result = Reflect.apply(original, this, args);
      count += typeof result === 'string' ? Math.max(result.length, 1) : 1;
      return result;
    };
  }
  String.prototype.indexOf = function countedIndexOf(...args) {
    const result = Reflect.apply(savedStrings.indexOf, this, args);
    count += forwardSearchWeight(String(this).length, String(args[0]).length, args[1], result);
    return result;
  };
  String.prototype.includes = function countedIncludes(...args) {
    const result = Reflect.apply(savedStrings.includes, this, args);
    const found = Reflect.apply(savedStrings.indexOf, this, args);
    count += forwardSearchWeight(String(this).length, String(args[0]).length, args[1], found);
    return result;
  };
  String.prototype.lastIndexOf = function countedLastIndexOf(...args) {
    const result = Reflect.apply(savedStrings.lastIndexOf, this, args);
    count += reverseSearchWeight(String(this).length, String(args[0]).length, args[1], result);
    return result;
  };
  String.prototype.split = function countedSplit(...args) {
    const result = Reflect.apply(savedStrings.split, this, args);
    count += Math.max(String(this).length, 1);
    return result;
  };

  const buffers = new WeakMap();
  const originalBuffer = Object.getOwnPropertyDescriptor(Lexer.prototype, 'buffer');
  Object.defineProperty(Lexer.prototype, 'buffer', {
    configurable: true,
    get() {
      count += 1;
      return buffers.get(this);
    },
    set(value) {
      buffers.set(this, value);
    },
  });
  try {
    work();
  } finally {
    Object.assign(String.prototype, savedStrings);
    if (originalBuffer) Object.defineProperty(Lexer.prototype, 'buffer', originalBuffer);
    else delete Lexer.prototype.buffer;
  }
  return count;
}
