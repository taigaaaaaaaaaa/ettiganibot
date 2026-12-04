import fs from "node:fs";
import lockfile from "proper-lockfile";
import { dataPath } from "./dataPaths.js";

export async function withDataFileLock(name, action) {
    const lockTarget = dataPath(`${name}.lock-target`);
    const descriptor = fs.openSync(lockTarget, "a");
    fs.closeSync(descriptor);

    const release = await lockfile.lock(lockTarget, {
        realpath: false,
        stale: 30_000,
        update: 10_000,
        retries: { retries: 60, minTimeout: 50, maxTimeout: 100 }
    });
    try {
        return await action();
    } finally {
        await release();
    }
}
