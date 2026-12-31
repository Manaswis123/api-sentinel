const test = require("node:test");
const assert = require("node:assert/strict");
const { runProjectChecks } = require("./manualChecks");

function dependencies({ project = { _id: "project-1" }, endpoints = [], checkEndpoint = async () => ({ success: true, status: 200, latency: 12, error: null, anomaly: false }) } = {}) {
    const calls = [];
    return {
        calls,
        ProjectModel: {
            async findOne(query) {
                calls.push(["project", query]);
                return project;
            },
        },
        EndpointModel: {
            find(query) {
                calls.push(["endpoints", query]);
                return { lean: async () => endpoints };
            },
        },
        checkEndpoint: async (...args) => {
            calls.push(["check", args[0]._id]);
            return checkEndpoint(...args);
        },
    };
}

test("manual checks only select an owned project and its endpoints", async () => {
    const deps = dependencies({ project: null });
    const result = await runProjectChecks("project-1", "user-1", deps);

    assert.deepEqual(result, { found: false, checks: [] });
    assert.deepEqual(deps.calls, [["project", { _id: "project-1", createdBy: "user-1" }]]);
});

test("manual checks check every owned endpoint once and return persisted results", async () => {
    const deps = dependencies({
        endpoints: [{ _id: "endpoint-1" }, { _id: "endpoint-2" }],
        checkEndpoint: async (endpoint) => ({ success: endpoint._id === "endpoint-1", status: endpoint._id === "endpoint-1" ? 200 : 503, latency: 24, error: null, anomaly: endpoint._id === "endpoint-2" }),
    });

    const result = await runProjectChecks("project-1", "user-1", deps);

    assert.equal(result.found, true);
    assert.deepEqual(result.checks, [
        { endpointId: "endpoint-1", success: true, status: 200, latency: 24, error: null, anomaly: false },
        { endpointId: "endpoint-2", success: false, status: 503, latency: 24, error: null, anomaly: true },
    ]);
    assert.deepEqual(deps.calls.filter(([type]) => type === "check"), [["check", "endpoint-1"], ["check", "endpoint-2"]]);
    assert.deepEqual(deps.calls.find(([type]) => type === "endpoints")[1], { project: "project-1", createdBy: "user-1" });
});

test("a failed endpoint check is returned without aborting other checks", async () => {
    const deps = dependencies({
        endpoints: [{ _id: "endpoint-1" }, { _id: "endpoint-2" }],
        checkEndpoint: async (endpoint) => {
            if (endpoint._id === "endpoint-1") throw new Error("network unavailable");
            return { success: true, status: 200, latency: 18, error: null, anomaly: false };
        },
    });

    const result = await runProjectChecks("project-1", "user-1", deps);

    assert.equal(result.checks[0].error, "network unavailable");
    assert.equal(result.checks[0].success, false);
    assert.equal(result.checks[1].success, true);
});
