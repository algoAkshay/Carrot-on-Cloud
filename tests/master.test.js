import test, { after } from "node:test";
import assert from "node:assert/strict";

import { createApp } from "../backend/master.js";
import pool from "../backend/db/mysql.js";
import redis from "../backend/db/redis.js";

async function startTestServer(app) {
    return new Promise((resolve, reject) => {
        const server = app.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            resolve({
                server,
                baseUrl: `http://127.0.0.1:${addr.port}`
            });
        });
        server.on("error", reject);
    });
}

after(async () => {
    if (redis.isOpen) {
        await redis.quit().catch(() => redis.disconnect());
    }
    await pool.end().catch(() => {});
});

test("POST /contest returns 400 with clear message when req.body is missing or not a JSON object", async () => {
    let queryCalled = false;
    const app = createApp({
        queryResults: async () => {
            queryCalled = true;
            return { status: 200, body: [] };
        }
    });

    const { server, baseUrl } = await startTestServer(app);
    try {
        // 1. Missing body (no Content-Type, no body)
        const emptyRes = await fetch(`${baseUrl}/contest`, { method: "POST" });
        assert.equal(emptyRes.status, 400);
        assert.equal(emptyRes.headers.get("x-powered-by"), null);
        assert.deepEqual(await emptyRes.json(), {
            error: "Request body must be a JSON object"
        });

        // 2. Non-JSON Content-Type -> req.body is undefined
        const textRes = await fetch(`${baseUrl}/contest`, {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: "contestId=2000"
        });
        assert.equal(textRes.status, 400);
        assert.deepEqual(await textRes.json(), {
            error: "Request body must be a JSON object"
        });

        // 3. JSON array instead of object
        const arrayRes = await fetch(`${baseUrl}/contest`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify([2000, "tourist"])
        });
        assert.equal(arrayRes.status, 400);
        assert.deepEqual(await arrayRes.json(), {
            error: "Request body must be a JSON object"
        });

        assert.equal(queryCalled, false);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
