import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasCanonicalNumbers, numberSource, repeatedMember } from '../lib/json-members.mjs';

// JSON.parse keeps only the last of repeated members, so the scan reads the
// text itself: it finds the first member name an object repeats, compared
// after escapes are decoded, with where it sits.
test('the first repeated member name is found with its position and its path of decoded steps', () => {
  const nested = '{"a":1,"b":{"c":1,"\\u0063":2}}';
  assert.deepEqual(repeatedMember(nested), { name: 'c', position: nested.indexOf('"\\u0063"'), path: ['b', 'c'] });
  const inArray = '{"p":[{"x":1},{"x":1,"y":[],"x":2}]}';
  assert.deepEqual(repeatedMember(inArray), { name: 'x', position: inArray.lastIndexOf('"x"'), path: ['p', 1, 'x'] });
  const root = '{"k":"a\\"b","k":0}';
  assert.deepEqual(repeatedMember(root), { name: 'k', position: root.lastIndexOf('"k"'), path: ['k'] });
});

test('unique names, the same name in sibling objects and names inside strings are not repeats', () => {
  for (const text of ['{}', '[]', '"x"', '{"a":{"a":1},"b":[{"a":1},{"a":2}]}', '{"a":"{\\"a\\":1,\\"a\\":2}"}']) {
    assert.equal(repeatedMember(text), null, text);
  }
});

test('deep nesting is scanned without recursion', () => {
  const depth = 10_000;
  assert.equal(repeatedMember(`{"profiles":${'['.repeat(depth)}"x"${']'.repeat(depth)}}`), null);
  assert.deepEqual(repeatedMember(`${'['.repeat(depth)}{"a":1,"a":2}${']'.repeat(depth)}`)?.path, [
    ...Array(depth).fill(0),
    'a',
  ]);
});

test('numberSource reads the raw numeric token at a decoded member path without recursion', () => {
  const depth = 10_000;
  const deep = `{"meta":${'['.repeat(depth)}0${']'.repeat(depth)},"data":{"version":1.0}}`;
  assert.equal(numberSource(deep, ['data', 'version']), '1.0');
  const deepRounded = `{"meta":${'['.repeat(depth)}0${']'.repeat(depth)},"data":{"version":1.0000000000000001}}`;
  assert.equal(numberSource(deepRounded, ['data', 'version']), '1.0000000000000001');
  assert.equal(numberSource('{"\\u0064ata":{"versio\\u006e":10e-1}}', ['data', 'version']), '10e-1');
  assert.equal(numberSource('{"data":{"version":-0}}', ['data', 'version']), '-0');
  for (const absent of [
    '{}',
    '{"data":{}}',
    '{"data":{"version":"1"}}',
    '{"data":{"version":true}}',
    '{"data":{"version":null}}',
    '{"data":{"version":{}}}',
    '{"data":{"version":[1]}}',
    '{"data":[{"version":1}]}',
  ]) {
    assert.equal(numberSource(absent, ['data', 'version']), undefined, absent);
  }
});

test('hasCanonicalNumbers accepts canonical and number-free JSON and refuses equivalent, rounded, negative-zero and deep noncanonical numbers', () => {
  const depth = 10_000;
  for (const ok of [
    '{}',
    '[]',
    '"1.0"',
    '{"a":"1.0000000000000001","b":true,"c":null}',
    '{"n":0,"neg":-42,"frac":1.5,"big":1e+21}',
    `{"nested":${'['.repeat(depth)}1${']'.repeat(depth)}}`,
  ]) {
    assert.equal(hasCanonicalNumbers(ok), true, ok);
  }
  for (const bad of [
    '{"v":1.0}',
    '{"v":30.0}',
    '{"v":-0}',
    '{"v":1e2}',
    '{"v":1.0000000000000001}',
    '{"v":30.0000000000000001}',
    `{"nested":${'['.repeat(depth)}1.0${']'.repeat(depth)}}`,
  ]) {
    assert.equal(hasCanonicalNumbers(bad), false, bad);
  }
});
