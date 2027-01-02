const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const Project = require("../models/projectModel");
const Endpoint = require("../models/endpointModel");
const CheckResult = require("../models/checkResultModel");
const { encryptHeadersMap } = require("./crypto");
const { checkEndpoint, checkAllEndpoints, runWithConcurrency, isMonitorRunning } = require("./monitor");

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

async function withMonitorStubs(t, fetchImpl, project = { baseUrl: "https://service.example", active: true, expectedStatus: 200 }) {
    const previousFindById = Project.findById;
    const previousCreate = CheckResult.create;
    const previousFetch = global.fetch;
    const saved = [];
    Project.findById = async () => project;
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
    const fetchStub = async () => ({ status: 200, body: { cancel: async () => {} } });
    const saved = await withMonitorStubs(t, fetchStub);
    const result = await checkEndpoint(
        { _id: "endpoint-1", project: "project-1", path: "/health", method: "GET" },
        { lookup: publicLookup, fetchImpl: fetchStub }
    );

    assert.equal(saved.length, 1);
    assert.equal(result.success, true);
    assert.equal(result.status, 200);
    assert.equal(result.endpoint, "endpoint-1");
    assert.equal(result.error, null);
});

test("checkEndpoint persists a failed request and its error once", async (t) => {
    const fetchStub = async () => { throw new Error("connection refused"); };
    const saved = await withMonitorStubs(t, fetchStub);
    const result = await checkEndpoint(
        { _id: "endpoint-2", project: "project-1", path: "/health", method: "GET" },
        { lookup: publicLookup, fetchImpl: fetchStub }
    );

    assert.equal(saved.length, 1);
    assert.equal(result.success, false);
    assert.equal(result.status, 0);
    assert.equal(result.error, "connection refused");
    assert.equal(result.anomalyReasons[0], "Request failed: connection refused");
});

test("checkEndpoint blocks SSRF targets without calling requestImpl and persists failure", async (t) => {
    let requestCalled = false;
    const saved = await withMonitorStubs(t, async () => { throw new Error("global fetch must not be called"); });
    const result = await checkEndpoint(
        { _id: "endpoint-ssrf", project: "project-1", path: "/health", method: "GET" },
        {
            lookup: async () => [{ address: "169.254.169.254", family: 4 }],
            requestImpl: () => { requestCalled = true; throw new Error("must not connect"); },
        }
    );

    assert.equal(requestCalled, false);
    assert.equal(saved.length, 1);
    assert.equal(result.success, false);
    assert.equal(result.anomaly, true);
    assert.match(result.error, /Blocked target IP/);
});

test("checkEndpoint catches malformed URLs and persists a failure record", async (t) => {
    const saved = await withMonitorStubs(
        t,
        async () => ({ status: 200 }),
        { baseUrl: "https://service.example", active: true, expectedStatus: 200 }
    );
    const result = await checkEndpoint(
        { _id: "endpoint-bad-path", project: "project-1", path: "https://other.example/evil", method: "GET" },
        { lookup: publicLookup }
    );

    assert.equal(saved.length, 1);
    assert.equal(result.success, false);
    assert.match(result.error, /relative path/);
});

test("checkEndpoint skips paused projects", async (t) => {
    const saved = await withMonitorStubs(
        t,
        async () => ({ status: 200 }),
        { baseUrl: "https://service.example", active: false, expectedStatus: 200 }
    );
    const result = await checkEndpoint({ _id: "endpoint-paused", project: "project-1", path: "/health", method: "GET" }, { lookup: publicLookup });

    assert.equal(result, null);
    assert.equal(saved.length, 0);
});

