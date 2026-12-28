import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function resolveRiffyFile(fileName) {
    try {
        return require.resolve(`riffy/build/structures/${fileName}`);
    } catch {
        return null;
    }
}

function patchPlayerEvent() {
    const playerPath = resolveRiffyFile('Player.js');
    if (!playerPath) {
        console.warn('[postinstall] Riffy Player.js was not found; skipping the compatibility patch.');
        return;
    }

    const source = readFileSync(playerPath, 'utf8');
    const eventCase = '            case "WebSocketClosedEvent":\n                this.socketClosed(player, payload);\n                break;\n';
    const patchedCase = eventCase + '\n            // SponsorBlock plugin event; Riffy does not expose a handler for it.\n            case "SegmentsLoaded":\n                break;\n';

    if (source.includes('case "SegmentsLoaded":')) {
        console.log('[postinstall] Riffy already handles SegmentsLoaded; no patch needed.');
    } else if (source.includes(eventCase)) {
        writeFileSync(playerPath, source.replace(eventCase, patchedCase), 'utf8');
        console.log('[postinstall] Patched Riffy to safely ignore the optional SegmentsLoaded plugin event.');
    } else {
        throw new Error('[postinstall] Could not safely patch Riffy: expected Player.handleEvent() code was not found.');
    }
}

function patchRestErrorDetails() {
    const restPath = resolveRiffyFile('Rest.js');
    if (!restPath) {
        console.warn('[postinstall] Riffy Rest.js was not found; skipping detailed REST error patch.');
        return;
    }

    const source = readFileSync(restPath, 'utf8');
    const original = 'throw new Error(`There was an Error while Making Node Request (likely caused by Network Issue): ${method} ${this.url}${endpoint}`, { cause: e });';
    const patched = 'throw new Error(`There was an Error while Making Node Request (likely caused by Network Issue): ${method} ${this.url}${endpoint}; cause: ${e?.message || e}; code: ${e?.code || e?.cause?.code || "unknown"}`, { cause: e });';

    if (source.includes(patched)) {
        console.log('[postinstall] Riffy REST errors already include underlying network details.');
    } else if (source.includes(original)) {
        writeFileSync(restPath, source.replace(original, patched), 'utf8');
        console.log('[postinstall] Patched Riffy REST errors to include the underlying network message and code.');
    } else {
        throw new Error('[postinstall] Could not safely patch Riffy: expected Rest.makeRequest() error handler was not found.');
    }
}

patchPlayerEvent();
patchRestErrorDetails();
