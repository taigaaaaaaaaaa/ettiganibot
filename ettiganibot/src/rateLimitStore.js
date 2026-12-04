import fs from "node:fs";
import { randomInt } from "node:crypto";
import { dataPath } from "./dataPaths.js";
import { withDataFileLock } from "./fileLock.js";

const RATE_LIMIT_FILE = "terminal-rate-limits.json";
const MAX_RATE_LIMIT_KEYS = 20_000;
const MAX_RECORDED_REQUESTS = 30;
const MAX_WINDOW_MS = 10 * 60 * 1000;

function readStore() {
    const file = dataPath(RATE_LIMIT_FILE);
    if (!fs.existsSync(file)) return { entries: {} };
    let store;
    try {
        store = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
        throw new Error(`Terminal rate-limit data cannot be read: ${error.message}`);
    }
    if (!store || typeof store !== "object" || !store.entries ||
        typeof store.entries !== "object" || Array.isArray(store.entries)) {
        throw new Error("Terminal rate-limit data has an invalid format.");
    }
    return store;
}

function writeStore(store) {
    const file = dataPath(RATE_LIMIT_FILE);
    const temporaryFile = `${file}.${process.pid}.${randomInt(0x100000000).toString(16)}.tmp`;
    try {
        fs.writeFileSync(temporaryFile, JSON.stringify(store), "utf8");
        fs.renameSync(temporaryFile, file);
    } catch (error) {
        if (fs.existsSync(temporaryFile)) {
            try {
                fs.unlinkSync(temporaryFile);
            } catch (cleanupError) {
                console.error(`Terminal rate-limit temp file cleanup failed: ${cleanupError.message}`);
            }
        }
        throw error;
    }
}

export async function consumePersistentRateLimit(key, { limit, windowMs, cooldownMs = 0, now = Date.now() }) {
    if (typeof key !== "string" || !Number.isSafeInteger(limit) || limit < 1 ||
        !Number.isSafeInteger(windowMs) || windowMs < 1 || windowMs > MAX_WINDOW_MS ||
        !Number.isSafeInteger(cooldownMs) || cooldownMs < 0) {
        throw new Error("Invalid rate-limit configuration.");
    }
    return withDataFileLock("terminal-rate-limits", () => {
        const store = readStore();
        for (const [storedKey, timestamps] of Object.entries(store.entries)) {
            if (!Array.isArray(timestamps)) {
                delete store.entries[storedKey];
                continue;
            }
            const recent = timestamps.filter(timestamp =>
                Number.isSafeInteger(timestamp) && timestamp > now - MAX_WINDOW_MS
            ).slice(-MAX_RECORDED_REQUESTS);
            if (recent.length) store.entries[storedKey] = recent;
            else delete store.entries[storedKey];
        }

        const current = store.entries[key] || [];
        const recent = current.filter(timestamp => now - timestamp < windowMs);
        const lastRequest = recent[recent.length - 1];
        const waitMs = recent.length >= limit
            ? recent[0] + windowMs - now
            : lastRequest && cooldownMs > 0
                ? lastRequest + cooldownMs - now
                : 0;
        if (waitMs > 0) {
            store.entries[key] = recent;
            writeStore(store);
            return Math.max(1, Math.ceil(waitMs / 1000));
        }
        if (!Object.prototype.hasOwnProperty.call(store.entries, key) &&
            Object.keys(store.entries).length >= MAX_RATE_LIMIT_KEYS) {
            writeStore(store);
            return Math.max(1, Math.ceil(windowMs / 1000));
        }

        recent.push(now);
        store.entries[key] = recent.slice(-MAX_RECORDED_REQUESTS);
        writeStore(store);
        return 0;
    });
}
