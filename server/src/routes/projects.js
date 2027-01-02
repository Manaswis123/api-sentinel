const express = require("express");
const mongoose = require("mongoose");
const { z } = require("zod");
const Project = require("../models/projectModel");
const Endpoint = require("../models/endpointModel");
const CheckResult = require("../models/checkResultModel");
const { protect } = require("../middleware/auth");
const {
    MASKED_VALUE,
    encryptHeadersMap,
    mergeAndEncryptHeaders,
    serializeEndpoint,
} = require("../services/crypto");
const {
    isSafeBaseUrlFormat,
    normalizeEndpointPath,
    buildEndpointUrl,
    validateEndpointHeaders,
} = require("../services/urlSafety");

const router = express.Router();
router.use(protect);
router.param("projectId", (req, res, next, id) => mongoose.Types.ObjectId.isValid(id) ? next() : res.status(400).json({ success: false, message: "Invalid project id" }));
router.param("endpointId", (req, res, next, id) => mongoose.Types.ObjectId.isValid(id) ? next() : res.status(400).json({ success: false, message: "Invalid endpoint id" }));

const safeBaseUrlSchema = z.string().trim().superRefine((value, ctx) => {
    const check = isSafeBaseUrlFormat(value);
    if (!check.ok) ctx.addIssue({ code: "custom", message: check.message });
});

const safeEndpointPathSchema = z.string().trim().min(1).max(500).transform((value, ctx) => {
    const check = normalizeEndpointPath(value);
    if (!check.ok) {
        ctx.addIssue({ code: "custom", message: check.message });
        return z.NEVER;
    }
    return check.path;
});

const safeHeadersSchema = z.record(z.string(), z.string()).superRefine((value, ctx) => {
    const check = validateEndpointHeaders(value);
    if (!check.ok) ctx.addIssue({ code: "custom", message: check.message });
});

const projectInput = z.object({
    name: z.string().trim().min(1).max(100),
    description: z.string().max(500).optional(),
    baseUrl: safeBaseUrlSchema,
    expectedStatus: z.number().int().min(100).max(599).optional(),
    active: z.boolean().optional(),
});
const endpointInput = z.object({
    path: safeEndpointPathSchema,
    method: z.enum(["GET", "POST", "PUT", "DELETE"]).default("GET"),
    headers: safeHeadersSchema.optional(),
});
const projectPatchInput = projectInput.partial().refine((value) => Object.keys(value).length > 0, "Provide at least one project field");
const endpointPatchInput = z.object({
    path: safeEndpointPathSchema.optional(),
    method: z.enum(["GET", "POST", "PUT", "DELETE"]).optional(),
    headers: safeHeadersSchema.optional(),
}).refine((value) => Object.keys(value).length > 0, "Provide at least one endpoint field");

function computeUptimePercent(successfulChecks, totalChecks) {
    if (!totalChecks || totalChecks <= 0) return null;
    return Number(((successfulChecks / totalChecks) * 100).toFixed(1));
}

function parsePositiveInt(raw, fallback, max) {
    if (raw === undefined || raw === "") return fallback;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1) return null;
    return max ? Math.min(parsed, max) : parsed;
}

router.get("/", async (req, res, next) => {
    try { res.json({ success: true, projects: await Project.find({ createdBy: req.user.id }).sort({ createdAt: -1 }).lean() }); } catch (error) { next(error); }
});

router.post("/", async (req, res, next) => {
    let createdProjectId = null;
    try {
        const parsed = projectInput.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ success: false, message: parsed.error.issues[0].message });
        const project = await Project.create({ ...parsed.data, createdBy: req.user.id });
        createdProjectId = project._id;
        const endpoint = await Endpoint.create({ project: project._id, path: "/", createdBy: req.user.id });
        res.status(201).json({ success: true, project, endpoint: serializeEndpoint(endpoint) });
    } catch (error) {
        if (createdProjectId) {
            try { await Project.deleteOne({ _id: createdProjectId, createdBy: req.user.id }); } catch { /* best-effort rollback */ }
        }
        next(error);
    }
});

router.get("/:projectId", async (req, res, next) => {
    try {
        const project = await Project.findOne({ _id: req.params.projectId, createdBy: req.user.id }).lean();
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });
        const endpoints = await Endpoint.find({ project: project._id, createdBy: req.user.id }).lean();
        return res.json({ success: true, project, endpoints: endpoints.map(serializeEndpoint) });
    } catch (error) { next(error); }
});

router.patch("/:projectId", async (req, res, next) => {
    try {
        const parsed = projectPatchInput.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ success: false, message: parsed.error.issues[0].message });
        const project = await Project.findOneAndUpdate({ _id: req.params.projectId, createdBy: req.user.id }, parsed.data, { new: true, runValidators: true });
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });
        return res.json({ success: true, project });
    } catch (error) { next(error); }
});

