const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const Project = require("../models/projectModel");
const Endpoint = require("../models/endpointModel");
const CheckResult = require("../models/checkResultModel");
const { MASKED_VALUE, isEncryptedValue, encryptHeadersMap, decryptHeadersMap } = require("../services/crypto");
const routes = require("./projects");

const TEST_ENC_KEY = crypto.randomBytes(32).toString("base64");

function routeHandler(path, method) {
    const layer = routes.stack.find((item) => item.route?.path === path && item.route.methods[method]);
    assert.ok(layer, `expected ${method.toUpperCase()} ${path} route`);
    return layer.route.stack[0].handle;
}

function response() {
    return {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

test("project updates validate input and scope writes to the authenticated owner", async (t) => {
    const priorUpdate = Project.findOneAndUpdate;
    let querySeen;
    Project.findOneAndUpdate = async (query) => { querySeen = query; return null; };
    t.after(() => { Project.findOneAndUpdate = priorUpdate; });

    const req = { params: { projectId: "507f1f77bcf86cd799439011" }, body: { name: "Updated" }, user: { id: "user-123" } };
    const res = response();
    await routeHandler("/:projectId", "patch")(req, res, (error) => { throw error; });

    assert.equal(res.statusCode, 404);
    assert.deepEqual(querySeen, { _id: "507f1f77bcf86cd799439011", createdBy: "user-123" });

    const invalidRes = response();
    await routeHandler("/:projectId", "patch")({ ...req, body: {} }, invalidRes, (error) => { throw error; });
    assert.equal(invalidRes.statusCode, 400);
});

test("POST /projects rejects localhost/private URLs and rolls back project if endpoint creation fails", async (t) => {
    const ssrfRes = response();
    await routeHandler("/", "post")(
        { body: { name: "Internal", baseUrl: "http://127.0.0.1:8080" }, user: { id: "user-1" } },
        ssrfRes,
        (error) => { throw error; }
    );
    assert.equal(ssrfRes.statusCode, 400);
    assert.match(ssrfRes.body.message, /not allowed/i);

    const priorProjectCreate = Project.create;
    const priorProjectDelete = Project.deleteOne;
    const priorEndpointCreate = Endpoint.create;
    let deletedQuery = null;

    Project.create = async (data) => ({ _id: "proj-new", ...data });
    Project.deleteOne = async (query) => { deletedQuery = query; };
    Endpoint.create = async () => { throw new Error("endpoint write failed"); };
    t.after(() => {
        Project.create = priorProjectCreate;
        Project.deleteOne = priorProjectDelete;
        Endpoint.create = priorEndpointCreate;
    });

    let caught;
    await routeHandler("/", "post")(
        { body: { name: "Public", baseUrl: "https://api.example.com" }, user: { id: "user-1" } },
        response(),
        (error) => { caught = error; }
    );

    assert.equal(caught.message, "endpoint write failed");
    assert.deepEqual(deletedQuery, { _id: "proj-new", createdBy: "user-1" });
});

test("endpoint creation and patching reject full URLs, forbidden headers, and do not overwrite method", async (t) => {
    const badPathRes = response();
    await routeHandler("/:projectId/endpoints", "post")(
        { params: { projectId: "507f1f77bcf86cd799439011" }, body: { path: "https://evil.example/steal" }, user: { id: "user-1" } },
        badPathRes,
        (error) => { throw error; }
    );
    assert.equal(badPathRes.statusCode, 400);

    const badHeaderRes = response();
    await routeHandler("/:projectId/endpoints", "post")(
        { params: { projectId: "507f1f77bcf86cd799439011" }, body: { path: "/ok", headers: { Host: "evil.example" } }, user: { id: "user-1" } },
        badHeaderRes,
        (error) => { throw error; }
    );
    assert.equal(badHeaderRes.statusCode, 400);

    for (const invalidHeaderName of ["X.Dot", "$Bad"]) {
        const postInvalidRes = response();
        await routeHandler("/:projectId/endpoints", "post")(
            { params: { projectId: "507f1f77bcf86cd799439011" }, body: { path: "/ok", headers: { [invalidHeaderName]: "val" } }, user: { id: "user-1" } },
            postInvalidRes,
            (error) => { throw error; }
        );
        assert.equal(postInvalidRes.statusCode, 400);
        assert.match(postInvalidRes.body.message, /cannot contain "\." or start with "\$"/);

        const patchInvalidRes = response();
        await routeHandler("/endpoints/:endpointId", "patch")(
            { params: { endpointId: "507f1f77bcf86cd799439012" }, body: { headers: { [invalidHeaderName]: "val" } }, user: { id: "user-1" } },
            patchInvalidRes,
            (error) => { throw error; }
        );
        assert.equal(patchInvalidRes.statusCode, 400);
        assert.match(patchInvalidRes.body.message, /cannot contain "\." or start with "\$"/);
    }

    const priorUpdate = Endpoint.findOneAndUpdate;
    let updateSeen;
    Endpoint.findOneAndUpdate = async (_query, update) => { updateSeen = update; return { _id: "e1", ...update }; };
    t.after(() => { Endpoint.findOneAndUpdate = priorUpdate; });

    const patchRes = response();
    await routeHandler("/endpoints/:endpointId", "patch")(
        { params: { endpointId: "507f1f77bcf86cd799439012" }, body: { path: "v2/health" }, user: { id: "user-1" } },
        patchRes,
        (error) => { throw error; }
    );
    assert.equal(patchRes.statusCode, 200);
    assert.deepEqual(updateSeen, { path: "/v2/health" });
    assert.equal(updateSeen.method, undefined);
});

test("GET /dashboard/summary aggregates latest per endpoint, computes uptime %, masks headers, and avoids double-counting issues", async (t) => {
    const priorProjectFind = Project.find;
    const priorEndpointFind = Endpoint.find;
    const priorAggregate = CheckResult.aggregate;
    let aggregateCallCount = 0;
    let latestPipeline = null;

    const encrypted = encryptHeadersMap({ Authorization: "Bearer never-expose" }, TEST_ENC_KEY);

    Project.find = () => ({
        select: () => ({
            lean: async () => [
                { _id: "p1", name: "Core", baseUrl: "https://api.example.com", expectedStatus: 200, active: true },
            ],
        }),
    });
    Endpoint.find = () => ({
        lean: async () => [
            { _id: "e1", project: "p1", path: "/up", method: "GET", headers: encrypted },
            { _id: "e2", project: "p1", path: "/down", method: "GET" },
            { _id: "e3", project: "p1", path: "https://legacy.example/override", method: "GET" },
        ],
    });
    CheckResult.aggregate = async (pipeline) => {
        aggregateCallCount += 1;
        if (aggregateCallCount === 1) {
            latestPipeline = pipeline;
            return [
                { _id: "e1", latest: { endpoint: "e1", status: 200, latency: 100, success: true, anomaly: false } },
                { _id: "e2", latest: { endpoint: "e2", status: 503, latency: 300, success: false, anomaly: true } },
            ];
        }
        return [
            { _id: "e1", totalChecks: 10, successfulChecks: 10 },
            { _id: "e2", totalChecks: 10, successfulChecks: 5 },
        ];
    };

    t.after(() => {
        Project.find = priorProjectFind;
        Endpoint.find = priorEndpointFind;
        CheckResult.aggregate = priorAggregate;
    });

    const res = response();
    await routeHandler("/dashboard/summary", "get")({ user: { id: "user-1" } }, res, (error) => { throw error; });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(latestPipeline[1], { $sort: { checkedAt: -1, _id: -1 } });
    assert.equal(res.body.summary.projects, 1);
    assert.equal(res.body.summary.endpoints, 3);
    assert.equal(res.body.summary.up, 1);
    assert.equal(res.body.summary.down, 1);
    assert.equal(res.body.summary.anomalies, 1);
    assert.equal(res.body.summary.issues, 1);
    assert.equal(res.body.summary.averageLatencyMs, 200);
    assert.equal(res.body.summary.uptimePercent, 75);
    assert.equal(res.body.summary.totalChecks, 20);

    assert.equal(res.body.endpoints[0].headers.Authorization, MASKED_VALUE);
    assert.deepEqual(res.body.endpoints[0].headerNames, ["Authorization"]);
    assert.equal(res.body.endpoints[0].headerCount, 1);
    assert.equal(res.body.endpoints[0].uptimePercent, 100);
    assert.equal(res.body.endpoints[1].uptimePercent, 50);
    assert.equal(res.body.endpoints[2].uptimePercent, null);
    assert.doesNotMatch(JSON.stringify(res.body), /never-expose/);
    assert.doesNotMatch(JSON.stringify(res.body), /enc:v1:/);
});

test("POST and PATCH endpoint encrypt headers at rest and mask them in API responses", async (t) => {
    const priorKey = process.env.HEADER_ENCRYPTION_KEY;
    process.env.HEADER_ENCRYPTION_KEY = TEST_ENC_KEY;
    const priorProjectFindOne = Project.findOne;
    const priorEndpointCreate = Endpoint.create;
    const priorEndpointFindOne = Endpoint.findOne;
    const priorEndpointUpdate = Endpoint.findOneAndUpdate;

    let savedOnCreate = null;
    let savedOnUpdate = null;

    Project.findOne = async () => ({ _id: "507f1f77bcf86cd799439011" });
    Endpoint.create = async (data) => {
        savedOnCreate = data;
        return { _id: "e-created", ...data };
    };
    Endpoint.findOne = () => ({
        select: () => ({
            lean: async () => ({ _id: "507f1f77bcf86cd799439012", headers: savedOnCreate.headers }),
        }),
    });
    Endpoint.findOneAndUpdate = async (_query, update) => {
        savedOnUpdate = update;
        return { _id: "507f1f77bcf86cd799439012", ...update };
    };

    t.after(() => {
        if (priorKey === undefined) delete process.env.HEADER_ENCRYPTION_KEY;
        else process.env.HEADER_ENCRYPTION_KEY = priorKey;
        Project.findOne = priorProjectFindOne;
        Endpoint.create = priorEndpointCreate;
        Endpoint.findOne = priorEndpointFindOne;
        Endpoint.findOneAndUpdate = priorEndpointUpdate;
    });

    const maskCreateRes = response();
    await routeHandler("/:projectId/endpoints", "post")(
        { params: { projectId: "507f1f77bcf86cd799439011" }, body: { path: "/ok", headers: { "X-Api-Key": MASKED_VALUE } }, user: { id: "user-1" } },
        maskCreateRes,
        (error) => { throw error; }
    );
    assert.equal(maskCreateRes.statusCode, 400);

    const createRes = response();
    await routeHandler("/:projectId/endpoints", "post")(
        { params: { projectId: "507f1f77bcf86cd799439011" }, body: { path: "/ok", headers: { "X-Api-Key": "secret-alpha" } }, user: { id: "user-1" } },
        createRes,
        (error) => { throw error; }
    );
    assert.equal(createRes.statusCode, 201);
    assert.equal(isEncryptedValue(savedOnCreate.headers["X-Api-Key"]), true);
    assert.equal(createRes.body.endpoint.headers["X-Api-Key"], MASKED_VALUE);
    assert.doesNotMatch(JSON.stringify(createRes.body), /secret-alpha/);

    const patchRes = response();
    await routeHandler("/endpoints/:endpointId", "patch")(
        {
            params: { endpointId: "507f1f77bcf86cd799439012" },
            body: { headers: { "X-Api-Key": MASKED_VALUE, "X-New": "secret-beta" } },
            user: { id: "user-1" },
        },
        patchRes,
        (error) => { throw error; }
    );
    assert.equal(patchRes.statusCode, 200);
    assert.equal(savedOnUpdate.headers["X-Api-Key"], savedOnCreate.headers["X-Api-Key"]);
    assert.deepEqual(decryptHeadersMap(savedOnUpdate.headers, TEST_ENC_KEY), {
        "X-Api-Key": "secret-alpha",
        "X-New": "secret-beta",
    });
    assert.equal(patchRes.body.endpoint.headers["X-New"], MASKED_VALUE);
    assert.doesNotMatch(JSON.stringify(patchRes.body), /secret-beta/);
});

test("GET /dashboard/history supports pagination, filters, owner scoping, and rejects invalid params", async (t) => {
    const priorEndpointFind = Endpoint.find;
    const priorResultFind = CheckResult.find;
    const priorCount = CheckResult.countDocuments;
    let seenEndpointQuery = null;
    let seenFilter = null;
    let seenSkip = null;
    let seenLimit = null;

    Endpoint.find = (query) => {
        seenEndpointQuery = query;
        return { select: () => ({ lean: async () => [{ _id: "e1" }] }) };
    };
    CheckResult.find = (filter) => {
        seenFilter = filter;
        return {
            sort: () => ({
                skip: (skip) => {
                    seenSkip = skip;
                    return {
                        limit: (limit) => {
                            seenLimit = limit;
                            return { lean: async () => [{ _id: "c1", endpoint: "e1", success: false, status: 503, latency: 120 }] };
                        },
                    };
                },
            }),
        };
    };
    CheckResult.countDocuments = async () => 31;

    t.after(() => {
        Endpoint.find = priorEndpointFind;
        CheckResult.find = priorResultFind;
        CheckResult.countDocuments = priorCount;
    });

    const badPageRes = response();
    await routeHandler("/dashboard/history", "get")({ user: { id: "u1" }, query: { page: "0" } }, badPageRes, (e) => { throw e; });
    assert.equal(badPageRes.statusCode, 400);

    const badStatusRes = response();
    await routeHandler("/dashboard/history", "get")({ user: { id: "u1" }, query: { status: "weird" } }, badStatusRes, (e) => { throw e; });
    assert.equal(badStatusRes.statusCode, 400);

    const res = response();
    await routeHandler("/dashboard/history", "get")(
        { user: { id: "u1" }, query: { page: "2", limit: "15", projectId: "507f1f77bcf86cd799439011", status: "down" } },
        res,
        (e) => { throw e; }
    );
    assert.equal(res.statusCode, 200);
    assert.deepEqual(seenEndpointQuery, { createdBy: "u1", project: "507f1f77bcf86cd799439011" });
    assert.deepEqual(seenFilter, { endpoint: { $in: ["e1"] }, success: false });
    assert.equal(seenSkip, 15);
    assert.equal(seenLimit, 15);
    assert.deepEqual(res.body.pagination, { page: 2, limit: 15, total: 31, totalPages: 3 });
});
