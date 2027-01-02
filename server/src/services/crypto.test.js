const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const Endpoint = require("../models/endpointModel");
const { checkEndpoint } = require("./monitor");
const {
    MASKED_VALUE,
    isEncryptedValue,
    encryptSecret,
    decryptSecret,
    encryptHeadersMap,
    decryptHeadersMap,
    mergeAndEncryptHeaders,
    maskHeaders,
    serializeEndpoint,
} = require("./crypto");
const { migrateEndpointHeaders } = require("../scripts/migrateEncryptHeaders");

const BASE64_KEY = crypto.randomBytes(32).toString("base64");
const HEX_KEY = crypto.randomBytes(32).toString("hex");
const OTHER_KEY = crypto.randomBytes(32).toString("base64");

test("encryptSecret and decryptSecret roundtrip with base64 and hex keys using unique IVs", () => {
    const a = encryptSecret("Bearer super-secret-123", BASE64_KEY);
    const b = encryptSecret("Bearer super-secret-123", BASE64_KEY);
    assert.equal(isEncryptedValue(a), true);
    assert.notEqual(a, b);
    assert.equal(decryptSecret(a, BASE64_KEY), "Bearer super-secret-123");
    assert.equal(decryptSecret(b, BASE64_KEY), "Bearer super-secret-123");

    const hexEnc = encryptSecret("api-key-value", HEX_KEY);
    assert.equal(decryptSecret(hexEnc, HEX_KEY), "api-key-value");
});

test("decryptSecret detects tampered ciphertext and wrong keys without leaking secrets", () => {
    const encrypted = encryptSecret("top-secret-token", BASE64_KEY);
    const parts = encrypted.split(":");
    const tampered = `${parts.slice(0, 4).join(":")}:${Buffer.from("tampered!").toString("base64")}`;

    assert.throws(() => decryptSecret(tampered, BASE64_KEY), (err) => {
        assert.match(err.message, /Failed to decrypt/);
        assert.doesNotMatch(err.message, /top-secret-token/);
        return true;
    });

    assert.throws(() => decryptSecret(encrypted, OTHER_KEY), (err) => {
        assert.match(err.message, /Failed to decrypt/);
        assert.doesNotMatch(err.message, /top-secret-token/);
        return true;
    });
});

test("missing or invalid HEADER_ENCRYPTION_KEY fails closed with status 503", () => {
    const prior = process.env.HEADER_ENCRYPTION_KEY;
    delete process.env.HEADER_ENCRYPTION_KEY;
    try {
        assert.throws(() => encryptSecret("secret"), (err) => {
            assert.equal(err.status, 503);
            assert.doesNotMatch(err.message, /secret/);
            return true;
        });
        assert.throws(() => encryptSecret("secret", "too-short"), (err) => {
            assert.equal(err.status, 503);
            return true;
        });
    } finally {
        if (prior === undefined) delete process.env.HEADER_ENCRYPTION_KEY;
        else process.env.HEADER_ENCRYPTION_KEY = prior;
    }
});

test("decryptHeadersMap decrypts encrypted values and tolerates legacy plaintext", () => {
    const encrypted = encryptHeadersMap({ Authorization: "Bearer secret" }, BASE64_KEY);
    const mixed = new Map([
        ["Authorization", encrypted.Authorization],
        ["X-Legacy", "plain-legacy"],
    ]);

    assert.deepEqual(decryptHeadersMap(mixed, BASE64_KEY), {
        Authorization: "Bearer secret",
        "X-Legacy": "plain-legacy",
    });
});

test("mergeAndEncryptHeaders preserves masked values, encrypts updates, deletes omitted, and rejects unknown masks", () => {
    const existing = encryptHeadersMap(
        { Authorization: "Bearer old", "X-Remove": "gone", "X-Replace": "v1" },
        BASE64_KEY
    );

    const merged = mergeAndEncryptHeaders(
        { Authorization: MASKED_VALUE, "X-Replace": "v2", "X-New": "fresh" },
        existing,
        BASE64_KEY
    );
    assert.equal(merged.ok, true);
    assert.equal(merged.headers.Authorization, existing.Authorization);
    assert.equal(merged.headers["X-Remove"], undefined);
    assert.equal(isEncryptedValue(merged.headers["X-Replace"]), true);
    assert.equal(isEncryptedValue(merged.headers["X-New"]), true);
    assert.deepEqual(decryptHeadersMap(merged.headers, BASE64_KEY), {
        Authorization: "Bearer old",
        "X-Replace": "v2",
        "X-New": "fresh",
    });

    const cleared = mergeAndEncryptHeaders({}, existing, BASE64_KEY);
    assert.deepEqual(cleared, { ok: true, headers: {} });

    const invalid = mergeAndEncryptHeaders({ "X-Unknown": MASKED_VALUE }, existing, BASE64_KEY);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.status, 400);
});

