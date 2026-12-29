// Materializing what an attempt runs against, all under the external run
// directory: the pinned source tree, a byte-exact copy of a case's fixture
// workspace, the engines' project-level skill links into that source tree,
// and a Git repository in the workspace as the retained trials had.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { repeatedMember } from '../../../tools/lib/json-members.mjs';
import { digestOfDirectories, digestOfManifest, manifestOf, sha256, snapshotOf, writeJson } from './common.mjs';

// Git for Windows accepts Git's /dev/null spelling but rejects Node's Windows device path.
const GIT_NULL = '/dev/null';
const GIT_IDENTITY = [
  '-c',
  'user.name=skill-suite',
  '-c',
  'user.email=skill-suite@localhost',
  '-c',
  'commit.gpgsign=false',
  '-c',
  `core.hooksPath=${GIT_NULL}`,
];

/** Git with the caller's checkout-specific variables and personal configuration out of the way. */
export function git(args, cwd, { input } = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('GIT_')) env[key] = value;
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = GIT_NULL;
  env.GIT_OPTIONAL_LOCKS = '0';
  const result = spawnSync('git', args, { cwd, env, input, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw new Error(`cannot run git ${args[0]}: ${result.error.message}`);
  if (result.status !== 0)
    throw new Error(`git ${args.join(' ')} failed (${result.status}): ${result.stderr.toString('utf8').trim()}`);
  return result.stdout;
}

/** The tree id that `treeish` names in `repo`, or a thrown error. */
export function resolveTree(repo, treeish) {
  return git(['rev-parse', '--verify', `${treeish}^{tree}`], repo)
    .toString('utf8')
    .trim();
}

/** Parse `git ls-tree -r -z` output into `{ mode, type, object, path }` records. */
function parseLsTree(listing) {
  const records = [];
  for (const record of listing.split('\0')) {
    if (!record) continue;
    const match = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t(.+)$/s.exec(record);
    if (!match) throw new Error(`unexpected ls-tree record: ${record}`);
    records.push({ mode: match[1], type: match[2], object: match[3], path: match[4] });
  }
  return records;
}

/**
 * Write the files of Git tree `tree` from `repo` into `dest` (created, must
 * not exist), file by file through `git cat-file`, preserving executable bits
 * and symbolic links. With `prefix`, only the files under that directory of
 * the tree are written, relative to it. Returns the file manifest and sorted
 * directory paths of the materialized tree.
 */
export function materializeTree(repo, tree, dest, prefix = null) {
  if (fs.existsSync(dest)) throw new Error(`source destination ${dest} already exists`);
  const listing = git(['ls-tree', '-r', '-z', tree, ...(prefix ? ['--', prefix] : [])], repo).toString('utf8');
  fs.mkdirSync(dest, { recursive: true });
  for (const { mode, type, object, path: fullPath } of parseLsTree(listing)) {
    if (type !== 'blob') continue;
    const relative = prefix ? fullPath.slice(`${prefix}/`.length) : fullPath;
    if (prefix && !fullPath.startsWith(`${prefix}/`)) continue;
    const target = path.join(dest, ...relative.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const content = git(['cat-file', 'blob', object], repo);
    if (mode === '120000') fs.symlinkSync(content.toString('utf8'), target);
    else fs.writeFileSync(target, content, { mode: mode === '100755' ? 0o755 : 0o644 });
  }
  return snapshotOf(dest);
}

// Directory plans must hash exactly the files that the copy will contain.
// Vendored runtime packages ship in both the authoring tree and plugin payload.
function includeSource(relative) {
  if (path.posix.basename(relative) === '.git') return false;
  if (path.posix.basename(relative) !== 'node_modules') return true;
  return /^(?:plugins\/peer\/)?tools\/vendor\/node_modules(?:\/|$)/.test(relative);
}

export function directoryDigest(source) {
  return digestOfManifest(manifestOf(source, { include: includeSource }));
}

/** Preview the same exclusions as the directory copy, including the two vendor trees. */
export function excludedFromSource(name, parent = '') {
  return !includeSource(parent ? parent + '/' + name : name);
}

/** Copy a source directory into `dest` and return its file manifest and sorted directory paths. */
export function materializeDirectory(source, dest) {
  if (fs.existsSync(dest)) throw new Error(`source destination ${dest} already exists`);
  fs.cpSync(source, dest, {
    recursive: true,
    errorOnExist: true,
    force: false,
    verbatimSymlinks: true,
    filter: (item) => includeSource(path.relative(source, item).split(path.sep).join('/')),
  });
  return snapshotOf(dest);
}

/**
 * The host path a filesystem lookup follows through a symbolic link whose
 * absolute target is `target`, with the path segments still to resolve after
 * the link appended as raw text. Nothing is normalized, so a `..` following a
 * linked directory resolves the way the filesystem resolves it, from that
 * directory's real location. Both source listers use it, matching what the
 * materialized copy (which keeps absolute links verbatim) resolves at launch.
 */
function hostPathThroughLink(target, remaining) {
  return remaining.length > 0 ? `${target.replace(/\/+$/, '')}/${remaining.join('/')}` : target;
}

/** `name` with only ASCII `A`–`Z` lowered: fixed matching that never applies Unicode case folding or normalization. */
export function asciiLower(name) {
  return name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/**
 * The entry names of one directory indexed by ASCII-lowered name, each list
 * sorted, leaving out every name `excluded(name)` drops.
 */
function foldedIndex(names, excluded) {
  const index = new Map();
  for (const name of names) {
    if (excluded(name)) continue;
    const folded = asciiLower(name);
    if (!index.has(folded)) index.set(folded, []);
    index.get(folded).push(name);
  }
  for (const variants of index.values()) variants.sort();
  return index;
}

/**
 * Per-lookup step limit for `existsFolded`. Ordinary lookups (including a
 * legitimate 40-hop symlink chain with several segments per target) finish in
 * well under a few hundred steps, so 4,096 leaves ample headroom while
 * stopping pathological queue-growing link graphs in milliseconds.
 */
const MAX_FOLDED_STEPS = 4096;

/** Read Git blob objects in one `git cat-file --batch` call, parsed by exact byte length from the output Buffer. */
function readGitBlobsBatch(repo, objects) {
  const unique = [...new Set(objects)];
  const blobs = new Map();
  if (unique.length === 0) return blobs;
  const output = git(['cat-file', '--batch'], repo, { input: Buffer.from(`${unique.join('\n')}\n`, 'utf8') });
  let offset = 0;
  for (const oid of unique) {
    const nl = output.indexOf(0x0a, offset);
    if (nl === -1) throw new Error(`unexpected end of git cat-file --batch output for ${oid}`);
    const header = output.subarray(offset, nl).toString('utf8');
    const parts = header.split(' ');
    if (parts[1] === 'missing' || parts.length < 3) {
      throw new Error(`unexpected git cat-file --batch header: ${header}`);
    }
    const size = Number(parts[2]);
    if (!Number.isInteger(size) || size < 0) {
      throw new Error(`invalid git cat-file --batch size: ${header}`);
    }
    const start = nl + 1;
    const end = start + size;
    if (end > output.length) throw new Error(`truncated git cat-file --batch payload for ${oid}`);
    blobs.set(oid, output.subarray(start, end).toString('utf8'));
    offset = end + 1;
  }
  return blobs;
}

/**
 * Whether `relative` exists in a source, matching every path component,
 * including the components of in-source link targets, ASCII
 * case-insensitively against the names actually present, and following every
 * matching name. `entryReader` reads the source: `matches(parts, folded)`
 * lists the sorted names in the directory at `parts` whose ASCII-lowered form
 * is `folded` (names the materialized copy leaves out are never listed),
 * `kind(parts)` is `'link'`, `'dir'`, `'file'` or null, and `readLink(parts)`
 * returns link text. An absolute link resolves on the host with the remaining
 * segments appended (see `hostPathThroughLink`). Each lookup remembers the
 * lowest hop count seen for each exact `(current, remaining)` state (when
 * `hops > 0`) to prune cycles while retaining the 40-hop per-path limit, and
 * caps total lookup steps (each component lookup and each examined matching
 * entry) at `MAX_FOLDED_STEPS`; if the cap stops the search with entries or
 * branches still unexplored, it returns `true` so grants narrow.
 */
function existsFolded(relative, entryReader) {
  const bestHops = new Map();
  let steps = 0;
  const walk = (current, queue, hops) => {
    while (queue.length > 0) {
      const segment = queue.shift();
      if (segment === '' || segment === '.') continue;
      if (segment === '..') {
        // A link whose relative target climbs above the source root counts as
        // present, whatever lies there, so previews and launch narrow alike.
        if (current.length === 0) return hops > 0;
        current.pop();
        continue;
      }
      if (hops > 0) {
        const state = `${current.join('/')}\0${segment}\0${queue.join('/')}`;
        const prior = bestHops.get(state);
        if (prior !== undefined && prior <= hops) return false;
        bestHops.set(state, hops);
      }
      if (steps >= MAX_FOLDED_STEPS) return true;
      steps += 1;
      const matches = entryReader.matches(current, asciiLower(segment));
      if (matches.length === 0) return false;
      for (const name of matches) {
        if (steps >= MAX_FOLDED_STEPS) return true;
        steps += 1;
        const parts = [...current, name];
        const kind = entryReader.kind(parts);
        if (kind === 'link') {
          if (hops >= 40) continue;
          const target = entryReader.readLink(parts);
          if (!target) continue;
          if (path.isAbsolute(target)) {
            if (fs.existsSync(hostPathThroughLink(target, queue))) return true;
            continue;
          }
          // Git stores slash-separated targets. Windows readlink can return backslashes.
          const segments = process.platform === 'win32' ? target.split(/[\\/]/) : target.split('/');
          if (walk([...current], [...segments, ...queue], hops + 1)) return true;
          continue;
        }
        if (queue.length > 0 && kind !== 'dir') continue;
        if (kind !== null && walk(parts, [...queue], hops)) return true;
      }
      return false;
    }
    return true;
  };
  return walk([], relative ? relative.split('/') : [], 0);
}

/**
 * A read-only lister over a source as it is or will be materialized, by the
 * same rules `materializeDirectory` and `materializeTree` apply:
 * `{ exists(relative), listDirs(relative) }` over POSIX `/`-separated paths
 * relative to the source root, with `''` naming the root. `source` is
 * `{ kind: 'directory', dir, preview }` (`preview: true` for an unmaterialized
 * `--source-dir` that `materializeDirectory` will copy, leaving out `.git` and
 * `node_modules` at any depth; `preview: false` or omitted for an already-
 * materialized `sourceRoot`, observing every directory present) or
 * `{ kind: 'tree', repo, tree }` (a Git tree, whose directories are only those
 * holding a file, so a submodule gitlink contributes none). In every mode
 * `exists` matches each path component, including those of in-source link
 * targets, ASCII case-insensitively (`A`–`Z` only, with no Unicode case
 * folding or normalization) against the names present, on every host, and
 * follows each matching name (see `existsFolded`), so a case variant such as
 * `.GitHub/Skills` counts wherever a case-insensitive host could load it.
 * Symbolic links are followed component by component with a 40-hop limit per
 * path, pruning revisited `(current, remaining)` states at equal or higher hop
 * counts and capping total lookup steps (each component lookup and each
 * examined matching entry) per `exists` call at `MAX_FOLDED_STEPS` (4,096): a
 * relative link continues the walk inside the
 * source; a relative link that climbs above the source root counts as present
 * (`exists` returns `true`) in both previews and at launch—even when the target
 * may be absent—so directory grants narrow consistently instead of depending on
 * what surrounds the copied source. If the overall lookup cap stops traversal
 * with entries or branches still unexplored, `exists` returns `true` so grants
 * narrow conservatively rather than failing open. A link into `.git` or `node_modules`
 * (directory preview) and a dangling or completed cyclic in-source link are not
 * followed and `exists` returns `false`. An absolute link is followed on the host filesystem with the
 * remaining segments appended unnormalized (see `hostPathThroughLink`),
 * because the materialized copy keeps absolute links verbatim and launch
 * resolves them there. A Git-tree preview therefore depends on the host for
 * absolute targets. `listDirs(relative)` lists sorted exact names of direct
 * real child directories under the exact actual (non-symlink) directory at
 * `relative`, returning `[]` whenever `relative` traverses a symbolic link, is
 * missing, is not a real directory, contains `.`, `..` or empty segments, or
 * crosses an excluded name in `preview: true`; symbolic links are never listed.
 *
 * `exists` reads each directory it visits once per lister and keeps its
 * names, indexed by ASCII-lowered name, for that lister's lifetime, and
 * `listDirs` caches each parent's exact entry names per lister for
 * exact-case path resolution, so a lister is a snapshot: create a fresh one
 * for each stage that must observe the source anew (the dry-run preview, the
 * launch grants and the post-run isolation observation each do). In Git-tree
 * mode, the first symlink lookup batches every symlink target of the tree in
 * one Git call within the Git wrapper's buffer limit, bounded like
 * `ls-tree -r` and materialization.
 */
export function createSourceLister(source) {
  if (source.kind === 'directory') {
    const exclude = source.preview === true;
    const parentNames = new Map();
    const readParentNames = (dir) => {
      if (!parentNames.has(dir)) {
        let names;
        try {
          names = new Set(fs.readdirSync(dir));
        } catch {
          names = null;
        }
        parentNames.set(dir, names);
      }
      return parentNames.get(dir);
    };
    const resolveRealDir = (relative) => {
      if (!relative) return source.dir;
      let current = source.dir;
      let parent = '';
      for (const segment of relative.split('/')) {
        if (segment === '' || segment === '.' || segment === '..') return null;
        if (exclude && excludedFromSource(segment, parent)) return null;
        parent = parent ? parent + '/' + segment : segment;
        // Only an exact entry of its parent counts, so a case-insensitive host
        // cannot admit a misspelled case that the Git-tree reader rejects.
        const siblings = readParentNames(current);
        if (siblings === null || !siblings.has(segment)) return null;
        current = path.join(current, segment);
        let stat;
        try {
          stat = fs.lstatSync(current);
        } catch {
          return null;
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
      }
      return current;
    };
    const at = (parts) => path.join(source.dir, ...parts);
    const indexes = new Map();
    const entryReader = {
      matches: (parts, folded) => {
        const key = parts.join('/');
        if (!indexes.has(key)) {
          let names;
          try {
            names = fs.readdirSync(at(parts));
          } catch {
            names = [];
          }
          indexes.set(
            key,
            foldedIndex(names, (name) => exclude && excludedFromSource(name, key)),
          );
        }
        return indexes.get(key).get(folded) ?? [];
      },
      kind: (parts) => {
        try {
          const stat = fs.lstatSync(at(parts));
          return stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'dir' : 'file';
        } catch {
          return null;
        }
      },
      readLink: (parts) => {
        try {
          return fs.readlinkSync(at(parts));
        } catch {
          return '';
        }
      },
    };
    return {
      exists(relative) {
        return existsFolded(relative, entryReader);
      },
      listDirs(relative) {
        const target = resolveRealDir(relative ?? '');
        if (target === null) return [];
        let entries;
        try {
          entries = fs.readdirSync(target, { withFileTypes: true });
        } catch {
          return [];
        }
        return entries
          .filter((entry) => entry.isDirectory() && (!exclude || !excludedFromSource(entry.name, relative)))
          .map((entry) => entry.name)
          .sort();
      },
    };
  }
  let cached = null;
  let symlinkBlobs = null;
  const load = () => {
    if (cached) return cached;
    const entries = new Set();
    const dirs = new Set(['']);
    const children = new Map();
    const names = new Map();
    const symlinks = new Map();
    const listing = git(['ls-tree', '-r', '-z', source.tree], source.repo).toString('utf8');
    for (const { mode, type, object, path: entryPath } of parseLsTree(listing)) {
      if (type !== 'blob') continue;
      const parts = entryPath.split('/');
      entries.add(entryPath);
      if (mode === '120000') symlinks.set(entryPath, object);
      for (let depth = 1; depth <= parts.length; depth += 1) {
        const parent = parts.slice(0, depth - 1).join('/');
        if (!names.has(parent)) names.set(parent, new Set());
        names.get(parent).add(parts[depth - 1]);
      }
      for (let depth = 1; depth < parts.length; depth += 1) {
        const dir = parts.slice(0, depth).join('/');
        const parent = parts.slice(0, depth - 1).join('/');
        entries.add(dir);
        dirs.add(dir);
        if (!children.has(parent)) children.set(parent, new Set());
        children.get(parent).add(parts[depth - 1]);
      }
    }
    cached = { entries, dirs, children, names, symlinks };
    return cached;
  };
  const readLink = (object) => {
    if (symlinkBlobs === null) symlinkBlobs = readGitBlobsBatch(source.repo, load().symlinks.values());
    return symlinkBlobs.get(object) ?? '';
  };
  const indexes = new Map();
  return {
    exists(relative) {
      const { entries, dirs, names, symlinks } = load();
      return existsFolded(relative, {
        matches: (parts, folded) => {
          const key = parts.join('/');
          if (!indexes.has(key))
            indexes.set(
              key,
              foldedIndex(names.get(key) ?? [], () => false),
            );
          return indexes.get(key).get(folded) ?? [];
        },
        kind: (parts) => {
          const entryPath = parts.join('/');
          if (symlinks.has(entryPath)) return 'link';
          if (dirs.has(entryPath)) return 'dir';
          return entries.has(entryPath) ? 'file' : null;
        },
        readLink: (parts) => readLink(symlinks.get(parts.join('/'))),
      });
    },
    listDirs(relative) {
      return [...(load().children.get(relative ?? '') ?? [])].sort();
    },
  };
}

/**
 * Why a `source-manifest.json` key departs from a POSIX relative path
 * `walkFiles` can produce (non-empty, well-formed Unicode, no NUL byte, not
 * absolute, no trailing or doubled `/`, and no `.` or `..` segments), or null
 * when valid.
 */
function manifestKeyProblem(relative) {
  if (relative === '') return 'is empty';
  if (!relative.isWellFormed()) return 'contains ill-formed Unicode';
  if (relative.includes('\0')) return 'contains a NUL byte';
  if (relative.startsWith('/')) return 'is an absolute path';
  if (relative.endsWith('/')) return 'ends with a separator';
  if (relative.includes('//')) return 'contains an empty path segment';
  if (relative.split('/').some((segment) => segment === '.' || segment === '..'))
    return 'contains a dot or parent segment';
  return null;
}

/**
 * Why a `source-manifest.json` files entry departs from the two shapes
 * `manifestOf` writes (`{ sha256, bytes }` with a 64-digit lowercase hex
 * SHA-256 and a non-negative safe-integer size, or `{ link }` with non-empty,
 * well-formed Unicode, NUL-free link text), or null when it matches one
 * exactly.
 */
function manifestEntryProblem(entry) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return 'is not an object';
  const keys = Object.keys(entry).sort().join(',');
  if (keys === 'bytes,sha256') {
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256))
      return 'has a sha256 that is not 64 lowercase hex digits';
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) return 'has bytes that is not a non-negative integer';
    return null;
  }
  if (keys === 'link') {
    if (typeof entry.link !== 'string' || entry.link === '') return 'has a link that is not a non-empty string';
    if (!entry.link.isWellFormed()) return 'has a link containing ill-formed Unicode';
    if (entry.link.includes('\0')) return 'has a link containing a NUL byte';
    return null;
  }
  return 'is neither { sha256, bytes } nor { link }';
}

