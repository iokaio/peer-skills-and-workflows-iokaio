#!/usr/bin/env node
// Complete local gate; the registry owns every check and its invocation.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registry, runCheckSuite } from '../devops/scripts/lint.mjs';
import { usage } from './lib/cli.mjs';

if (process.argv.length !== 2) usage('node tools/verify.mjs');

// Preserve the exact spelling used by native realpath. Evidence fixtures
// need a temporary directory outside every checkout, including a Git home.
if (process.platform === 'win32') {
  let temp = fs.realpathSync.native(os.tmpdir());
  const insideRepo = (dir) => {
    for (;;) {
      if (fs.existsSync(path.join(dir, '.git'))) return true;
      const parent = path.dirname(dir);
      if (parent === dir) return false;
      dir = parent;
    }
  };
  if (insideRepo(temp)) {
    const alternative = path.join(path.parse(temp).root, 'temp');
    if (fs.existsSync(alternative)) {
      const real = fs.realpathSync.native(alternative);
      if (!insideRepo(real)) temp = real;
    }
  }
  process.env.TEMP = temp;
  process.env.TMP = temp;
}
process.exitCode = runCheckSuite(registry);
