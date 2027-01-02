const dotenv = require("dotenv");
const mongoose = require("mongoose");
const Endpoint = require("../models/endpointModel");
const {
    parseEncryptionKey,
    isEncryptedValue,
    encryptSecret,
    toPlainHeadersObject,
} = require("../services/crypto");

async function migrateEndpointHeaders({ EndpointModel = Endpoint, encryptionKey, dryRun = false } = {}) {
    const key = parseEncryptionKey(encryptionKey).toString("base64");
    const stats = {
        scanned: 0,
        migrated: 0,
        alreadyEncrypted: 0,
        skippedEmpty: 0,
        errors: 0,
    };

    const endpoints = await EndpointModel.find({ headers: { $exists: true } }).select("_id headers").lean();

    for (const endpoint of endpoints) {
        stats.scanned += 1;
        const headers = toPlainHeadersObject(endpoint.headers);
        const entries = Object.entries(headers);
        if (!entries.length) {
            stats.skippedEmpty += 1;
            continue;
        }

        const hasPlaintext = entries.some(([, value]) => typeof value === "string" && !isEncryptedValue(value));
        if (!hasPlaintext) {
            stats.alreadyEncrypted += 1;
            continue;
        }

        try {
            const nextHeaders = {};
            for (const [name, value] of entries) {
                nextHeaders[name] = typeof value === "string" && !isEncryptedValue(value)
                    ? encryptSecret(value, key)
                    : value;
            }

            if (!dryRun) {
                await EndpointModel.updateOne({ _id: endpoint._id }, { $set: { headers: nextHeaders } });
            }
            stats.migrated += 1;
        } catch {
            // Never log endpoint URLs, header names, or header values during migration
            stats.errors += 1;
        }
    }

    return stats;
}

async function runCli() {
    dotenv.config();
    const dryRun = process.argv.includes("--dry-run");

    if (!process.env.MONGODB_URI) {
        throw new Error("MONGODB_URI is required");
    }
    parseEncryptionKey();

    await mongoose.connect(process.env.MONGODB_URI, { dbName: "api_sentinel" });
    try {
        const stats = await migrateEndpointHeaders({ dryRun });
        console.log(JSON.stringify({ dryRun, ...stats }));
        if (stats.errors > 0) process.exitCode = 1;
    } finally {
        await mongoose.connection.close();
    }
}

if (require.main === module) {
    runCli().catch((error) => {
        console.error("Header encryption migration failed:", error.message);
        process.exit(1);
    });
}

module.exports = { migrateEndpointHeaders };
