const Project = require("../models/projectModel");
const Endpoint = require("../models/endpointModel");
const CheckResult = require("../models/checkResultModel");
const { detectAnomaly } = require("./anomaly");
const { decryptHeadersMap } = require("./crypto");
const {
    buildEndpointUrl,
    sanitizeOutgoingHeaders,
    safeFetch,
    DEFAULT_TIMEOUT_MS,
    DEFAULT_DNS_TIMEOUT_MS,
} = require("./urlSafety");

const INTERVAL_MS = 30_000;
const REQUEST_TIMEOUT_MS = DEFAULT_TIMEOUT_MS;
const DNS_TIMEOUT_MS = DEFAULT_DNS_TIMEOUT_MS;
const DEFAULT_CONCURRENCY = 10;
const timers = new Map();
let isRunning = false;

async function runWithConcurrency(items, concurrency, worker) {
    const limit = Math.max(1, Math.min(concurrency, items.length || 1));
    const results = new Array(items.length);
    let nextIndex = 0;

    async function runWorker() {
        while (nextIndex < items.length) {
            const index = nextIndex;
            nextIndex += 1;
            results[index] = await worker(items[index], index);
        }
    }

    await Promise.all(Array.from({ length: limit }, () => runWorker()));
    return results;
}

async function checkEndpoint(endpoint, options = {}) {
    const ProjectModel = options.ProjectModel || Project;
    const CheckResultModel = options.CheckResultModel || CheckResult;
    const project = options.project !== undefined
        ? options.project
        : await ProjectModel.findById(endpoint.project);
    if (!project || !project.active) return null;

    const started = Date.now();
    let status = 0;
    let success = false;
    let errorMessage = null;
    try {
        const url = buildEndpointUrl(project.baseUrl, endpoint.path);
        const decryptedHeaders = decryptHeadersMap(endpoint.headers, options.encryptionKey);
        const headers = sanitizeOutgoingHeaders(decryptedHeaders);
        const response = await safeFetch(
            url,
            {
                method: endpoint.method,
                headers,
                signal: options.signal,
            },
            {
                fetchImpl: options.fetchImpl,
                requestImpl: options.requestImpl,
                lookup: options.lookup,
                timeoutMs: options.timeoutMs ?? REQUEST_TIMEOUT_MS,
                dnsTimeoutMs: options.dnsTimeoutMs ?? DNS_TIMEOUT_MS,
            }
        );
        status = response.status;
        success = status === project.expectedStatus;
        await response.body?.cancel?.();
    } catch (error) {
        status = 0;
        errorMessage = error instanceof Error ? error.message : "Endpoint request failed";
    }
    const latency = Date.now() - started;
    const { anomaly, reasons } = detectAnomaly({
        status,
        latency,
        expectedStatus: project.expectedStatus,
        error: errorMessage,
    });
    return CheckResultModel.create({
        endpoint: endpoint._id,
        status,
        latency,
        responseTimeMs: latency,
        success,
        error: errorMessage,
        anomaly,
        anomalyReasons: reasons,
        checkedAt: new Date(),
    });
}

async function checkAllEndpoints(options = {}) {
    if (isRunning && !options.ignoreOverlap) {
        return { skipped: true, checked: 0 };
    }
    const useGuard = !options.ignoreOverlap;
    if (useGuard) isRunning = true;

    try {
        const ProjectModel = options.ProjectModel || Project;
        const EndpointModel = options.EndpointModel || Endpoint;
        const concurrency = options.concurrency || DEFAULT_CONCURRENCY;

        const projects = await ProjectModel.find({ active: true }).lean();
        if (!projects.length) return { skipped: false, checked: 0 };

        const projectsById = new Map(projects.map((project) => [String(project._id), project]));
        const projectIds = projects.map((project) => project._id);
        const endpoints = await EndpointModel.find({ project: { $in: projectIds } }).lean();
        if (!endpoints.length) return { skipped: false, checked: 0 };

        await runWithConcurrency(endpoints, concurrency, async (endpoint) => {
            try {
                const project = projectsById.get(String(endpoint.project));
                if (!project || !project.active) return null;
                return await checkEndpoint(endpoint, { ...options, project });
            } catch (error) {
                console.error(`Failed checking endpoint ${endpoint._id}:`, error instanceof Error ? error.message : error);
                return null;
            }
        });

        return { skipped: false, checked: endpoints.length };
    } finally {
        if (useGuard) isRunning = false;
    }
}

function startMonitor() {
    if (timers.has("monitor")) return;
    void checkAllEndpoints().catch((error) => console.error("Monitoring pass failed:", error.message));
    const timer = setInterval(() => {
        void checkAllEndpoints().catch((error) => console.error("Monitoring pass failed:", error.message));
    }, INTERVAL_MS);
    timer.unref?.();
    timers.set("monitor", timer);
}

function stopMonitor() {
    const timer = timers.get("monitor");
    if (timer) clearInterval(timer);
    timers.delete("monitor");
}

function isMonitorRunning() {
    return isRunning;
}

module.exports = {
    checkEndpoint,
    checkAllEndpoints,
    startMonitor,
    stopMonitor,
    runWithConcurrency,
    isMonitorRunning,
    INTERVAL_MS,
    REQUEST_TIMEOUT_MS,
    DNS_TIMEOUT_MS,
    DEFAULT_CONCURRENCY,
};