test("maskHeaders and serializeEndpoint never expose plaintext or ciphertext values", () => {
    const encrypted = encryptHeadersMap({ "X-Api-Key": "secret-123" }, BASE64_KEY);
    const masked = maskHeaders(encrypted);
    assert.deepEqual(masked, {
        headers: { "X-Api-Key": MASKED_VALUE },
        headerNames: ["X-Api-Key"],
        headerCount: 1,
    });

    const serialized = serializeEndpoint({ _id: "e1", path: "/health", method: "GET", headers: encrypted });
    assert.equal(serialized.headers["X-Api-Key"], MASKED_VALUE);
    assert.equal(serialized.headerCount, 1);
    assert.doesNotMatch(JSON.stringify(serialized), /secret-123/);
    assert.doesNotMatch(JSON.stringify(serialized), /enc:v1:/);
});

test("migrateEndpointHeaders supports dry-run, encrypts plaintext, and is idempotent", async () => {
    const alreadyEncrypted = encryptSecret("keep-me", BASE64_KEY);
    const docs = [
        { _id: "e1", headers: { Authorization: "Bearer plain-1" } },
        { _id: "e2", headers: { "X-Api-Key": alreadyEncrypted } },
        { _id: "e3", headers: {} },
    ];
    const updates = [];
    const EndpointModel = {
        find: () => ({ select: () => ({ lean: async () => docs.map((d) => ({ ...d, headers: { ...d.headers } })) }) }),
        updateOne: async (query, update) => {
            updates.push({ query, update });
            const target = docs.find((d) => d._id === query._id);
            target.headers = update.$set.headers;
        },
    };

    const dryStats = await migrateEndpointHeaders({ EndpointModel, encryptionKey: BASE64_KEY, dryRun: true });
    assert.deepEqual(dryStats, { scanned: 3, migrated: 1, alreadyEncrypted: 1, skippedEmpty: 1, errors: 0 });
    assert.equal(updates.length, 0);

    const runStats = await migrateEndpointHeaders({ EndpointModel, encryptionKey: BASE64_KEY, dryRun: false });
    assert.deepEqual(runStats, { scanned: 3, migrated: 1, alreadyEncrypted: 1, skippedEmpty: 1, errors: 0 });
    assert.equal(updates.length, 1);
    assert.equal(isEncryptedValue(docs[0].headers.Authorization), true);
    assert.equal(decryptSecret(docs[0].headers.Authorization, BASE64_KEY), "Bearer plain-1");
    assert.equal(docs[1].headers["X-Api-Key"], alreadyEncrypted);

    const rerunStats = await migrateEndpointHeaders({ EndpointModel, encryptionKey: BASE64_KEY, dryRun: false });
    assert.deepEqual(rerunStats, { scanned: 3, migrated: 0, alreadyEncrypted: 2, skippedEmpty: 1, errors: 0 });
});

