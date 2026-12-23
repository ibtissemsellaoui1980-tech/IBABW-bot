import WebSocket from "ws";
import lavalinkConfig from "../src/config/music/lavalink.js";

const CLIENT_ID = process.env.DISCORD_CLIENT_ID || process.env.CLIENT_ID || "1571570653272871023";
const CLIENT_NAME = "IBABW-Lavalink-Diagnostic/1.0";
const TIMEOUT_MS = 10000;

function safeError(error) {
    return error?.code || error?.message || "Unknown error";
}

function testWebSocket(node) {
    return new Promise(resolve => {
        const protocol = node.secure ? "wss" : "ws";
        const url = `${protocol}://${node.host}:${node.port}/v4/websocket`;
        let settled = false;
        let timer;

        const finish = result => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };

        let socket;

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
            socket.terminate();
            finish("WEBSOCKET TIMEOUT");
        }, TIMEOUT_MS + 1000);

        socket.once("open", () => {
            finish("WEBSOCKET CONNECTED (authenticated handshake accepted)");
            socket.close(1000, "Diagnostic complete");
        });

        socket.once("unexpected-response", (_request, response) => {
            const status = response.statusCode || "unknown";
            const message = response.statusMessage || "";
            finish(`HTTP REJECTED: ${status} ${message}`.trim());
            response.resume();
            socket.terminate();
        });

        socket.once("error", error => {
            finish(`WEBSOCKET ERROR: ${safeError(error)}`);
        });

        socket.once("close", (code, reason) => {
            if (!settled) {
                finish(`CLOSED BEFORE OPEN: code=${code}, reason=${reason.toString() || "(empty)"}`);
            }
        });
    });
}

async function run() {
    console.log("Lavalink WebSocket handshake diagnostic");
    console.log(`Client ID: ${CLIENT_ID}`);
    console.log("Passwords are never printed.\n");

    for (const node of lavalinkConfig.nodes) {
        console.log(`=== ${node.name || node.host} ===`);
        console.log(`Endpoint: ${node.secure ? "wss" : "ws"}://${node.host}:${node.port}/v4/websocket`);
        console.log("WebSocket:", await testWebSocket(node));
        console.log("");
    }
}

run().catch(error => {
    console.error("Diagnostic failed:", safeError(error));
    process.exitCode = 1;
});
