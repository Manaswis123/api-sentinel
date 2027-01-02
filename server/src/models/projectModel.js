const mongoose = require("mongoose");

const projectSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
        },
        description: {
            type: String,
            trim: true,
        },
        baseUrl: {
            type: String,
            required: true,
            trim: true,
        },
        expectedStatus: {
            type: Number,
            default: 200,
        },
        authType: {
            type: String,
            enum: ["none", "basic", "bearer"],
            default: "none",
        },
        active: {
            type: Boolean,
            default: true,
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },
    },
    {
        timestamps: true,
    }
);

projectSchema.index({ createdBy: 1, createdAt: -1 });

module.exports = mongoose.model("Project", projectSchema);
