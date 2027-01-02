const mongoose = require("mongoose");

const endpointSchema = new mongoose.Schema(
    {
        project: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Project",
            required: true,
        },
        path: {
            type: String,
            required: true,
        },
        method: {
            type: String,
            enum: ["GET", "POST", "PUT", "DELETE"],
            default: "GET",
        },
        headers: {
            type: Map,
            of: String,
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

endpointSchema.index({ createdBy: 1 });
endpointSchema.index({ project: 1, createdBy: 1 });

module.exports = mongoose.model("Endpoint", endpointSchema);
