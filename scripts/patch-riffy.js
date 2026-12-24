import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let playerPath;

try {
    playerPath = require.resolve('riffy/build/structures/Player.js');
} catch {
    console.warn('[postinstall] Riffy Player.js was not found; skipping the compatibility patch.');
    process.exit(0);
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
