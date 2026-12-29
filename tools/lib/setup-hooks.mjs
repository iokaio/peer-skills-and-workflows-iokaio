import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { currentSession, initialize } from './successor.mjs';

// Run only trusted commands supplied by the installer or the package tests.
// This checks the shell and helper, independently of host discovery and trust.
export function probeCodexHooks(hooks) {
  const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'peer hook '));
  try {
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: home,
      XDG_STATE_HOME: home,
      CODEX_HOME: path.join(home, '.codex'),
    };
    const host = { platform: process.platform, home, env };
    const session = randomUUID();
    const log = path.join(home, 'rollout-probe-' + session + '.jsonl');
    const records = [
      { type: 'session_meta', payload: { id: session, source: 'cli' } },
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'probe' } },
    ];
    fs.writeFileSync(log, records.map(JSON.stringify).join('\n') + '\n');
    const caller = currentSession({ engine: 'codex', session, log, host });
    const chain = initialize({
      caller,
      workspace: home,
      storage: 'external',
      task: 'Test hook delivery',
      turns: 1,
      host,
    });
    const run = (name, transcript, active = false) => {
      const command = hooks[name][0].hooks[0].command;
      const input = { hook_event_name: name, session_id: session, transcript_path: transcript, cwd: home };
      if (name === 'Stop') input.stop_hook_active = active;
      const options = {
        cwd: home,
        env,
        input: JSON.stringify(input),
        encoding: 'utf8',
        timeout: 10000,
        windowsHide: true,
      };
      const result =
        process.platform === 'win32'
          ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], options)
          : spawnSync('/bin/sh', ['-c', command], options);
      if (result.error || result.status !== 0)
        throw new Error(name + ' command failed: ' + (result.error?.message || result.stderr || result.status));
      try {
        return JSON.parse(result.stdout);
      } catch {
        throw new Error(name + ' returned invalid hook JSON');
      }
    };
    for (const transcript of new Set([log, path.toNamespacedPath(log)])) {
      for (const name of ['SessionStart', 'UserPromptSubmit']) {
        const output = run(name, transcript)?.hookSpecificOutput;
        const text = output?.additionalContext;
        if (output?.hookEventName !== name || !text?.includes(chain.id) || !text.includes('1/1 turns'))
          throw new Error(name + ' did not restore the registered session: ' + (text || 'missing reminder'));
      }
      const stop = run('Stop', transcript);
      if (stop?.decision !== 'block' || !stop.reason?.includes(chain.id) || !stop.reason.includes('Succession is due'))
        throw new Error('Stop did not report the threshold: ' + (stop?.reason || 'missing reason'));
      if (JSON.stringify(run('Stop', transcript, true)) !== '{}')
        throw new Error('Stop requested another continuation');
    }
    const copy = path.join(home, 'other.jsonl');
    fs.copyFileSync(log, copy);
    const before = fs.readFileSync(chain.counts, 'utf8');
    const other = run('Stop', path.toNamespacedPath(copy));
    if (
      other?.decision !== 'block' ||
      !other.reason?.includes('hook transcript differs') ||
      fs.readFileSync(chain.counts, 'utf8') !== before
    )
      throw new Error('Stop did not safely reject a different transcript');
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
