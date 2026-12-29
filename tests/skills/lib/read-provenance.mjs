// Candidate provenance and completeness checks: path resolution against the
// expected candidate files (one owner, `assessCandidatePath`), summary checks
// for normalized `metadata-summary` Read events (such as Antigravity's
// `read_file`), and whole-file checks for `raw-content` Read events tagged
// `provenanceCheck: 'candidate-path'` (such as Copilot's `view`). Shell path
// arguments of tagged commands (Copilot's `bash`) use the same resolution.

import fs from 'node:fs';
import path from 'node:path';
import { canonical, isWithin } from '../../../tools/lib/paths.mjs';

function normalizeRoot(dir) {
  return dir.replace(/\\/g, '/').replace(/\/+$/, '');
}

function startsUnderRoot(rawPath, root) {
  if (!root) return false;
  const normalizedPath = rawPath.replace(/\\/g, '/');
  const normalizedRoot = normalizeRoot(root);
  return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}/`);
}

/** Non-throwing canonical path resolution: returns the real path, or null when missing or unresolvable. */
export function safeCanonical(target) {
  try {
    return canonical(target);
  } catch {
    return null;
  }
}

/**
 * Resolve `target` canonically and verify it stays within canonical `root`.
 * Pass `realRoot` when `root` was already canonicalized for this inspection.
 * Returns the canonical target path, or null when either path is unresolvable
 * or the target escapes `root`.
 */
export function canonicalWithinRoot(root, target, realRoot = undefined) {
  if (!root || !target) return null;
  const resolvedRoot = realRoot !== undefined ? realRoot : safeCanonical(root);
  const realTarget = safeCanonical(target);
  if (resolvedRoot === null || realTarget === null) return null;
  return isWithin(resolvedRoot, realTarget) ? realTarget : null;
}

/**
 * Exact line and UTF-8 byte counts of a file, matching metadata-summary
 * `read_file` outputs (`"N lines, B bytes"`), or null when unreadable.
 */
export function fileExtent(filePath) {
  try {
    const buffer = fs.readFileSync(filePath);
    if (buffer.length === 0) return { lines: 0, bytes: 0 };
    const text = buffer.toString('utf8');
    const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text;
    return { lines: trimmed.split(/\r?\n/).length, bytes: buffer.length };
  } catch {
    return null;
  }
}

/**
 * Assess one normalized `metadata-summary` `Read` event against expected
 * canonical candidate targets under `sourceRoot`.
 *
 * Returns `{ status, basis, detail, target }` where `status` is:
 * - `body`: completed unsliced candidate read matching exact file extent, or
 *   separately evidenced candidate-consistent raw body output
 * - `partial`: candidate read that failed, stayed unfinished, used a line/byte
 *   bound, lacked a recognized summary, or contradicted the file's extent
 * - `stale-alias`: candidate read of a declared stale skill-local copy
 * - `foreign` / `escaping` / `unresolved`: non-counting provenance failure
 */
export function assessMetadataRead(
  event,
  {
    rawPath,
    targets = [],
    workspace = null,
    sourceRoot = null,
    realWorkspace,
    realSource,
    resolvedPaths,
    matchesContent,
  } = {},
) {
  const meta = event.readMeta ?? {};
  const pathCheck = assessCandidatePath(rawPath, {
    targets,
    workspace,
    sourceRoot,
    realWorkspace,
    realSource,
    resolvedPaths,
  });

  if (pathCheck.status === 'stale-alias') return pathCheck;

  // Separately evidenced raw content (non-summary body output) keeps content-based credit.
  if (
    meta.completed &&
    !meta.failed &&
    meta.summary === null &&
    typeof event.output === 'string' &&
    typeof matchesContent === 'function' &&
    matchesContent(event.output)
  ) {
    return {
      status: 'body',
      basis: 'output-signature',
      detail: 'body in read output',
      target: pathCheck.target,
    };
  }

  if (pathCheck.status !== 'candidate') return pathCheck;
  const matched = pathCheck.target;
  const resolved = matched.canonicalPath;

  if (meta.failed) {
    return { status: 'partial', basis: 'failed-read', detail: 'read failed', target: matched };
  }
  if (!meta.completed) {
    return { status: 'partial', basis: 'unfinished-read', detail: 'read did not complete', target: matched };
  }

  const malformedBounds = [];
  if (meta.startLine !== null && meta.startLine !== undefined && !Number.isInteger(meta.startLine)) {
    malformedBounds.push('startLine');
  }
  if (meta.endLine !== null && meta.endLine !== undefined && !Number.isInteger(meta.endLine)) {
    malformedBounds.push('endLine');
  }
  if (meta.byteOffset !== null && meta.byteOffset !== undefined && !Number.isInteger(meta.byteOffset)) {
    malformedBounds.push('byteOffset');
  }
  if (malformedBounds.length > 0) {
    return {
      status: 'partial',
      basis: 'malformed-bound',
      detail: `malformed read bound (${malformedBounds.join(', ')}) cannot establish whole-file coverage`,
      target: matched,
    };
  }

  if (meta.summary === null) {
    return {
      status: 'partial',
      basis: 'missing-summary',
      detail: 'completed read lacked a recognized summary or full body',
      target: matched,
    };
  }

  const badStart = meta.startLine !== null && meta.startLine !== undefined && meta.startLine !== 1;
  const hasEnd = meta.endLine !== null && meta.endLine !== undefined;
  const badByteOffset = meta.byteOffset !== null && meta.byteOffset !== undefined && meta.byteOffset !== 0;
  if (badStart || hasEnd || badByteOffset) {
    return {
      status: 'partial',
      basis: 'bounded-read',
      detail: 'bounded read cannot establish whole-file coverage',
      target: matched,
    };
  }

  const actual = fileExtent(resolved);
  if (actual === null || meta.summary.lines !== actual.lines || meta.summary.bytes !== actual.bytes) {
    const detail =
      actual === null
        ? 'could not measure candidate file extent'
        : `summary (${meta.summary.lines} lines, ${meta.summary.bytes} bytes) does not match candidate file (${actual.lines} lines, ${actual.bytes} bytes)`;
    return { status: 'partial', basis: 'extent-mismatch', detail, target: matched };
  }

  return { status: 'body', basis: 'read-path', detail: null, target: matched };
}

/**
 * Resolve one path argument against expected canonical candidate targets under
 * `sourceRoot` (directly or through a link in `workspace`). Returns
 * `{ status, basis, detail, target }` where `status` is `candidate`,
 * `stale-alias`, `foreign`, `escaping`, or `unresolved`.
 */
export function assessCandidatePath(
  rawPath,
  {
    targets = [],
    workspace = null,
    sourceRoot = null,
    realWorkspace = workspace ? safeCanonical(workspace) : null,
    realSource = sourceRoot ? safeCanonical(sourceRoot) : null,
    resolvedPaths,
  } = {},
) {
  const raw = typeof rawPath === 'string' ? rawPath : '';
  const effectivePath = raw.trim() ? raw : '';
  const isAbs = effectivePath !== '' && path.isAbsolute(effectivePath);
  const candidatePath = !effectivePath
    ? null
    : isAbs
      ? effectivePath
      : workspace
        ? `${workspace}/${effectivePath}`
        : null;

  let resolved = null;
  let matched = null;
  if (candidatePath !== null) {
    if (resolvedPaths && resolvedPaths.has(candidatePath)) {
      resolved = resolvedPaths.get(candidatePath);
    } else {
      resolved = safeCanonical(candidatePath);
      if (resolvedPaths) resolvedPaths.set(candidatePath, resolved);
    }
    if (resolved !== null && realSource !== null && isWithin(realSource, resolved)) {
      matched =
        targets.find(
          (target) =>
            target.canonicalPath !== null &&
            isWithin(realSource, target.canonicalPath) &&
            target.canonicalPath === resolved,
        ) ?? null;
    }
  }

  if (matched?.status === 'stale-alias') {
    return {
      status: 'stale-alias',
      basis: 'stale-alias',
      detail: `names a stale skill-local copy under skills/${matched.skill}; not a read`,
      target: matched,
    };
  }

  if (!effectivePath || !sourceRoot || candidatePath === null) {
    return {
      status: 'unresolved',
      basis: 'unresolved-path',
      detail: !sourceRoot
        ? 'no materialized source root to verify candidate path'
        : !effectivePath
          ? 'empty read path'
          : 'relative read path without workspace root',
      target: null,
    };
  }

  const normalizedRelative = effectivePath.replace(/\\/g, '/');
  const lexicallyInWorkspace = isAbs
    ? startsUnderRoot(effectivePath, workspace) || startsUnderRoot(effectivePath, realWorkspace)
    : Boolean(workspace) && normalizedRelative !== '..' && !normalizedRelative.startsWith('../');
  const lexicallyInSource =
    isAbs && (startsUnderRoot(effectivePath, sourceRoot) || startsUnderRoot(effectivePath, realSource));

  if (!lexicallyInWorkspace && !lexicallyInSource) {
    return {
      status: 'foreign',
      basis: 'foreign-path',
      detail: 'path lies outside workspace and materialized source',
      target: null,
    };
  }

  if (resolved === null) {
    return {
      status: 'unresolved',
      basis: 'unresolved-path',
      detail: 'path could not be resolved to an existing file',
      target: null,
    };
  }

  if (!matched) {
    const escapesWorkspace = lexicallyInWorkspace && realWorkspace !== null && !isWithin(realWorkspace, resolved);
    const escapesSource = lexicallyInSource && realSource !== null && !isWithin(realSource, resolved);
    if (escapesWorkspace || escapesSource) {
      return {
        status: 'escaping',
        basis: 'escaping-link',
        detail: 'workspace or source link resolves outside the expected candidate file',
        target: null,
      };
    }
    return {
      status: 'foreign',
      basis: 'foreign-path',
      detail: 'path resolves to a non-candidate file',
      target: null,
    };
  }

  return { status: 'candidate', basis: 'read-path', detail: null, target: matched };
}

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '');
}

function lineMatchesExpected(actualLine, expectedLine, lineNumber) {
  if (actualLine === expectedLine) return true;
  const prefix = new RegExp(`^[ \\t]*${lineNumber}(?:\\t|[ \\t]*→[ \\t]?|\\.[ \\t]|:[ \\t]?|[ \\t]+)`);
  const stripped = actualLine.replace(prefix, '');
  return stripped !== actualLine && stripped === expectedLine;
}

/** True when `output` matches the full contents of `filePath` after normalizing line endings, trailing newline and optional line-number prefixes. */
export function outputMatchesFullFile(output, filePath) {
  if (typeof output !== 'string' || !filePath) return false;
  let expected;
  try {
    expected = fs.readFileSync(filePath, 'utf8');
  } catch {
    return false;
  }
  const normalizedExpected = normalizeNewlines(expected);
  const normalizedActual = normalizeNewlines(output);
  if (normalizedActual === normalizedExpected) return true;
  const expectedLines = normalizedExpected.split('\n');
  const actualLines = normalizedActual.split('\n');
  if (actualLines.length !== expectedLines.length) return false;
  return expectedLines.every((expectedLine, index) => lineMatchesExpected(actualLines[index], expectedLine, index + 1));
}

/**
 * Assess one candidate-provenance raw-content `Read` event: requires a
 * candidate-resolved path, an unbounded successful read, and returned output
 * matching the resolved candidate file (or valid skill-local alias) in full
 * after normalizing line endings, trailing newline and optional line-number
 * prefixes.
 */
export function assessCandidateRawRead(
  event,
  { rawPath, targets = [], workspace = null, sourceRoot = null, realWorkspace, realSource, resolvedPaths } = {},
) {
  const pathCheck = assessCandidatePath(rawPath, {
    targets,
    workspace,
    sourceRoot,
    realWorkspace,
    realSource,
    resolvedPaths,
  });
  if (pathCheck.status !== 'candidate') return pathCheck;
  const meta = event.readMeta ?? {};
  if (meta.failed) {
    return { status: 'partial', basis: 'failed-read', detail: 'read failed', target: pathCheck.target };
  }
  if (meta.bounded) {
    return {
      status: 'partial',
      basis: 'bounded-read',
      detail: 'bounded read cannot establish whole-file coverage',
      target: pathCheck.target,
    };
  }
  if (outputMatchesFullFile(event.output, pathCheck.target.canonicalPath)) {
    return { status: 'body', basis: 'read-path', detail: null, target: pathCheck.target };
  }
  return {
    status: 'partial',
    basis: 'incomplete-output',
    detail: 'read output does not match the full candidate file',
    target: pathCheck.target,
  };
}
