import { randomUUID } from "node:crypto";

const MAX_SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_EXACT_INTEGER_DIGITS = 10_000;
const numberToken = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

function integerFromNumberToken(token) {
    const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
    if (!match) return null;

    const sign = match[1];
    const digits = `${match[2]}${match[3] ?? ""}`;
    const exponent = Number(match[4] ?? 0);
    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_EXACT_INTEGER_DIGITS) return null;
    const scale = exponent - (match[3]?.length ?? 0);
    let integerDigits;

    if (scale >= 0) {
        if (digits.length + scale > MAX_EXACT_INTEGER_DIGITS) return null;
        integerDigits = `${digits}${"0".repeat(scale)}`;
    } else {
        const splitAt = digits.length + scale;
        if (splitAt < 0 && !/^0*$/.test(digits)) return null;
        if (!/^0*$/.test(digits.slice(Math.max(splitAt, 0)))) return null;
        integerDigits = digits.slice(0, Math.max(splitAt, 0)) || "0";
    }

    return BigInt(`${sign}${integerDigits}`);
}

function reviveBigIntegers(value, marker) {
    if (typeof value === "string" && value.startsWith(marker)) {
        return BigInt(value.slice(marker.length));
    }
    if (Array.isArray(value)) return value.map(item => reviveBigIntegers(item, marker));
    if (value && typeof value === "object") {
        for (const [key, child] of Object.entries(value)) {
            value[key] = reviveBigIntegers(child, marker);
        }
    }
    return value;
}

export function parseLosslessJson(source) {
    const marker = `__LOSSLESS_INTEGER_${randomUUID()}__:`;
    let transformed = "";
    let inString = false;
    let escaped = false;

    for (let index = 0; index < source.length;) {
        const character = source[index];
        if (inString) {
            transformed += character;
            if (escaped) escaped = false;
            else if (character === "\\") escaped = true;
            else if (character === "\"") inString = false;
            index += 1;
            continue;
        }
        if (character === "\"") {
            inString = true;
            transformed += character;
            index += 1;
            continue;
        }
        if (character === "-" || (character >= "0" && character <= "9")) {
            numberToken.lastIndex = index;
            const match = numberToken.exec(source);
            if (match) {
                const exactInteger = integerFromNumberToken(match[0]);
                if (exactInteger !== null &&
                    (exactInteger > MAX_SAFE_INTEGER || exactInteger < -MAX_SAFE_INTEGER)) {
                    transformed += JSON.stringify(`${marker}${exactInteger}`);
                } else {
                    transformed += match[0];
                }
                index = numberToken.lastIndex;
                continue;
            }
        }
        transformed += character;
        index += 1;
    }

    return reviveBigIntegers(JSON.parse(transformed), marker);
}

export function stringifyLosslessJson(value, space) {
    const marker = `__LOSSLESS_INTEGER_${randomUUID()}__:`;
    const serialized = JSON.stringify(value, (_key, item) =>
        typeof item === "bigint" ? `${marker}${item}` : item, space);
    if (serialized === undefined) return serialized;

    const rawInteger = new RegExp(`"${marker}(-?\\d+)"`, "g");
    return serialized.replace(rawInteger, (_match, digits) => digits);
}

export function jsonSafeValue(value) {
    if (typeof value === "bigint") return value.toString();
    if (Array.isArray(value)) return value.map(jsonSafeValue);
    if (value && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value).map(([key, child]) => [key, jsonSafeValue(child)])
        );
    }
    return value;
}
