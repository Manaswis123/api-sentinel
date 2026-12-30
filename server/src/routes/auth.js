const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { z } = require("zod");
const User = require("../models/userModel");

const router = express.Router();
const credentials = z.object({ email: z.string().email().max(254), password: z.string().min(8).max(128) });

function tokenFor(user) {
    return jwt.sign({ userId: user._id.toString(), email: user.email }, process.env.JWT_SECRET, { expiresIn: "7d" });
}

router.post("/register", async (req, res, next) => {
    try {
        const parsed = credentials.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ success: false, message: "Enter a valid email and a password of at least 8 characters" });
        const email = parsed.data.email.trim().toLowerCase();
        if (await User.exists({ email })) return res.status(409).json({ success: false, message: "An account with this email already exists" });
        const user = await User.create({ email, passwordHash: await bcrypt.hash(parsed.data.password, 12) });
        return res.status(201).json({ success: true, token: tokenFor(user), user: { id: user._id, email: user.email } });
    } catch (error) {
        if (error.code === 11000) return res.status(409).json({ success: false, message: "An account with this email already exists" });
        next(error);
    }
});

router.post("/login", async (req, res, next) => {
    try {
        const parsed = credentials.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ success: false, message: "Enter a valid email and password" });
        const user = await User.findOne({ email: parsed.data.email.trim().toLowerCase() });
        if (!user || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) return res.status(401).json({ success: false, message: "Email or password is incorrect" });
        return res.json({ success: true, token: tokenFor(user), user: { id: user._id, email: user.email } });
    } catch (error) { next(error); }
});

module.exports = router;
