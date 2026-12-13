// Keep running ordinary assertions even without Windows symlink privilege.
// A junction cannot stand in for a relative, broken, or file symlink.
import { test as nodeTest } from 'node:test';

export function test(name, ...options) {
  const body = options.pop();
  return nodeTest(name, ...options, async (t) => {
    try {
      return await body(t);
    } catch (error) {
      if (process.platform !== 'win32' || error.code !== 'EPERM' || error.syscall !== 'symlink') throw error;
      t.skip('Windows refused creation of a test symlink: ' + error.message);
    }
  });
}
