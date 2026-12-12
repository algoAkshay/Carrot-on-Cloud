import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import rateLimit from "express-rate-limit";
import {queryContestResults} from "./db/db.js";

export function createApp({ queryResults = queryContestResults } = {}) {
    const app = express();
    app.disable("x-powered-by");
    // Caddy sits in front of Express and forwards client IPs via X-Forwarded-For; without trusting 1 proxy hop, all users share Caddy's IP and one rate-limit bucket.
    app.set("trust proxy", 1);
    app.use(cors({ origin: "https://codeforces.com" }));
    app.use(express.json({ limit: "50kb" }));

    const parsedWindowMs = Number(process.env.RATE_LIMIT_WINDOW_MS);
    const parsedRateLimitMax = Number(process.env.RATE_LIMIT_MAX);

    const contestLimiter = rateLimit({
        windowMs: Number.isFinite(parsedWindowMs) && parsedWindowMs > 0 ? parsedWindowMs : 60000,
        limit: Number.isFinite(parsedRateLimitMax) && parsedRateLimitMax > 0 ? parsedRateLimitMax : 60
    });

    app.get("/", (req, res) => {
        res.status(200).json({
            status: "ok",
            message: "Server is working"
        });
    });

    app.post("/contest", contestLimiter, async (req, res) => {

        console.log("Request Received");

        try {
            if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
                return res.status(400).json({ error: "Request body must be a JSON object" });
            }

            let { contestId, userList } = req.body;
            contestId = Number(contestId);

            if (!Number.isInteger(contestId) || contestId <= 0 || !Array.isArray(userList) || userList.length > 200) {
                return res.status(400).json({ error: "Invalid contestId or userList" });
            }

            userList = userList
                .map(u => String(u).trim())
                .filter(Boolean);

            const result = await queryResults(contestId, userList);
            res.status(result.status).json(result.body);
        } catch (error) {
            console.log("FULL ERROR:", error);
            res.status(500).json({ error: "Internal server error" });
        }

        console.log("Response Sent!!!!!");
    });

    return app;
}

const app = createApp();
export default app;

const currentFile = fs.realpathSync(fileURLToPath(import.meta.url));
const entryFile = process.argv[1] ? fs.realpathSync(path.resolve(process.argv[1])) : "";
const isEntrypoint = process.platform === "win32"
    ? entryFile.toLowerCase() === currentFile.toLowerCase()
    : entryFile === currentFile;

if (isEntrypoint) {
    const port = Number(process.env.PORT) || 3000;
    app.listen(port, () => {
        console.log(`Server listening on port ${port}`);
    });
}
