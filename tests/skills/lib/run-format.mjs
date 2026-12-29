// The run record format this harness reads and writes: its name, its only
// supported version, the validation every reader applies to run.json at the
// shared read boundary, and the recovery every refusal of an unreadable run
// or attempt record names. Attempt statuses stay with the attempt records
// (attempt.mjs).

/** The recovery named by every refusal of a run or attempt record this harness cannot read. */
export const RUN_RECOVERY =
  'read the run with the harness version that wrote it, or preserve the run directory as evidence and rerun in a new run directory';

export const RUN_FORMAT = 'agent-workflow/skill-suite-run';
export const RUN_FORMAT_VERSION = 1;

/**
 * Validate an existing `run.json` record at the shared read boundary: only
 * `RUN_FORMAT` at version `RUN_FORMAT_VERSION` (1) is supported.
 */
export function validateRunRecord(record, location) {
  if (record === null || typeof record !== 'object' || Array.isArray(record) || record.format !== RUN_FORMAT) {
    throw new Error(
      `${location} holds a run of unsupported run format '${record?.format ?? 'missing'}'; expected '${RUN_FORMAT}'; ${RUN_RECOVERY}`,
    );
  }
  if (record.version !== RUN_FORMAT_VERSION) {
    throw new Error(
      `${location} holds a run of unsupported run format version ${record.version}; expected version ${RUN_FORMAT_VERSION}; ${RUN_RECOVERY}`,
    );
  }
  return record;
}

/** The recovery for a run or attempt record that is not valid JSON: another harness version cannot repair it. */
export const MALFORMED_RECORD_RECOVERY = 'preserve the run directory as evidence and rerun in a new run directory';

/** Parse a run or attempt record's text, naming `file` and keeping the parser error as the cause when it is not JSON. */
export function parseRecord(text, file) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON (${error.message}); ${MALFORMED_RECORD_RECOVERY}`, { cause: error });
  }
}