router.delete("/:projectId", async (req, res, next) => {
    try {
        const project = await Project.findOne({ _id: req.params.projectId, createdBy: req.user.id }).select("_id").lean();
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });
        const endpoints = await Endpoint.find({ project: project._id, createdBy: req.user.id }).select("_id").lean();
        const endpointIds = endpoints.map((endpoint) => endpoint._id);
        await CheckResult.deleteMany({ endpoint: { $in: endpointIds } });
        await Endpoint.deleteMany({ _id: { $in: endpointIds }, createdBy: req.user.id });
        await Project.deleteOne({ _id: project._id, createdBy: req.user.id });
        return res.json({ success: true, message: "Project and its monitoring data were deleted" });
    } catch (error) { next(error); }
});

router.get("/endpoints/:endpointId", async (req, res, next) => {
    try {
        const endpoint = await Endpoint.findOne({ _id: req.params.endpointId, createdBy: req.user.id }).lean();
        if (!endpoint) return res.status(404).json({ success: false, message: "Endpoint not found" });
        return res.json({ success: true, endpoint: serializeEndpoint(endpoint) });
    } catch (error) { next(error); }
});

router.patch("/endpoints/:endpointId", async (req, res, next) => {
    try {
        const parsed = endpointPatchInput.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ success: false, message: parsed.error.issues[0].message });

        const update = { ...parsed.data };
        if (parsed.data.headers !== undefined) {
            const existing = await Endpoint.findOne({ _id: req.params.endpointId, createdBy: req.user.id })
                .select("_id headers")
                .lean();
            if (!existing) return res.status(404).json({ success: false, message: "Endpoint not found" });

            const merged = mergeAndEncryptHeaders(parsed.data.headers, existing.headers);
            if (!merged.ok) {
                return res.status(merged.status || 400).json({ success: false, message: merged.message });
            }
            update.headers = merged.headers;
        }

        const endpoint = await Endpoint.findOneAndUpdate(
            { _id: req.params.endpointId, createdBy: req.user.id },
            update,
            { new: true, runValidators: true }
        );
        if (!endpoint) return res.status(404).json({ success: false, message: "Endpoint not found" });
        return res.json({ success: true, endpoint: serializeEndpoint(endpoint) });
    } catch (error) { next(error); }
});

router.delete("/endpoints/:endpointId", async (req, res, next) => {
    try {
        const endpoint = await Endpoint.findOneAndDelete({ _id: req.params.endpointId, createdBy: req.user.id });
        if (!endpoint) return res.status(404).json({ success: false, message: "Endpoint not found" });
        await CheckResult.deleteMany({ endpoint: endpoint._id });
        return res.json({ success: true, message: "Endpoint and its monitoring history were deleted" });
    } catch (error) { next(error); }
});

router.post("/:projectId/endpoints", async (req, res, next) => {
    try {
        const parsed = endpointInput.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ success: false, message: parsed.error.issues[0].message });
        if (parsed.data.headers && Object.values(parsed.data.headers).some((value) => value === MASKED_VALUE)) {
            return res.status(400).json({ success: false, message: "Header value cannot be the masked placeholder" });
        }

        const project = await Project.findOne({ _id: req.params.projectId, createdBy: req.user.id });
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });

        const headers = parsed.data.headers ? encryptHeadersMap(parsed.data.headers) : undefined;
        const endpoint = await Endpoint.create({
            ...parsed.data,
            ...(headers !== undefined ? { headers } : {}),
            project: project._id,
            createdBy: req.user.id,
        });
        res.status(201).json({ success: true, endpoint: serializeEndpoint(endpoint) });
    } catch (error) { next(error); }
});

function formatEndpointDisplayUrl(baseUrl, path) {
    try {
        return buildEndpointUrl(baseUrl, path).toString();
    } catch {
        const fallbackBase = (baseUrl || "").replace(/\/+$/, "");
        const fallbackPath = typeof path === "string" ? (path.startsWith("/") ? path : `/${path}`) : "";
        return fallbackBase ? `${fallbackBase}${fallbackPath}` : fallbackPath;
    }
}

