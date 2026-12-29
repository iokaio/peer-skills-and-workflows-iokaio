// NDJSON trace line framing shared by all engine adapters.
// Skips blank lines and decodes each non-empty line, accepting only non-null,
// non-array JSON objects as trace events.

import { repeatedMember } from '../../../tools/lib/json-members.mjs';

/**
 * Each non-empty line of `text`, tagged: `{ ok: true, value }` for a non-null,
 * non-array JSON object and `{ ok: false, raw }` (the line as written) for a
 * malformed or non-object line. The tag, not any field of the decoded event,
 * marks a failure, so a valid event may carry any member name, including
 * `unparsed`. With `rejectRepeatedMembers`, an object line in which any object
 * repeats a member name (compared after decoding escapes, so `"a"` and
 * `"\u0061"` are one name) is also a failure, `{ ok: false, raw, repeated }`,
 * where `repeated` is the first such member as `repeatedMember` reports it;
 * `JSON.parse` would otherwise keep only the last value silently. The option is
 * off by default, so `parseJsonLines` decodes as before.
 */
export function decodeJsonLines(text, { rejectRepeatedMembers = false } = {}) {
  const lines = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      lines.push({ ok: false, raw: line });
      continue;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      lines.push({ ok: false, raw: line });
      continue;
    }
    const repeated = rejectRepeatedMembers ? repeatedMember(line) : null;
    if (repeated) lines.push({ ok: false, raw: line, repeated });
    else lines.push({ ok: true, value: parsed });
  }
  return lines;
}

/**
 * A `repeatedMember` path as readable text: names joined by `.`, array
 * indexes in brackets, such as `data.toolRequests[0].name`.
 */
export function memberPath(steps) {
  return steps
    .map((step, index) => (typeof step === 'number' ? `[${step}]` : index === 0 ? step : `.${step}`))
    .join('');
}
/**
 * The events of `text` as `decodeJsonLines` decodes them, with each malformed
 * or non-object line retained as `{ unparsed: line }`. A valid event that
 * itself carries `unparsed` is indistinguishable here; use `decodeJsonLines`
 * where that matters.
 */
export function parseJsonLines(text) {
  return decodeJsonLines(text).map((line) => (line.ok ? line.value : { unparsed: line.raw }));
}
