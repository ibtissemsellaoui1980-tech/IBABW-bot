import { createRequire } from 'module';
import { GatewayDispatchEvents } from 'discord.js';
import { logger } from '../../utils/logger.js';
import lavalinkConfig from '../../config/music/lavalink.js';
import { setupPlayerHandler } from './playerHandler.js';
import { startLavalinkDiagnostics } from './lavalinkDiagnostics.js';

const require = createRequire(import.meta.url);
const { Riffy } = require('riffy');

export function initializeMusic(client) {
    if (!lavalinkConfig.nodes?.length) {
        logger.error('No Lavalink nodes configured. Add lavalink/nodes.json, set LAVALINK_NODES, or set LAVALINK_HOST in your environment.');
        return;
    }

    client.riffy = new Riffy(client, lavalinkConfig.nodes, {
        send: (payload) => {
            const guildId = payload.d?.guild_id;
            if (!guildId) {
                return;
            }

            const guild = client.guilds.cache.get(guildId);
            if (guild?.shard) {
                guild.shard.send(payload);
                return;
            }

            const shardCount = client.ws.shards.size || 1;
            const shardId = Number((BigInt(guildId) >> 22n) % BigInt(shardCount));
            client.ws.shards.get(shardId)?.send(payload);
        },
        defaultSearchPlatform: lavalinkConfig.defaultSearchPlatform,
        restVersion: lavalinkConfig.restVersion,
        bypassChecks: {
            nodeFetchInfo: true,
        },
    });

    setupPlayerHandler(client);
    startLavalinkDiagnostics(client);

    // Riffy needs the Discord client ID after the gateway is ready to manage voice connections.
    client.once('ready', () => {
        initRiffyAfterReady(client);
    });

    client.on('raw', (packet) => {
        if (
            ![
                GatewayDispatchEvents.VoiceStateUpdate,
                GatewayDispatchEvents.VoiceServerUpdate,
            ].includes(packet.t)
        ) {
            return;
        }
        client.riffy.updateVoiceState(packet);
    });

    // Surface the underlying Riffy WebSocket lifecycle. nodeError alone only
    // reports the final retry exhaustion and hides the first useful failure.
    client.riffy.on('debug', (message) => {
        const detail = String(message || '');
        if (
            detail.includes('Connecting to the Node')
            || detail.includes('Websocket connection established')
            || detail.includes('Websocket Error')
            || detail.includes('Connection with Lavalink closed')
            || detail.includes('Failed to fetch info on open')
            || detail.includes('Ready (Ready Payload received)')
        ) {
            logger.info(`[Riffy] ${detail}`);
        }
    });

    client.riffy.on('nodeConnect', (node) => {
        logger.info(`Lavalink node "${node.name}" connected (${node.host}:${node.port}, secure=${node.secure}).`);
    });

    client.riffy.on('nodeDisconnect', (node, reason) => {
        const details = reason && typeof reason === 'object'
            ? JSON.stringify(reason)
            : String(reason ?? 'No disconnect reason supplied by Riffy');
        logger.warn(`Lavalink node "${node.name}" disconnected (${node.host}:${node.port}). Reason: ${details}`);
    });

    client.riffy.on('nodeError', (source, error) => {
        // Riffy 1.0.12 also emits nodeError for unknown Player events,
        // passing the Player instead of the Node as the first argument.
        const node = source?.node ?? source;
        const location = source?.guildId
            ? `Player event in guild ${source.guildId}`
            : `Lavalink node "${node?.name || 'unknown'}"`;
        const endpoint = node?.host && node?.port
            ? ` (${node.host}:${node.port})`
            : '';
        logger.error(`${location}${endpoint}: ${error?.stack || error?.message || String(error)}`);
    });

    client.riffy.on('playerError', (player, error) => {
        logger.error(`Music player error in guild ${player.guildId}:`, error);
    });

    logger.info(`Music initialized with ${lavalinkConfig.nodes.length} Lavalink node(s).`);
}

export function initRiffyAfterReady(client) {
    if (client.riffy && client.user?.id) {
        client.riffy.init(client.user.id);
        logger.info('Riffy voice connection manager initialized.');
    }
}
