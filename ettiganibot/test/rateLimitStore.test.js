import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, test } from "node:test";

const temporaryDirectories = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test("Terminal rate limits are shared across processes and expire", async () => {
    const directory = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".rate-limit-test-"));
    temporaryDirectories.push(directory);
    const sourceDirectory = path.join(directory, "src");
    fs.mkdirSync(sourceDirectory);
    for (const fileName of ["dataPaths.js", "fileLock.js", "rateLimitStore.js"]) {
        fs.copyFileSync(
            fileURLToPath(new URL(`../src/${fileName}`, import.meta.url)),
            path.join(sourceDirectory, fileName)
        );
    }
    fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({ type: "module" }));
    const storeUrl = pathToFileURL(path.join(sourceDirectory, "rateLimitStore.js")).toString();
    const key = "test:shared-user";

    const runWorker = () => new Promise((resolve, reject) => {
        const code = `import { consumePersistentRateLimit } from ${JSON.stringify(storeUrl)}; ` +
            `console.log(await consumePersistentRateLimit(${JSON.stringify(key)}, { limit: 2, windowMs: 60000, now: 100000 }));`;
        const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
        let output = "";
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", chunk => output += chunk);
        child.once("error", reject);
        child.once("exit", code => code === 0 ? resolve(Number(output.trim())) : reject(new Error(`Worker exited ${code}`)));
    });

    assert.deepEqual(await Promise.all([runWorker(), runWorker()]), [0, 0]);
    const { consumePersistentRateLimit } = await import(storeUrl);
    assert.ok(await consumePersistentRateLimit(key, { limit: 2, windowMs: 60_000, now: 100_000 }) > 0);
    assert.equal(await consumePersistentRateLimit(key, { limit: 2, windowMs: 60_000, now: 161_000 }), 0);
});
