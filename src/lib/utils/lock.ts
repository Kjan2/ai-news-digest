import { readFile, unlink } from "node:fs/promises";
import { open } from "node:fs/promises";

export class LockBusyError extends Error {
  constructor(message = "Digest pipeline is already running.") {
    super(message);
    this.name = "LockBusyError";
  }
}

async function processExists(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function acquireLock(lockPath: string, allowStaleRecovery: boolean) {
  try {
    const handle = await open(lockPath, "wx");
    await handle.writeFile(
      JSON.stringify({
        pid: process.pid,
        createdAt: new Date().toISOString()
      })
    );
    return handle;
  } catch {
    if (allowStaleRecovery) {
      const raw = await readFile(lockPath, "utf8").catch(() => "");
      let pid = Number.NaN;
      try {
        pid = Number.parseInt(JSON.parse(raw || "{}").pid ?? "", 10);
      } catch {
        pid = Number.NaN;
      }
      const isStale = !Number.isFinite(pid) || !(await processExists(pid));
      if (isStale) {
        await unlink(lockPath).catch(() => undefined);
        return acquireLock(lockPath, false);
      }
    }
    throw new LockBusyError();
  }
}

export async function withJobLock<T>(lockPath: string, run: () => Promise<T>): Promise<T> {
  const handle = await acquireLock(lockPath, true);

  try {
    return await run();
  } finally {
    await handle.close();
    await unlink(lockPath).catch(() => undefined);
  }
}