test("Mongoose Endpoint Map stores encrypted headers, preserves them on masked updates, and never leaks in serializeEndpoint", async () => {
    const encrypted = encryptHeadersMap(
        { Authorization: "Bearer mongoose-secret", "X-Api-Key": "mk-123" },
        BASE64_KEY
    );

    const doc = new Endpoint({
        project: new mongoose.Types.ObjectId(),
        path: "/secure",
        method: "GET",
        headers: encrypted,
        createdBy: new mongoose.Types.ObjectId(),
    });
    await doc.validate();

    assert.equal(doc.headers instanceof Map, true);
    assert.equal(isEncryptedValue(doc.headers.get("Authorization")), true);
    assert.equal(isEncryptedValue(doc.headers.get("X-Api-Key")), true);
    assert.equal(doc.toObject().headers instanceof Map, true);

    const serialized = serializeEndpoint(doc);
    assert.deepEqual(serialized.headers, {
        Authorization: MASKED_VALUE,
        "X-Api-Key": MASKED_VALUE,
    });
    assert.deepEqual(serialized.headerNames, ["Authorization", "X-Api-Key"]);
    assert.equal(serialized.headerCount, 2);
    assert.doesNotMatch(JSON.stringify(serialized), /mongoose-secret|mk-123|enc:v1:/);

    // Updating with MASKED_VALUE keeps exact ciphertext; omitting X-Api-Key deletes it
    const merged = mergeAndEncryptHeaders({ Authorization: MASKED_VALUE, "X-Added": "new-val" }, doc.headers, BASE64_KEY);
    assert.equal(merged.ok, true);
    assert.equal(merged.headers.Authorization, doc.headers.get("Authorization"));
    assert.equal(merged.headers["X-Api-Key"], undefined);
    assert.equal(isEncryptedValue(merged.headers["X-Added"]), true);

    // Re-hydrating into a new Endpoint Map simulates MongoDB save/load
    const updatedDoc = new Endpoint({
        project: doc.project,
        path: "/secure-v2",
        method: "GET",
        headers: merged.headers,
        createdBy: doc.createdBy,
    });
    await updatedDoc.validate();
    assert.deepEqual(decryptHeadersMap(updatedDoc.headers, BASE64_KEY), {
        Authorization: "Bearer mongoose-secret",
        "X-Added": "new-val",
    });

    // Empty and undefined headers serialize cleanly
    const emptyDoc = new Endpoint({
        project: doc.project,
        path: "/empty",
        method: "GET",
        headers: new Map(),
        createdBy: doc.createdBy,
    });
    await emptyDoc.validate();
    assert.deepEqual(serializeEndpoint(emptyDoc).headers, {});
    assert.equal(serializeEndpoint(emptyDoc).headerCount, 0);
});

test("checkEndpoint decrypts headers from both Mongoose Map docs and lean plain objects without mutating stored ciphertext", async () => {
    const encrypted = encryptHeadersMap({ Authorization: "Bearer live-check-secret" }, BASE64_KEY);
    const doc = new Endpoint({
        project: new mongoose.Types.ObjectId(),
        path: "/health",
        method: "GET",
        headers: encrypted,
        createdBy: new mongoose.Types.ObjectId(),
    });
    await doc.validate();

    const project = { baseUrl: "https://api.example.com", active: true, expectedStatus: 200 };
    const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
    const saved = [];
    const CheckResultModel = { create: async (record) => { saved.push(record); return record; } };

    // 1. Hydrated Mongoose document (Map)
    let sentFromDoc = null;
    await checkEndpoint(doc, {
        project,
        CheckResultModel,
        lookup: publicLookup,
        encryptionKey: BASE64_KEY,
        fetchImpl: async (_url, opts) => { sentFromDoc = opts.headers; return { status: 200, body: { cancel: async () => {} } }; },
    });
    assert.equal(sentFromDoc.Authorization, "Bearer live-check-secret");
    assert.equal(isEncryptedValue(doc.headers.get("Authorization")), true);

    // 2. Plain object simulating MongoDB `.lean()`
    let sentFromLean = null;
    await checkEndpoint(
        { _id: doc._id, project: doc.project, path: doc.path, method: doc.method, headers: { ...encrypted } },
        {
            project,
            CheckResultModel,
            lookup: publicLookup,
            encryptionKey: BASE64_KEY,
            fetchImpl: async (_url, opts) => { sentFromLean = opts.headers; return { status: 200, body: { cancel: async () => {} } }; },
        }
    );
    assert.equal(sentFromLean.Authorization, "Bearer live-check-secret");
    assert.equal(saved.length, 2);
});

test("Mongoose Endpoint Map rejects dot-containing header keys during validation", async () => {
    const dotDoc = new Endpoint({
        project: new mongoose.Types.ObjectId(),
        path: "/dot",
        method: "GET",
        headers: { "X.Dot": encryptSecret("val", BASE64_KEY) },
        createdBy: new mongoose.Types.ObjectId(),
    });
    await assert.rejects(() => dotDoc.validate(), /Cast to Map failed|headers/);
});
