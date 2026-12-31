const express = require("express");
const mongoose = require("mongoose");
const { protect } = require("../middleware/auth");
const { runProjectChecks } = require("../services/manualChecks");

const router = express.Router();
router.use(protect);

router.post("/run/:projectId", async (req, res, next) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.projectId)) {
        return res.status(400).json({ success: false, message: "Invalid project id" });
    }

    try {
        const result = await runProjectChecks(req.params.projectId, req.user.id);
        if (!result.found) return res.status(404).json({ success: false, message: "Project not found" });
        return res.json({ success: true, projectId: req.params.projectId, checks: result.checks });
    } catch (error) {
        return next(error);
    }
});

module.exports = router;
