const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const User = require("../models/userModel");
const authRoutes = require("./auth");

function routeHandler(path, method) {
    const layer = authRoutes.stack.find((item) => item.route?.path === path && item.route.methods[method]);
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

test("POST /register trims and lowercases email before validation", async (t) => {
    const priorSecret = process.env.JWT_SECRET;
    const priorExists = User.exists;
    const priorCreate = User.create;
    process.env.JWT_SECRET = "test-secret";

    let createdEmail = null;
    User.exists = async () => null;
    User.create = async (data) => { createdEmail = data.email; return { _id: "u1", email: data.email }; };

    t.after(() => {
        if (priorSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = priorSecret;
        User.exists = priorExists;
        User.create = priorCreate;
    });

    const res = response();
    await routeHandler("/register", "post")(
        { body: { email: "  Alice@Example.COM  ", password: "password123" } },
        res,
        (error) => { throw error; }
    );

    assert.equal(res.statusCode, 201);
    assert.equal(createdEmail, "alice@example.com");
    assert.equal(res.body.user.email, "alice@example.com");
    assert.ok(res.body.token);
});

test("POST /login trims email and rejects wrong password with 401", async (t) => {
    const priorFindOne = User.findOne;
    const passwordHash = await bcrypt.hash("correct-password", 4);
    let querySeen = null;
    User.findOne = async (query) => {
        querySeen = query;
        return { _id: "u1", email: "alice@example.com", passwordHash };
    };
    t.after(() => { User.findOne = priorFindOne; });

    const res = response();
    await routeHandler("/login", "post")(
        { body: { email: "  ALICE@example.com ", password: "wrong-password" } },
        res,
        (error) => { throw error; }
    );

    assert.deepEqual(querySeen, { email: "alice@example.com" });
    assert.equal(res.statusCode, 401);
});

test("GET /me returns authenticated user profile without passwordHash", async (t) => {
    const priorFindById = User.findById;
    let selected = null;
    User.findById = (id) => {
        assert.equal(id, "u1");
        return {
            select: (projection) => {
                selected = projection;
                return {
                    lean: async () => ({ _id: "u1", email: "alice@example.com", role: "user", createdAt: "2027-01-01" }),
                };
            },
        };
    };
    t.after(() => { User.findById = priorFindById; });

    const layer = authRoutes.stack.find((item) => item.route?.path === "/me" && item.route.methods.get);
    assert.ok(layer);
    const handler = layer.route.stack[layer.route.stack.length - 1].handle;
    const res = response();
    await handler({ user: { id: "u1" } }, res, (error) => { throw error; });

    assert.equal(selected, "_id email role createdAt");
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.user, {
        id: "u1",
        email: "alice@example.com",
        role: "user",
        createdAt: "2027-01-01",
    });
    assert.equal(res.body.user.passwordHash, undefined);
});
