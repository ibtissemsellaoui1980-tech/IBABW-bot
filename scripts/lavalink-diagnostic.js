import WebSocket from "ws";
import lavalinkConfig from "../src/config/music/lavalink.js";

const CLIENT_ID = process.env.DISCORD_CLIENT_ID || process.env.CLIENT_ID || "1571570653272871023";
const CLIENT_NAME = "Riffy/1.0.12";
const TIMEOUT_MS = 12000;

function safeError(error) {
    return error?.code || error?.message || "Unknown error";
}

function testWebSocket(node) {
    return new Promise(resolve => {
        const protocol = node.secure ? "wss" : "ws";
        const url = `${protocol}://${node.host}:${node.port}/v4/websocket`;
        let settled = false;
        let opened = false;
        let receivedReady = false;
        let timer;
        let socket;

        const finish = result => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };

        try {
            socket = new WebSocket(url, {
                headers: {
                    Authorization: String(node.password || ""),
                    "User-Id": CLIENT_ID,
                    "Client-Name": CLIENT_NAME
                },
                handshakeTimeout: TIMEOUT_MS,
                rejectUnauthorized: true
            });
        } catch (error) {
            finish(`CONSTRUCTION ERROR: ${safeError(error)}`);
            return;
        }

        timer = setTimeout(() => {
            const state = receivedReady
                ? "READY received; connection stayed open until timeout"
                : opened
                    ? "WebSocket opened, but Lavalink READY was never received"
                    : "WebSocket handshake timed out";
            socket.terminate();
            finish(state);
        }, TIMEOUT_MS);

        socket.on("open", () => {
            opened = true;
            console.log("  WebSocket: OPEN");
        });

        socket.on("message", data => {
            const raw = data.toString();
            let payload;

            try {
                payload = JSON.parse(raw);
            } catch {
                console.log("  Server message: non-JSON payload");
                return;
            }

            if (payload.op === "ready") {
                receivedReady = true;
                console.log(`  Lavalink READY: sessionId received; resumed=${Boolean(payload.resumed)}`);
                finish("PASS: WebSocket opened and Lavalink READY received");
                socket.close(1000, "Diagnostic complete");
                return;
            }

            if (payload.op === "stats") {
                console.log("  Lavalink STATS received");
            } else {
                console.log(`  Lavalink message: op=${String(payload.op || "unknown")}`);
            }
        });

        socket.once("unexpected-response", (_request, response) => {
            const status = response.statusCode || "unknown";
            const message = response.statusMessage || "";
            finish(`HTTP REJECTED: ${status} ${message}`.trim());
            response.resume();
            socket.terminate();
        });

        socket.on("error", error => {
            if (!settled) finish(`WEBSOCKET ERROR: ${safeError(error)}`);
        });

        socket.on("close", (code, reason) => {
            if (!settled) {
                finish(`CLOSED: code=${code}, reason=${reason.toString() || "(empty)"}; opened=${opened}; ready=${receivedReady}`);
            }
        });
    });
}

async function run() {
    console.log("Lavalink protocol diagnostic (Riffy 1.0.12 handshake)");
    console.log(`Client ID: ${CLIENT_ID}`);
    console.log("Passwords are never printed. Waiting for Lavalink READY, not just HTTP 101.\n");

    for (const node of lavalinkConfig.nodes) {
        console.log(`=== ${node.name || node.host} ===`);
        console.log(`Endpoint: ${node.secure ? "wss" : "ws"}://${node.host}:${node.port}/v4/websocket`);
        console.log("Result:", await testWebSocket(node));
        console.log("");
    }
}

run().catch(error => {
    console.error("Diagnostic failed:", safeError(error));
    process.exitCode = 1;
});
