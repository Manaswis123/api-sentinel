const test = require("node:test");
const assert = require("node:assert/strict");
const { detectAnomaly } = require("./anomaly");

test("a matching status and latency within threshold are healthy", () => {
    assert.deepEqual(detectAnomaly({ status: 200, latency: 120 }), { anomaly: false, reasons: [] });
});

test("unexpected status is recorded as an anomaly", () => {
    const result = detectAnomaly({ status: 503, latency: 120, expectedStatus: 200 });
    assert.equal(result.anomaly, true);
    assert.match(result.reasons[0], /Unexpected status/);
});

test("slow response is recorded as an anomaly", () => {
    const result = detectAnomaly({ status: 200, latency: 5001 });
    assert.equal(result.anomaly, true);
    assert.match(result.reasons[0], /Slow response/);
});

test("network failure preserves the error message in anomaly reasons", () => {
    const result = detectAnomaly({ status: 0, latency: 25, error: "connection refused" });
    assert.equal(result.anomaly, true);
    assert.equal(result.reasons[0], "Request failed: connection refused");
});