router.get("/dashboard/summary", async (req, res, next) => {
    try {
        const projects = await Project.find({ createdBy: req.user.id })
            .select("_id name baseUrl expectedStatus active createdAt")
            .lean();
        const endpoints = await Endpoint.find({ createdBy: req.user.id }).lean();
        const endpointIds = endpoints.map((endpoint) => endpoint._id);

        const latestByEndpoint = new Map();
        const statsByEndpoint = new Map();
        let totalChecksAll = 0;
        let successfulChecksAll = 0;

        if (endpointIds.length > 0) {
            const [groupedLatest, groupedStats] = await Promise.all([
                CheckResult.aggregate([
                    { $match: { endpoint: { $in: endpointIds } } },
                    { $sort: { checkedAt: -1, _id: -1 } },
                    { $group: { _id: "$endpoint", latest: { $first: "$$ROOT" } } },
                ]),
                CheckResult.aggregate([
                    { $match: { endpoint: { $in: endpointIds } } },
                    {
                        $group: {
                            _id: "$endpoint",
                            totalChecks: { $sum: 1 },
                            successfulChecks: { $sum: { $cond: ["$success", 1, 0] } },
                        },
                    },
                ]),
            ]);

            for (const entry of groupedLatest) {
                if (entry?.latest) {
                    latestByEndpoint.set(String(entry._id), entry.latest);
                }
            }
            for (const entry of groupedStats) {
                if (typeof entry?.totalChecks === "number" && entry.totalChecks > 0) {
                    const successful = typeof entry.successfulChecks === "number" ? entry.successfulChecks : 0;
                    statsByEndpoint.set(String(entry._id), {
                        totalChecks: entry.totalChecks,
                        successfulChecks: successful,
                        uptimePercent: computeUptimePercent(successful, entry.totalChecks),
                    });
                    totalChecksAll += entry.totalChecks;
                    successfulChecksAll += successful;
                }
            }
        }

        const projectsById = new Map(projects.map((project) => [String(project._id), project]));
        const items = endpoints.map((endpoint) => {
            const safeEndpoint = serializeEndpoint(endpoint);
            const project = projectsById.get(String(endpoint.project));
            const latest = latestByEndpoint.get(String(endpoint._id));
            const stats = statsByEndpoint.get(String(endpoint._id));
            return {
                ...safeEndpoint,
                projectName: project?.name || "Unknown",
                url: formatEndpointDisplayUrl(project?.baseUrl, endpoint.path),
                latest,
                totalChecks: stats?.totalChecks ?? 0,
                uptimePercent: stats ? stats.uptimePercent : null,
            };
        });

        const latest = [...latestByEndpoint.values()];
        res.json({
            success: true,
            summary: {
                projects: projects.length,
                endpoints: endpoints.length,
                up: items.filter((item) => item.latest?.success).length,
                down: items.filter((item) => item.latest && !item.latest.success).length,
                anomalies: latest.filter((item) => item.anomaly).length,
                issues: items.filter((item) => item.latest && (!item.latest.success || item.latest.anomaly)).length,
                averageLatencyMs: latest.length
                    ? Math.round(latest.reduce((sum, item) => sum + item.latency, 0) / latest.length)
                    : 0,
                uptimePercent: computeUptimePercent(successfulChecksAll, totalChecksAll),
                totalChecks: totalChecksAll,
            },
            projects,
            endpoints: items,
        });
    } catch (error) { next(error); }
});

router.get("/dashboard/history", async (req, res, next) => {
    try {
        const query = req.query || {};
        const page = parsePositiveInt(query.page, 1);
        const limit = parsePositiveInt(query.limit, 100, 100);
        if (page === null || limit === null) {
            return res.status(400).json({ success: false, message: "Invalid pagination parameters" });
        }

        const statusFilter = query.status ? String(query.status) : "all";
        if (!["all", "up", "down", "anomaly"].includes(statusFilter)) {
            return res.status(400).json({ success: false, message: "Invalid status filter" });
        }

        const endpointQuery = { createdBy: req.user.id };
        if (query.projectId) {
            const projectId = String(query.projectId);
            if (!mongoose.Types.ObjectId.isValid(projectId)) {
                return res.status(400).json({ success: false, message: "Invalid project id" });
            }
            endpointQuery.project = projectId;
        }

        const owned = await Endpoint.find(endpointQuery).select("_id").lean();
        const endpointIds = owned.map((endpoint) => endpoint._id);

        if (!endpointIds.length) {
            return res.json({
                success: true,
                results: [],
                pagination: { page, limit, total: 0, totalPages: 1 },
            });
        }

        const filter = { endpoint: { $in: endpointIds } };
        if (statusFilter === "up") filter.success = true;
        else if (statusFilter === "down") filter.success = false;
        else if (statusFilter === "anomaly") filter.anomaly = true;

        const skip = (page - 1) * limit;
        const [results, total] = await Promise.all([
            CheckResult.find(filter).sort({ checkedAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
            CheckResult.countDocuments(filter),
        ]);

        res.json({
            success: true,
            results,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.max(1, Math.ceil(total / limit)),
            },
        });
    } catch (error) { next(error); }
});

module.exports = router;
