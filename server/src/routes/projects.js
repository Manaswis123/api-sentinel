const express = require("express");
const mongoose = require("mongoose");
const { z } = require("zod");
const Project = require("../models/projectModel");
const Endpoint = require("../models/endpointModel");
const CheckResult = require("../models/checkResultModel");
const { protect } = require("../middleware/auth");

const router = express.Router();
router.use(protect);
router.param("projectId", (req, res, next, id) => mongoose.Types.ObjectId.isValid(id) ? next() : res.status(400).json({ success: false, message: "Invalid project id" }));
router.param("endpointId", (req, res, next, id) => mongoose.Types.ObjectId.isValid(id) ? next() : res.status(400).json({ success: false, message: "Invalid endpoint id" }));
const projectInput = z.object({ name: z.string().trim().min(1).max(100), description: z.string().max(500).optional(), baseUrl: z.string().url().refine((value) => ["http:", "https:"].includes(new URL(value).protocol), "Use an HTTP or HTTPS URL"), expectedStatus: z.number().int().min(100).max(599).optional(), active: z.boolean().optional() });
const endpointInput = z.object({ path: z.string().trim().min(1).max(500), method: z.enum(["GET", "POST", "PUT", "DELETE"]).default("GET"), headers: z.record(z.string(), z.string()).optional() });
const projectPatchInput = projectInput.partial().refine((value) => Object.keys(value).length > 0, "Provide at least one project field");
const endpointPatchInput = endpointInput.partial().refine((value) => Object.keys(value).length > 0, "Provide at least one endpoint field");

router.get("/", async (req, res, next) => {
    try { res.json({ success: true, projects: await Project.find({ createdBy: req.user.id }).sort({ createdAt: -1 }).lean() }); } catch (error) { next(error); }
});

router.post("/", async (req, res, next) => {
    try {
        const parsed = projectInput.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ success: false, message: parsed.error.issues[0].message });
        const project = await Project.create({ ...parsed.data, createdBy: req.user.id });
        const endpoint = await Endpoint.create({ project: project._id, path: "/", createdBy: req.user.id });
        res.status(201).json({ success: true, project, endpoint });
    } catch (error) { next(error); }
});

router.get("/:projectId", async (req, res, next) => {
    try {
        const project = await Project.findOne({ _id: req.params.projectId, createdBy: req.user.id }).lean();
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });
        const endpoints = await Endpoint.find({ project: project._id, createdBy: req.user.id }).lean();
        return res.json({ success: true, project, endpoints });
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
        return res.json({ success: true, endpoint });
    } catch (error) { next(error); }
});

router.patch("/endpoints/:endpointId", async (req, res, next) => {
    try {
        const parsed = endpointPatchInput.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ success: false, message: parsed.error.issues[0].message });
        const endpoint = await Endpoint.findOneAndUpdate({ _id: req.params.endpointId, createdBy: req.user.id }, parsed.data, { new: true, runValidators: true });
        if (!endpoint) return res.status(404).json({ success: false, message: "Endpoint not found" });
        return res.json({ success: true, endpoint });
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
        const project = await Project.findOne({ _id: req.params.projectId, createdBy: req.user.id });
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });
        const endpoint = await Endpoint.create({ ...parsed.data, project: project._id, createdBy: req.user.id });
        res.status(201).json({ success: true, endpoint });
    } catch (error) { next(error); }
});

router.get("/dashboard/summary", async (req, res, next) => {
    try {
        const projects = await Project.find({ createdBy: req.user.id }).select("_id name baseUrl expectedStatus active createdAt").lean();
        const endpoints = await Endpoint.find({ createdBy: req.user.id }).lean();
        const endpointIds = endpoints.map((endpoint) => endpoint._id);
        const results = await CheckResult.find({ endpoint: { $in: endpointIds } }).sort({ checkedAt: -1 }).limit(Math.max(100, endpointIds.length * 2)).lean();
        const latestByEndpoint = new Map();
        for (const result of results) if (!latestByEndpoint.has(String(result.endpoint))) latestByEndpoint.set(String(result.endpoint), result);
        const items = endpoints.map((endpoint) => {
            const project = projects.find((item) => String(item._id) === String(endpoint.project));
            const latest = latestByEndpoint.get(String(endpoint._id));
            const baseUrl = (project?.baseUrl || "http://localhost").replace(/\/+$/, "");
            return { ...endpoint, projectName: project?.name || "Unknown", url: new URL(endpoint.path.replace(/^\/+/, ""), `${baseUrl}/`).toString(), latest };
        });
        const latest = [...latestByEndpoint.values()];
        res.json({ success: true, summary: { projects: projects.length, endpoints: endpoints.length, up: items.filter((item) => item.latest?.success).length, down: items.filter((item) => item.latest && !item.latest.success).length, anomalies: latest.filter((item) => item.anomaly).length, averageLatencyMs: latest.length ? Math.round(latest.reduce((sum, item) => sum + item.latency, 0) / latest.length) : 0 }, projects, endpoints: items });
    } catch (error) { next(error); }
});

router.get("/dashboard/history", async (req, res, next) => {
    try {
        const owned = await Endpoint.find({ createdBy: req.user.id }).select("_id").lean();
        const results = await CheckResult.find({ endpoint: { $in: owned.map((endpoint) => endpoint._id) } }).sort({ checkedAt: -1 }).limit(100).lean();
        res.json({ success: true, results });
    } catch (error) { next(error); }
});

module.exports = router;
