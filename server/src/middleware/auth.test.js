const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { protect } = require("./auth");

function response() {
    return {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

test("protect rejects a missing bearer token", () => {
    const res = response();
    let nextCalled = false;
    protect({ headers: {} }, res, () => { nextCalled = true; });

    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test("protect attaches the user from a valid JWT", () => {
    const priorSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "test-secret";
    try {
        const token = jwt.sign({ userId: "user-1", email: "test@example.com" }, process.env.JWT_SECRET);
        const req = { headers: { authorization: `Bearer ${token}` } };
        let nextCalled = false;
        protect(req, response(), () => { nextCalled = true; });

        assert.equal(nextCalled, true);
        assert.deepEqual(req.user, { id: "user-1", email: "test@example.com" });
    } finally {
        if (priorSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = priorSecret;
    }
});

test("protect rejects expired, wrong-secret, and malformed bearer tokens", () => {
    const priorSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "test-secret";
    try {
        const expired = jwt.sign({ userId: "user-1" }, "test-secret", { expiresIn: -10 });
        const wrongSecret = jwt.sign({ userId: "user-1" }, "other-secret");

        for (const header of [`Bearer ${expired}`, `Bearer ${wrongSecret}`, "Bearer ", "Bearer a b"]) {
            const res = response();
            let nextCalled = false;
            protect({ headers: { authorization: header } }, res, () => { nextCalled = true; });
            assert.equal(res.statusCode, 401);
            assert.equal(nextCalled, false);
        }
    } finally {
        if (priorSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = priorSecret;
    }
});

test("protect returns 500 when JWT_SECRET is not configured", () => {
    const priorSecret = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    try {
        const res = response();
        let nextCalled = false;
        protect({ headers: { authorization: "Bearer some.jwt.token" } }, res, () => { nextCalled = true; });
        assert.equal(res.statusCode, 500);
        assert.equal(nextCalled, false);
    } finally {
        if (priorSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = priorSecret;
    }
});
