function detectAnomaly({ status, latency, expectedStatus = 200, maxLatencyMs = 5000 }) {
    const reasons = [];
    if (status !== expectedStatus) reasons.push(`Unexpected status: expected ${expectedStatus}, received ${status}`);
    if (latency > maxLatencyMs) reasons.push(`Slow response: ${latency}ms exceeds ${maxLatencyMs}ms`);
    return { anomaly: reasons.length > 0, reasons };
}

module.exports = { detectAnomaly };