/**
 * Load and validate `source-manifest.json` beside `sourceRoot`: parseable JSON
 * that repeats no member name in any object (decoded names compared, so
 * `"demo.txt"` and `"\u0064emo.txt"` are one member; checked before any
 * validation or hashing), an object with a plain-object `files` map (not an
 * array) whose every key is a valid POSIX relative path and every entry has
 * exactly one of the shapes
 * `manifestOf` writes (checked before hashing, with or without
 * `expectedDigest`) and whose in-memory `digestOfManifest(files)` equals
 * `expectedDigest` when given.
 * Returns `{ ok: true, files }` or `{ ok: false, reason }`.
 */
export function loadSourceManifest(sourceRoot, expectedDigest = null) {
  if (!sourceRoot) return { ok: false, reason: 'no sourceRoot was given to locate source-manifest.json' };
  const file = path.join(path.dirname(sourceRoot), 'source-manifest.json');
  if (!fs.existsSync(file)) return { ok: false, reason: `source-manifest.json is missing at ${file}` };
  let parsed;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      reason: `source-manifest.json cannot be read or parsed: ${error.code ?? error.message}`,
    };
  }
  // JSON.parse keeps only the last of repeated members, so an ambiguous
  // manifest is refused before any of its members is validated or hashed.
  const repeated = repeatedMember(text);
  if (repeated !== null) {
    return {
      ok: false,
      reason: `source-manifest.json repeats member ${JSON.stringify(repeated.name)} at ${JSON.stringify(repeated.path)}`,
    };
  }
  const files = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.files : null;
  if (files === null || typeof files !== 'object' || Array.isArray(files)) {
    return { ok: false, reason: 'source-manifest.json does not carry a plain-object files map' };
  }
  const normalized = Object.create(null);
  for (const [relative, entry] of Object.entries(files)) {
    const keyProblem = manifestKeyProblem(relative);
    if (keyProblem) return { ok: false, reason: `source-manifest.json key ${JSON.stringify(relative)} ${keyProblem}` };
    const problem = manifestEntryProblem(entry);
    if (problem) return { ok: false, reason: `source-manifest.json entry ${relative} ${problem}` };
    normalized[relative] = entry;
  }
  if (expectedDigest !== null && expectedDigest !== undefined) {
    let actualDigest;
    try {
      actualDigest = digestOfManifest(normalized);
    } catch (error) {
      return { ok: false, reason: `source-manifest.json entries are malformed: ${error.message}` };
    }
    if (actualDigest !== expectedDigest) {
      return {
        ok: false,
        reason: `source-manifest.json files digest ${actualDigest} does not match the run's recorded digest ${expectedDigest}`,
      };
    }
  }
  return { ok: true, files: normalized };
}

