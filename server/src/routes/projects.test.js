const test = require("node:test");
const assert = require("node:assert/strict");
const Project = require("../models/projectModel");
const routes = require("./projects");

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
