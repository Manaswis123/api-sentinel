const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { app, parseAllowedOrigins, isOriginAllowed } = require("./server");

function findRouteHandler(path, method) {
    const layer = app.router.stack.find((item) => item.route?.path === path && item.route.methods[method]);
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

test("app enables trust proxy for single reverse proxy hop", () => {
    assert.equal(app.get("trust proxy"), 1);
});

test("parseAllowedOrigins normalizes trailing slashes and supports multiple origins", () => {
    const origins = parseAllowedOrigins("https://api-sentinel-snowy.vercel.app/, http://localhost:5173/");
    assert.deepEqual(origins, ["https://api-sentinel-snowy.vercel.app", "http://localhost:5173"]);
    assert.equal(isOriginAllowed("https://api-sentinel-snowy.vercel.app", origins), true);
    assert.equal(isOriginAllowed("https://evil.example", origins), false);
    assert.equal(isOriginAllowed(undefined, origins), true);
});

test("/api/health returns 503 when MongoDB is disconnected and 200 when connected", (t) => {
    const handler = findRouteHandler("/api/health", "get");
    const descriptor = Object.getOwnPropertyDescriptor(mongoose.connection, "readyState");
    t.after(() => {
        if (descriptor) Object.defineProperty(mongoose.connection, "readyState", descriptor);
    });

    Object.defineProperty(mongoose.connection, "readyState", { configurable: true, get: () => 0 });
    const downRes = response();
    handler({}, downRes);
    assert.equal(downRes.statusCode, 503);
    assert.equal(downRes.body.success, false);
    assert.equal(downRes.body.database, "disconnected");

    Object.defineProperty(mongoose.connection, "readyState", { configurable: true, get: () => 1 });
    const upRes = response();
    handler({}, upRes);
    assert.equal(upRes.statusCode, 200);
    assert.equal(upRes.body.success, true);
    assert.equal(upRes.body.database, "connected");
});