/** Identity of a materialized source: its tree id when it came from Git, and always a content digest. */
export function sourceIdentity(manifest, tree = null) {
  return { tree, digest: digestOfManifest(manifest), files: Object.keys(manifest).length };
}

/** Preserve-and-rerun recovery guidance for an altered or damaged run directory. */
export const PRESERVE_AND_RERUN = 'preserve the altered run directory as evidence and rerun in a new run directory';

/**
 * Verify a run directory's materialized `source/` and `source-manifest.json`
 * against the source identity recorded in run.json: readable `source/` directory, present and valid
 * manifest matching `source.digest`, and fresh `digestOfManifest(manifestOf(sourceDir))`
 * matching `source.digest`. When the run recorded `directoriesDigest` (its
 * `run.json` `source.directoriesDigest`), the real directories of `source/`
 * must also match it, checked after the files; an earlier run without one
 * (`undefined`) keeps the file checks alone.
 * Returns `{ sourceDir, manifest, digest }`.
 * Refusals use compare-or-preserve guidance by default; callers that must not
 * suggest restoring `source/` pass `allowCompare: false` and an optional
 * `context` naming the triggering attempt. A directory-layout refusal names
 * only `rerun`, because `source-manifest.json` lists no directories.
 */
export function verifySourceSnapshot(
  runDir,
  source,
  { context = '', allowCompare = true, rerun = PRESERVE_AND_RERUN } = {},
) {
  const expectedDigest = source?.digest;
  const directoriesDigest = source?.directoriesDigest;
  const prefix = context ? `${context}: ` : '';
  const sourceRecovery = allowCompare ? `compare source/ with source-manifest.json; ${rerun}` : rerun;
  const sourceDir = path.join(runDir, 'source');
  if (!fs.existsSync(sourceDir))
    throw new Error(`${prefix}the run's source/ directory is missing at ${sourceDir}; ${rerun}`);
  // source/ must be a readable directory; a file, or a directory that cannot
  // be listed, is an altered snapshot rather than a raw filesystem failure.
  try {
    fs.readdirSync(sourceDir);
  } catch (error) {
    throw new Error(
      `${prefix}the run's source snapshot at ${sourceDir} is not a readable directory (${error.code ?? error.message}); ${sourceRecovery}`,
      { cause: error },
    );
  }
  const manifestFile = path.join(runDir, 'source-manifest.json');
  if (!fs.existsSync(manifestFile))
    throw new Error(`${prefix}the run's source-manifest.json is missing at ${manifestFile}; ${rerun}`);
  const manifestResult = loadSourceManifest(sourceDir, expectedDigest);
  if (!manifestResult.ok)
    throw new Error(`${prefix}the run's source-manifest.json is invalid (${manifestResult.reason}); ${sourceRecovery}`);
  let scannedDigest;
  let directories;
  try {
    const snapshot = snapshotOf(sourceDir);
    scannedDigest = digestOfManifest(snapshot.manifest);
    directories = snapshot.directories;
  } catch (error) {
    throw new Error(`${prefix}the run's source snapshot could not be scanned (${error.message}); ${sourceRecovery}`, {
      cause: error,
    });
  }
  if (scannedDigest !== expectedDigest)
    throw new Error(
      `${prefix}the run's source snapshot no longer matches its recorded digest ${expectedDigest}; the run directory was altered (${sourceRecovery})`,
    );
  if (directoriesDigest !== undefined && digestOfDirectories(directories) !== directoriesDigest)
    throw new Error(
      `${prefix}the run's source directory layout no longer matches its recorded directories digest in run.json. The run directory was altered (${rerun})`,
    );
  return { sourceDir, manifest: manifestResult.files, digest: scannedDigest };
}

