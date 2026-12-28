import { createRequire } from 'module';
import { GatewayDispatchEvents } from 'discord.js';
import { logger } from '../../utils/logger.js';
import lavalinkConfig from '../../config/music/lavalink.js';
import { setupPlayerHandler } from './playerHandler.js';
import { startLavalinkDiagnostics } from './lavalinkDiagnostics.js';

const require = createRequire(import.meta.url);
const { Riffy } = require('riffy');

const NODE_RETRY_TIMEOUT_MS = 10_000;
const NODE_RETRY_ATTEMPTS = 6;
const NODE_RESTART_COOLDOWN_MS = 60_000;

function formatError(error) {
    if (!error) {
        return 'unknown';
    }

    if (typeof error === 'object' && !(error instanceof Error)) {
        try {
            return JSON.stringify(error);
        } catch {
            return String(error);
        }
    }

    const details = {
        name: error.name,
        message: error.message || String(error),
        code: error.code,
        cause: error.cause?.message,
        causeCode: error.cause?.code,
    };

    return JSON.stringify(
        Object.fromEntries(
            Object.entries(details).filter(([, value]) => value !== undefined)
        )
    );
}

function setupNodeRecovery(client) {
    const configuredNodes = new Map(
        lavalinkConfig.nodes.map((node) => [node.name || node.host, node])
    );
    const retryTimers = new Map();

    client.riffy.on('nodeDestroy', (node) => {
        const nodeName = node?.name || node?.host;
        const nodeConfig = configuredNodes.get(nodeName);

        if (!nodeName || !nodeConfig || retryTimers.has(nodeName)) {
            return;
        }

        logger.warn(
            `[Lavalink Recovery] Node "${nodeName}" was removed after exhausting its reconnect attempts. Retrying in ${NODE_RESTART_COOLDOWN_MS / 1000}s.`
        );

        const timer = setTimeout(() => {
            retryTimers.delete(nodeName);

            if (!client.riffy || client.riffy.nodeMap.has(nodeName)) {
                return;
            }

            try {
                client.riffy.createNode(nodeConfig);
                logger.info(`[Lavalink Recovery] Recreated connection for node "${nodeName}".`);
            } catch (error) {
                logger.error(
                    `[Lavalink Recovery] Failed to recreate node "${nodeName}": ${formatError(error)}`
                );
            }
        }, NODE_RESTART_COOLDOWN_MS);

        timer.unref?.();
        retryTimers.set(nodeName, timer);
    });
}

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
        reconnectTimeout: NODE_RETRY_TIMEOUT_MS,
        reconnectTries: NODE_RETRY_ATTEMPTS,
        migrateOnDisconnect: true,
        migrateOnFailure: true,
        bypassChecks: {
            nodeFetchInfo: true,
        },
    });

    setupPlayerHandler(client);
    startLavalinkDiagnostics(client);
    setupNodeRecovery(client);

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

    client.riffy.on('nodeReconnect', (node) => {
        logger.warn(`[Lavalink Recovery] Reconnecting to "${node.name}" (${node.host}:${node.port}).`);
    });

    client.riffy.on('nodeDisconnect', (node, reason) => {
        logger.warn(
            `Lavalink node "${node.name}" disconnected (${node.host}:${node.port}). Reason: ${formatError(reason)}`
        );
    });

    client.riffy.on('nodeMigrated', (node, migratedPlayers = []) => {
        logger.warn(
            `[Lavalink Recovery] Migrated ${migratedPlayers.length} player(s) away from failed node "${node?.name || 'unknown'}".`
        );
    });

    client.riffy.on('nodeMigrationFailed', (node, error) => {
        logger.error(
            `[Lavalink Recovery] Node migration failed for "${node?.name || 'unknown'}": ${formatError(error)}`
        );
    });

    client.riffy.on('playerMigrated', (player, oldNode, newNode) => {
        logger.info(
            `[Lavalink Recovery] Guild ${player.guildId} moved from "${oldNode?.name || 'unknown'}" to "${newNode?.name || 'unknown'}".`
        );
    });

    client.riffy.on('playerMigrationFailed', (player, error) => {
        logger.error(
            `[Lavalink Recovery] Could not move guild ${player?.guildId || 'unknown'} to another node: ${formatError(error)}`
        );
    });

    client.riffy.on('apiResponse', (endpoint, response) => {
        if (String(endpoint).endsWith('/v4/info') && response?.status >= 400) {
            logger.warn(
                `[Lavalink Diagnostics] INFO_HTTP_STATUS endpoint=${endpoint} status=${response.status} statusText=${response.statusText || 'unknown'}`
            );
        }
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
        logger.error(`${location}${endpoint}: ${error?.stack || formatError(error)}`);
    });

    client.riffy.on('playerError', (player, error) => {
        logger.error(`Music player error in guild ${player.guildId}:`, error);
    });

    logger.info(
        `Music initialized with ${lavalinkConfig.nodes.length} Lavalink node(s). Automatic migration is enabled; retry interval ${NODE_RETRY_TIMEOUT_MS / 1000}s, ${NODE_RETRY_ATTEMPTS} attempts, then node recheck every ${NODE_RESTART_COOLDOWN_MS / 1000}s.`
    );
}

export function initRiffyAfterReady(client) {
    if (client.riffy && client.user?.id) {
        client.riffy.init(client.user.id);
        logger.info('Riffy voice connection manager initialized.');
    }
}
