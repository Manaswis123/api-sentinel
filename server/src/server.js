const express = require("express");
const mongoose = require("mongoose");
const dotenv = require("dotenv");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const { rateLimit } = require("express-rate-limit");
const authRoutes = require("./routes/auth");
const projectRoutes = require("./routes/projects");
const checkRoutes = require("./routes/checks");
const { startMonitor, stopMonitor } = require("./services/monitor");

dotenv.config();

function normalizeOrigin(value) {
    return String(value || "").trim().replace(/\/+$/, "");
}

function parseAllowedOrigins(rawClientUrl) {
    const source = rawClientUrl || "http://localhost:5173";
    return source
        .split(",")
        .map(normalizeOrigin)
        .filter(Boolean);
}

function isOriginAllowed(origin, allowedOrigins) {
    if (!origin) return true;
    return allowedOrigins.includes(normalizeOrigin(origin));
}

const allowedOrigins = parseAllowedOrigins(process.env.CLIENT_URL);
const app = express();

// Trust a single reverse proxy hop (Render) so rate limiting uses the real client IP
app.set("trust proxy", 1);

// Security and middleware
app.use(helmet());
app.use(cors({
    origin(origin, callback) {
        if (isOriginAllowed(origin, allowedOrigins)) {
            return callback(null, true);
        }
        const err = new Error("Not allowed by CORS");
        err.status = 403;
        return callback(err);
    }
}));
app.use(express.json({ limit: "10kb" }));
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));

// Strict limiter for authentication routes to deter brute-force attempts
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many authentication attempts. Try again later."
    }
});

// General API limiter sized to accommodate active dashboard polling
const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: (req) => req.path === "/health" || req.path === "/auth" || req.path.startsWith("/auth/"),
    message: {
        success: false,
        message: "Too many requests. Try again later."
    }
});

app.use("/api", apiLimiter);
app.use("/api/auth", authLimiter, authRoutes);
app.use("/api/projects", projectRoutes);
app.use("/api/checks", checkRoutes);

// Root endpoint
app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "Welcome to API Sentinel",
        version: "1.0.0"
    });
});

// Health check endpoint (returns 503 when MongoDB is disconnected so Render detects unhealthy state)
app.get("/api/health", (req, res) => {
    const dbConnected = mongoose.connection.readyState === 1;
    res.status(dbConnected ? 200 : 503).json({
        success: dbConnected,
        application: "API Sentinel",
        server: "running",
        database: dbConnected ? "connected" : "disconnected",
        timestamp: new Date().toISOString()
    });
});

// Handle unknown routes
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "API endpoint not found"
    });
});

// Global error handler
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) console.error(err.stack);
    return res.status(status).json({
        success: false,
        message: status === 500 ? "Internal server error" : err.message
    });
});

// Database and server startup
const PORT = process.env.PORT || 5000;

function registerShutdownHandlers(server) {
    let shuttingDown = false;

    const shutdown = (signal) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`Received ${signal}; shutting down gracefully...`);
        stopMonitor();

        const forceTimer = setTimeout(() => {
            console.error("Graceful shutdown timed out; forcing exit");
            process.exit(1);
        }, 10_000);
        forceTimer.unref?.();

        server.close(async (closeError) => {
            if (closeError) console.error("HTTP server close error:", closeError.message);
            try {
                await mongoose.connection.close();
            } catch (dbError) {
                console.error("MongoDB close error:", dbError.message);
            }
            clearTimeout(forceTimer);
            process.exit(closeError ? 1 : 0);
        });
    };

    process.once("SIGTERM", () => shutdown("SIGTERM"));
    process.once("SIGINT", () => shutdown("SIGINT"));
}

async function startServer() {
    try {
        if (!process.env.MONGODB_URI) {
            throw new Error("MONGODB_URI is missing from .env");
        }
        if (!process.env.JWT_SECRET) {
            throw new Error("JWT_SECRET is missing from .env");
        }

        await mongoose.connect(process.env.MONGODB_URI, { dbName: "api_sentinel" });
        console.log("MongoDB connected successfully");

        const server = app.listen(PORT, "0.0.0.0", () => {
            console.log(`API Sentinel running on port ${PORT}`);
            startMonitor();
        });
        registerShutdownHandlers(server);
        return server;
    } catch (error) {
        console.error("Server startup failed:", error.message);
        process.exit(1);
    }
}

if (require.main === module) {
    startServer();
}

module.exports = { app, startServer, parseAllowedOrigins, isOriginAllowed, normalizeOrigin };