test("checkAllEndpoints batches project lookup (no N+1) and guards against overlap", async (t) => {
    let projectQueries = 0;
    let endpointQueries = 0;
    let releaseFirst;
    const firstStarted = new Promise((resolve) => {
        releaseFirst = resolve;
    });
    let unblock;
    const gate = new Promise((resolve) => {
        unblock = resolve;
    });
    const saved = [];

    const prevProjFind = Project.find;
    const prevProjFindById = Project.findById;
    const prevEndFind = Endpoint.find;
    const prevCreate = CheckResult.create;
    t.after(() => {
        Project.find = prevProjFind;
        Project.findById = prevProjFindById;
        Endpoint.find = prevEndFind;
        CheckResult.create = prevCreate;
    });

    const ProjectModel = {
        find(query) {
            projectQueries += 1;
            assert.deepEqual(query, { active: true });
            return { lean: async () => [{ _id: "p1", baseUrl: "https://a.example", active: true, expectedStatus: 200 }] };
        },
        findById() {
            throw new Error("should not execute per-endpoint findById");
        },
    };
    const EndpointModel = {
        find(query) {
            endpointQueries += 1;
            assert.deepEqual(query, { project: { $in: ["p1"] } });
            return { lean: async () => [
                { _id: "e1", project: "p1", path: "/one", method: "GET" },
                { _id: "e2", project: "p1", path: "/two", method: "GET" },
            ] };
        },
    };
    const CheckResultModel = {
        create: async (record) => { saved.push(record); return record; },
    };

    const firstPass = checkAllEndpoints({
        ProjectModel,
        EndpointModel,
        CheckResultModel,
        lookup: publicLookup,
        concurrency: 2,
        fetchImpl: async () => {
            releaseFirst();
            await gate;
            return { status: 200, body: { cancel: async () => {} } };
        },
    });

    await firstStarted;
    const overlapping = await checkAllEndpoints({ ProjectModel, EndpointModel, CheckResultModel, lookup: publicLookup });
    assert.deepEqual(overlapping, { skipped: true, checked: 0 });

    unblock();
    const result = await firstPass;
    assert.deepEqual(result, { skipped: false, checked: 2 });
    assert.equal(projectQueries, 1);
    assert.equal(endpointQueries, 1);
    assert.equal(saved.length, 2);
});

test("runWithConcurrency respects the maximum concurrency limit", async () => {
    let active = 0;
    let peak = 0;
    const output = await runWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (item) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        return item * 2;
    });

    assert.equal(peak, 2);
    assert.deepEqual(output, [2, 4, 6, 8, 10, 12]);
});

test("timed-out DNS checks persist timeout errors and release monitor worker lock", async () => {
    const saved = [];
    const ProjectModel = {
        find: () => ({ lean: async () => [{ _id: "p1", baseUrl: "https://hung.example", active: true, expectedStatus: 200 }] }),
    };
    const EndpointModel = {
        find: () => ({ lean: async () => [{ _id: "e1", project: "p1", path: "/health", method: "GET" }] }),
    };
    const CheckResultModel = {
        create: async (record) => { saved.push(record); return record; },
    };

    const pass = await checkAllEndpoints({
        ProjectModel,
        EndpointModel,
        CheckResultModel,
        dnsTimeoutMs: 40,
        timeoutMs: 200,
        lookup: () => new Promise(() => {}),
    });

    assert.deepEqual(pass, { skipped: false, checked: 1 });
    assert.equal(isMonitorRunning(), false);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].success, false);
    assert.match(saved[0].error, /DNS lookup timed out after 40ms/);
});

test("checkEndpoint decrypts encrypted headers before outbound call and handles wrong key safely", async (t) => {
    const key = crypto.randomBytes(32).toString("base64");
    const wrongKey = crypto.randomBytes(32).toString("base64");
    const encryptedHeaders = encryptHeadersMap({ Authorization: "Bearer secret-monitor-token" }, key);

    let sentHeaders = null;
    const saved = await withMonitorStubs(t, async (_url, opts) => {
        sentHeaders = opts.headers;
        return { status: 200, body: { cancel: async () => {} } };
    });

    const okResult = await checkEndpoint(
        { _id: "e-enc", project: "p1", path: "/secure", method: "GET", headers: encryptedHeaders },
        { lookup: publicLookup, encryptionKey: key, fetchImpl: async (_url, opts) => { sentHeaders = opts.headers; return { status: 200, body: { cancel: async () => {} } }; } }
    );
    assert.equal(okResult.success, true);
    assert.equal(sentHeaders.Authorization, "Bearer secret-monitor-token");

    const failResult = await checkEndpoint(
        { _id: "e-enc-bad", project: "p1", path: "/secure", method: "GET", headers: encryptedHeaders },
        { lookup: publicLookup, encryptionKey: wrongKey, fetchImpl: async () => ({ status: 200 }) }
    );
    assert.equal(failResult.success, false);
    assert.match(failResult.error, /Failed to decrypt endpoint header/);
    assert.doesNotMatch(failResult.error, /secret-monitor-token/);
    assert.doesNotMatch(failResult.error, /enc:v1:/);
    assert.equal(saved.length, 2);
});
