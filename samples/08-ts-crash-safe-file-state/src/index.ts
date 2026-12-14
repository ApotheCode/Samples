// @provenance new

/** Public surface: atomic file publish, the cross-process file mutex and the race-free dead-lock breaker. */
export {
  createAtomicFile,
  nodeAtomicFsOps,
  InvalidJsonFileError,
  PUBLISH_RETRY_BUDGET_MS,
  atomicWriteJson,
  atomicWriteText,
  atomicWriteBytes,
  durableWriteText,
  writeSynced,
  readJsonFile,
  readJsonFileIfExists,
  type AtomicFile,
  type AtomicFsOps,
} from './atomic-file.ts';
export { withFileMutex, HOLDER_WRITE_GRACE_MS, type FileMutexOptions, type SyncResult } from './file-mutex.ts';
export {
  removeDeadLock,
  inspectLockFile,
  reclaimGuardPath,
  hostOwnerGone,
  currentOwner,
  fsErrorCode,
  isTransientFsError,
  MAX_GUARDS,
  GUARD_WRITE_GRACE_MS,
  type HostOwner,
  type LockSnapshot,
  type LockInspection,
  type RemoveDeadLockResult,
} from './stale-lock.ts';
export { nodeLockEnv, nodeFs, resolveLockEnv, sleepSync, isValidPid, type LockEnv, type LockFs, type LockFileStat, type PidState } from './lock-env.ts';
