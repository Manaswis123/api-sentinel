function detectAnomaly({ status, latency, expectedStatus = 200, maxLatencyMs = 5000, error = null }) {
    const reasons = [];
    if (status === 0 && error) {
        reasons.push(`Request failed: ${error}`);
    } else if (status !== expectedStatus) {
        reasons.push(`Unexpected status: expected ${expectedStatus}, received ${status}`);
    }
    if (latency > maxLatencyMs) reasons.push(`Slow response: ${latency}ms exceeds ${maxLatencyMs}ms`);
    return { anomaly: reasons.length > 0, reasons };
}

module.exports = { detectAnomaly };
