import { closeSync, openSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'

// A small file several chats and the desktop app write: whole or not at all, and one writer at a time where a
// write starts from what is there.

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
/** Windows answers one of these for the instant another process has the file open or is deleting it. */
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])
const isBusy = (error: unknown) => BUSY.has((error as NodeJS.ErrnoException)?.code ?? '')

export const tempBeside = (path: string) => `${path}.${process.pid}.tmp`

/** Put a finished file beside `path` in its place. A reader meets the old one or the new one, never half of one. */
export function moveOver(temp: string, path: string): void {
  for (let tries = 0; ; tries++) {
    try {
      renameSync(temp, path)
      return
    } catch (error) {
      if (!isBusy(error) || tries === 40) {
        rmSync(temp, { force: true })
        throw error
      }
      pause(10)
    }
  }
}

export function writeWhole(path: string, text: string): void {
  const temp = tempBeside(path)
  writeFileSync(temp, text)
  moveOver(temp, path)
}

/** A lock older than this was left by a process that ended inside it: the work it guards takes well under a second. */
const LEFT_BEHIND_MS = 10_000

/** Run `work` while no other process is inside the same `lock`. */
export function oneAtATime<T>(lock: string, work: () => T): T {
  const until = Date.now() + LEFT_BEHIND_MS * 2
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx'))
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' && !isBusy(error)) throw error
      if (Date.now() > until) throw new Error('Another chat is still writing here. Try again in a moment.')
      try {
        if (Date.now() - statSync(lock).mtimeMs > LEFT_BEHIND_MS) rmSync(lock, { force: true })
      } catch {
        // It went while this looked.
      }
      pause(15)
    }
  }
  try {
    return work()
  } finally {
    rmSync(lock, { force: true, maxRetries: 5, retryDelay: 20 })
  }
}
