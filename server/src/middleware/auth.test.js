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