/**
 * Copy a case's fixture workspace into `dest`, byte for byte, and return the
 * manifest of the copy, checked against the suite's recorded manifest so a
 * fixture changed since the suite was loaded is caught before launch.
 */
export function copyWorkspace(fixtureDir, dest, expectedManifest) {
  if (fs.existsSync(dest)) throw new Error(`workspace ${dest} already exists`);
  fs.cpSync(fixtureDir, dest, { recursive: true, errorOnExist: true, force: false });
  const manifest = manifestOf(dest);
  if (digestOfManifest(manifest) !== digestOfManifest(expectedManifest)) {
    throw new Error(`workspace copy at ${dest} does not match the suite's fixture manifest`);
  }
  return manifest;
}

/**
 * Make `skills` discoverable to both engines from the workspace: project-level
 * `.claude/skills/<name>` and `.agents/skills/<name>` links to the materialized
 * source's `skills/<name>`. Junctions on Windows, as the installer uses.
 */
export function installSkillLinks(workspace, sourceRoot, skills, platform = process.platform) {
  const type = platform === 'win32' ? 'junction' : 'dir';
  const links = [];
  for (const scope of ['.claude', '.agents']) {
    const dir = path.join(workspace, scope, 'skills');
    fs.mkdirSync(dir, { recursive: true });
    for (const skill of skills) {
      const target = path.join(sourceRoot, 'skills', skill);
      if (!fs.existsSync(path.join(target, 'SKILL.md')))
        throw new Error(`skill '${skill}' has no SKILL.md in the source tree at ${target}`);
      const dest = path.join(dir, skill);
      fs.symlinkSync(target, dest, type);
      links.push({ link: path.relative(workspace, dest).split(path.sep).join('/'), target });
    }
  }
  return links;
}

/**
 * Turn the workspace into a Git repository with one commit of the fixture,
 * the skill link directories excluded locally, and return the commit and
 * tree ids so a trace's Git activity can be read against them.
 */
export function initWorkspaceGit(workspace) {
  git(['init', '-q', '-b', 'main'], workspace);
  fs.writeFileSync(path.join(workspace, '.git', 'info', 'exclude'), '.agents/\n.claude/\n');
  git([...GIT_IDENTITY, 'add', '-A'], workspace);
  git([...GIT_IDENTITY, 'commit', '-q', '--allow-empty', '-m', 'fixture'], workspace);
  const head = git(['rev-parse', 'HEAD'], workspace).toString('utf8').trim();
  const tree = git(['rev-parse', 'HEAD^{tree}'], workspace).toString('utf8').trim();
  return { head, tree };
}

/** Write `manifest.json`-style records for a fixture copy, with a digest, beside it. */
export function recordManifest(file, manifest) {
  writeJson(file, { digest: digestOfManifest(manifest), files: manifest });
}

export { sha256 };
