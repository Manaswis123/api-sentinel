const Project = require("../models/projectModel");
const Endpoint = require("../models/endpointModel");
const CheckResult = require("../models/checkResultModel");
const { detectAnomaly } = require("./anomaly");

const INTERVAL_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
const timers = new Map();

async function checkEndpoint(endpoint) {
    const project = await Project.findById(endpoint.project);
    if (!project || !project.active) return null;
    const baseUrl = project.baseUrl.replace(/\/+$/, "");
    const url = new URL(endpoint.path.replace(/^\/+/, ""), `${baseUrl}/`);
    const started = Date.now();
    let status = 0;
    let success = false;
    let errorMessage = null;
    try {
        const headers = endpoint.headers instanceof Map ? Object.fromEntries(endpoint.headers) : (endpoint.headers || {});
        const response = await fetch(url, { method: endpoint.method, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: "follow" });
        status = response.status;
        success = status === project.expectedStatus;
        await response.body?.cancel();
    } catch (error) {
        status = 0;
        errorMessage = error instanceof Error ? error.message : "Endpoint request failed";
    }
    const latency = Date.now() - started;
    const { anomaly, reasons } = detectAnomaly({ status, latency, expectedStatus: project.expectedStatus });
    return CheckResult.create({ endpoint: endpoint._id, status, latency, responseTimeMs: latency, success, error: errorMessage, anomaly, anomalyReasons: reasons, checkedAt: new Date() });
}

async function checkAllEndpoints() {
    const endpoints = await Endpoint.find().lean();
    await Promise.allSettled(endpoints.map((endpoint) => checkEndpoint(endpoint)));
}

function startMonitor() {
    if (timers.has("monitor")) return;
    void checkAllEndpoints().catch((error) => console.error("Monitoring pass failed:", error.message));
    timers.set("monitor", setInterval(() => {
        void checkAllEndpoints().catch((error) => console.error("Monitoring pass failed:", error.message));
    }, INTERVAL_MS));
}

function stopMonitor() {
    const timer = timers.get("monitor");
    if (timer) clearInterval(timer);
    timers.delete("monitor");
}

module.exports = { checkEndpoint, checkAllEndpoints, startMonitor, stopMonitor, INTERVAL_MS };
