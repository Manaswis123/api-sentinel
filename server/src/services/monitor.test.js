const test = require("node:test");
const assert = require("node:assert/strict");
const Project = require("../models/projectModel");
const CheckResult = require("../models/checkResultModel");
const { checkEndpoint } = require("./monitor");

async function withMonitorStubs(t, fetchImpl) {
    const previousFindById = Project.findById;
    const previousCreate = CheckResult.create;
    const previousFetch = global.fetch;
    const saved = [];
    Project.findById = async () => ({ baseUrl: "https://service.example", active: true, expectedStatus: 200 });
    CheckResult.create = async (record) => { saved.push(record); return record; };
    global.fetch = fetchImpl;
    t.after(() => {
        Project.findById = previousFindById;
        CheckResult.create = previousCreate;
        global.fetch = previousFetch;
    });
    return saved;
}

test("checkEndpoint persists one successful result", async (t) => {
    const saved = await withMonitorStubs(t, async () => ({ status: 200, body: { cancel: async () => {} } }));
    const result = await checkEndpoint({ _id: "endpoint-1", project: "project-1", path: "/health", method: "GET" });

    assert.equal(saved.length, 1);
    assert.equal(result.success, true);
    assert.equal(result.status, 200);
    assert.equal(result.endpoint, "endpoint-1");
    assert.equal(result.error, null);
});

test("checkEndpoint persists a failed request and its error once", async (t) => {
    const saved = await withMonitorStubs(t, async () => { throw new Error("connection refused"); });
    const result = await checkEndpoint({ _id: "endpoint-2", project: "project-1", path: "/health", method: "GET" });

    assert.equal(saved.length, 1);
    assert.equal(result.success, false);
    assert.equal(result.status, 0);
    assert.equal(result.error, "connection refused");
});
