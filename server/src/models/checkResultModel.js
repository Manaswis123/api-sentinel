const mongoose = require("mongoose");

const checkResultSchema = new mongoose.Schema(
    {
        endpoint: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Endpoint",
            required: true,
        },
        status: {
            type: Number,
            required: true,
        },
        latency: {
            type: Number,
            required: true,
        },
        success: {
            type: Boolean,
            required: true,
        },
        anomaly: {
            type: Boolean,
            default: false,
        },
        anomalyReasons: {
            type: [String],
            default: [],
        },
        error: {
            type: String,
            default: null,
        },
        responseTimeMs: {
            type: Number,
        },
        responseBody: {
            type: Map,
        },
        checkedAt: {
            type: Date,
            default: Date.now,
        },
    },
    {
        timestamps: true,
    }
);

// Fast latest-per-endpoint lookups and history queries
checkResultSchema.index({ endpoint: 1, checkedAt: -1, _id: -1 });
// Automatic 30-day retention to prevent unbounded collection growth
checkResultSchema.index({ checkedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });

module.exports = mongoose.model("CheckResult", checkResultSchema);
