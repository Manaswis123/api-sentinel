
const express = require("express");
const mongoose = require("mongoose");
const dotenv = require("dotenv");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const rateLimit = require("express-rate-limit");
const authRoutes = require("./routes/auth");
const projectRoutes = require("./routes/projects");
const { startMonitor } = require("./services/monitor");

dotenv.config();

const app = express();

// Security and middleware
app.use(helmet());
app.use(cors({
    origin: process.env.CLIENT_URL || "http://localhost:5173"
}));
app.use(express.json({ limit: "10kb" }));
app.use(morgan("dev"));

// Rate limiting
const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many requests. Try again later."
    }
});

app.use("/api", limiter);
app.use("/api/auth", authRoutes);
app.use("/api/projects", projectRoutes);

// Root endpoint
app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "Welcome to API Sentinel",
        version: "1.0.0"
    });
});

// Health check endpoint
app.get("/api/health", (req, res) => {
    res.status(200).json({
        success: true,
        application: "API Sentinel",
        server: "running",
        database: mongoose.connection.readyState === 1
            ? "connected"
            : "disconnected",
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
    console.error(err.stack);

    res.status(500).json({
        success: false,
        message: "Internal server error"
    });
});

// Database and server startup
const PORT = process.env.PORT || 5000;

async function startServer() {
    try {
        if (!process.env.MONGODB_URI) {
            throw new Error("MONGODB_URI is missing from .env");
        }

        await mongoose.connect(process.env.MONGODB_URI, { dbName: "api_sentinel" });

        console.log("MongoDB connected successfully");
        if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is missing from .env");

        app.listen(PORT, () => {
            console.log(`API Sentinel running on port ${PORT}`);
            startMonitor();
        });
    } catch (error) {
        console.error("Server startup failed:", error.message);
        process.exit(1);
    }
}

startServer();
