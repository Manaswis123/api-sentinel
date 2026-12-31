const Project = require("../models/projectModel");
const Endpoint = require("../models/endpointModel");
const { checkEndpoint } = require("./monitor");

async function runProjectChecks(projectId, userId, dependencies = {}) {
    const ProjectModel = dependencies.ProjectModel || Project;
    const EndpointModel = dependencies.EndpointModel || Endpoint;
    const check = dependencies.checkEndpoint || checkEndpoint;

    const project = await ProjectModel.findOne({ _id: projectId, createdBy: userId });
    if (!project) return { found: false, checks: [] };

    const endpoints = await EndpointModel.find({ project: project._id, createdBy: userId }).lean();
    const checks = await Promise.all(endpoints.map(async (endpoint) => {
        try {
            const result = await check(endpoint);
            if (!result) {
                return { endpointId: String(endpoint._id), success: false, status: 0, latency: 0, error: "Project is inactive; check was skipped", skipped: true };
            }
            return {
                endpointId: String(endpoint._id),
                success: result.success,
                status: result.status,
                latency: result.latency,
                error: result.error || null,
                anomaly: result.anomaly,
            };
        } catch (error) {
            return {
                endpointId: String(endpoint._id),
                success: false,
                status: 0,
                latency: 0,
                error: error instanceof Error ? error.message : "Endpoint check failed",
            };
        }
    }));

    return { found: true, checks };
}

module.exports = { runProjectChecks };
