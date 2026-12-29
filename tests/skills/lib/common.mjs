// Small helpers shared by the skill-suite runner: hashing, JSON files and
// directory walks.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonical } from '../../../tools/lib/paths.mjs';

/** Canonical root of this checkout, found from tests/skills/lib. */
export const packageRoot = canonical(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..'));
/** The tests/skills directory itself. */
export const skillsTestRoot = path.join(packageRoot, 'tests', 'skills');

export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Relative POSIX paths below `root`, each list sorted, skipping `skip`
 * top-level names: `files` holds every non-directory entry (symbolic links
 * included) and `directories` every real directory the walk entered.
 */
function walkTree(root, { skip = [], include } = {}) {
  const files = [];
  const directories = [];
  const visit = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relative = rel ? `${rel}/${entry.name}` : entry.name;
      if (!rel && skip.includes(entry.name)) continue;
      if (include && !include(relative)) continue;
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        directories.push(relative);
        visit(path.join(dir, entry.name), relative);
      } else files.push(relative);
    }
  };
  visit(root, '');
  return { files: files.sort(), directories: directories.sort() };
}

/** Relative POSIX paths of every file below `root`, sorted, skipping `skip` top-level names. */
export function walkFiles(root, options) {
  return walkTree(root, options).files;
}

/** One digest over sorted relative directory paths, as `walkTree` lists them. */
export function digestOfDirectories(directories) {
  const hash = crypto.createHash('sha256');
  for (const relative of directories) hash.update(`${relative}\0\n`);
  return hash.digest('hex');
}

/** `{ relativePath: { sha256, bytes } }` for every file below `root`, as a null-prototype map. */
export function manifestOf(root, options) {
  return snapshotOf(root, options).manifest;
}

/**
 * The file manifest of `root` (as `manifestOf` returns it) and the real
 * directories below it, from one walk.
 */
export function snapshotOf(root, options) {
  const { files, directories } = walkTree(root, options);
  const manifest = Object.create(null);
  for (const relative of files) {
    const target = path.join(root, ...relative.split('/'));
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) {
      manifest[relative] = { link: fs.readlinkSync(target) };
      continue;
    }
    const content = fs.readFileSync(target);
    manifest[relative] = { sha256: sha256(content), bytes: content.length };
  }
  return { manifest, directories };
}

/** One digest over a manifest: path, hash and size of every entry in order. */
export function digestOfManifest(manifest) {
  const hash = crypto.createHash('sha256');
  for (const relative of Object.keys(manifest).sort()) {
    const entry = manifest[relative];
    hash.update(`${relative}\0${entry.sha256 ?? `link:${entry.link}`}\0${entry.bytes ?? ''}\n`);
  }
  return hash.digest('hex');
}

/** Three-digit zero-padded ordinal, as the run records use. */
export function ordinal(n) {
  return String(n).padStart(3, '0');
}

export function isoNow(now = Date.now) {
  return new Date(now()).toISOString();
}
