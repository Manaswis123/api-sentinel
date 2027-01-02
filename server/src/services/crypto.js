const crypto = require("node:crypto");

const ALGORITHM = "aes-256-gcm";
const ENVELOPE_PREFIX = "enc:v1:";
const IV_LENGTH = 12;
const KEY_LENGTH = 32;
const MASKED_VALUE = "••••••••";

function parseEncryptionKey(rawKey) {
    const source = rawKey === undefined ? process.env.HEADER_ENCRYPTION_KEY : rawKey;
    if (!source || typeof source !== "string") {
        const error = new Error("Header encryption key is not configured");
        error.status = 503;
        error.code = "ENCRYPTION_KEY_MISSING";
        throw error;
    }

    const trimmed = source.trim();
    let keyBuffer = null;

    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
        keyBuffer = Buffer.from(trimmed, "hex");
    } else {
        try {
            const decoded = Buffer.from(trimmed, "base64");
            if (decoded.length === KEY_LENGTH) {
                keyBuffer = decoded;
            }
        } catch {
            keyBuffer = null;
        }
    }

    if (!keyBuffer || keyBuffer.length !== KEY_LENGTH) {
        const error = new Error("HEADER_ENCRYPTION_KEY must be a 32-byte key (64 hex chars or base64)");
        error.status = 503;
        error.code = "ENCRYPTION_KEY_INVALID";
        throw error;
    }

    return keyBuffer;
}

function isEncryptedValue(value) {
    return typeof value === "string" && value.startsWith(ENVELOPE_PREFIX);
}

function encryptSecret(plaintext, rawKey) {
    if (typeof plaintext !== "string") {
        throw new Error("Secret value must be a string");
    }
    const key = parseEncryptionKey(rawKey);
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return `${ENVELOPE_PREFIX}${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
}

function decryptSecret(storedValue, rawKey) {
    if (typeof storedValue !== "string") {
        throw new Error("Stored secret value must be a string");
    }
    if (!isEncryptedValue(storedValue)) {
        return storedValue;
    }

    const key = parseEncryptionKey(rawKey);
    const payload = storedValue.slice(ENVELOPE_PREFIX.length);
    const parts = payload.split(":");
    if (parts.length !== 3) {
        throw new Error("Malformed encrypted header payload");
    }

    try {
        const iv = Buffer.from(parts[0], "base64");
        const authTag = Buffer.from(parts[1], "base64");
        const ciphertext = Buffer.from(parts[2], "base64");
        const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
        decipher.setAuthTag(authTag);
        const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return decrypted.toString("utf8");
    } catch {
        throw new Error("Failed to decrypt endpoint header");
    }
}

function toPlainHeadersObject(rawHeaders) {
    if (!rawHeaders) return {};
    if (rawHeaders instanceof Map) return Object.fromEntries(rawHeaders);
    if (typeof rawHeaders === "object" && !Array.isArray(rawHeaders)) return { ...rawHeaders };
    return {};
}

function encryptHeadersMap(headers, rawKey) {
    const plain = toPlainHeadersObject(headers);
    const entries = Object.entries(plain);
    if (!entries.length) return {};

    const key = parseEncryptionKey(rawKey);
    const encrypted = {};
    for (const [name, value] of entries) {
        encrypted[name] = isEncryptedValue(value)
            ? value
            : encryptSecret(String(value), key.toString("base64"));
    }
    return encrypted;
}

function decryptHeadersMap(storedHeaders, rawKey) {
    const plain = toPlainHeadersObject(storedHeaders);
    const entries = Object.entries(plain);
    if (!entries.length) return {};

    const needsKey = entries.some(([, value]) => isEncryptedValue(value));
    const keyString = needsKey ? parseEncryptionKey(rawKey).toString("base64") : undefined;

    const decrypted = {};
    for (const [name, value] of entries) {
        if (typeof value !== "string") continue;
        decrypted[name] = isEncryptedValue(value) ? decryptSecret(value, keyString) : value;
    }
    return decrypted;
}

/**
 * Merges incoming PATCH headers with existing stored headers.
 * - Values equal to MASKED_VALUE preserve the existing stored header.
 * - Omitted keys are deleted.
 * - New or changed values are encrypted with AES-256-GCM.
 */
function mergeAndEncryptHeaders(incomingHeaders, existingStoredHeaders, rawKey) {
    const existing = toPlainHeadersObject(existingStoredHeaders);
    const incoming = toPlainHeadersObject(incomingHeaders);
    const entries = Object.entries(incoming);
    if (!entries.length) return { ok: true, headers: {} };

    const result = {};
    let keyString;

    for (const [name, value] of entries) {
        if (value === MASKED_VALUE) {
            if (!Object.prototype.hasOwnProperty.call(existing, name)) {
                return {
                    ok: false,
                    status: 400,
                    message: `Cannot preserve header "${name}" because it does not exist`,
                };
            }
            const existingValue = existing[name];
            if (isEncryptedValue(existingValue)) {
                result[name] = existingValue;
            } else {
                keyString = keyString ?? parseEncryptionKey(rawKey).toString("base64");
                result[name] = encryptSecret(String(existingValue), keyString);
            }
            continue;
        }

        keyString = keyString ?? parseEncryptionKey(rawKey).toString("base64");
        result[name] = isEncryptedValue(value) ? value : encryptSecret(String(value), keyString);
    }

    return { ok: true, headers: result };
}

function maskHeaders(storedHeaders) {
    const plain = toPlainHeadersObject(storedHeaders);
    const masked = {};
    const names = Object.keys(plain).sort((a, b) => a.localeCompare(b));
    for (const name of names) {
        masked[name] = MASKED_VALUE;
    }
    return { headers: masked, headerNames: names, headerCount: names.length };
}

function serializeEndpoint(endpoint) {
    if (!endpoint) return endpoint;
    const raw = typeof endpoint.toObject === "function" ? endpoint.toObject() : { ...endpoint };
    const { headers, headerNames, headerCount } = maskHeaders(raw.headers);
    return {
        ...raw,
        headers,
        headerNames,
        headerCount,
    };
}

module.exports = {
    ALGORITHM,
    ENVELOPE_PREFIX,
    MASKED_VALUE,
    parseEncryptionKey,
    isEncryptedValue,
    encryptSecret,
    decryptSecret,
    toPlainHeadersObject,
    encryptHeadersMap,
    decryptHeadersMap,
    mergeAndEncryptHeaders,
    maskHeaders,
    serializeEndpoint,
};
