import { logger } from '../../utils/logger.js';
import lavalinkConfig from '../../config/music/lavalink.js';

const DIAGNOSTIC_INTERVAL_MS = 30 * 1000;

function getNodeName(node) {
    return node?.name || node?.options?.name || node?.host || 'unknown';
}

function stringifyDetails(value) {
    if (value instanceof Error) {
        return JSON.stringify({
            name: value.name,
            message: value.message,
            code: value.code,
            cause: value.cause?.message,
            causeCode: value.cause?.code,
        });
    }

    if (value && typeof value === 'object') {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }

    return String(value ?? 'not provided');
}

function getPlayerNodeName(player) {
    return getNodeName(player?.node || null);
}

function getTrackTitle(player) {
    return player?.current?.info?.title || player?.current?.title || 'unknown';
}

function getNodeSnapshot(client) {
    const nodes = client.riffy?.nodeMap;
    if (!nodes) {
        return [];
    }

    return [...nodes.values()].map((node) => ({
        name: getNodeName(node),
        endpoint: node?.host && node?.port ? `${node.host}:${node.port}` : 'unknown',
        secure: typeof node?.secure === 'boolean' ? node.secure : 'unknown',
        connected: Boolean(node?.connected),
        state: node?.state ?? 'unknown',
        players: node?.stats?.players ?? 'unknown',
        playingPlayers: node?.stats?.playingPlayers ?? 'unknown',
        uptime: node?.stats?.uptime ?? 'unknown',
    }));
}

function getPlayerSnapshot(client) {
    const players = client.riffy?.players;
    if (!players) {
        return [];
    }

    return [...players.values()].map((player) => ({
        guildId: player?.guildId || 'unknown',
        node: getPlayerNodeName(player),
        connected: Boolean(player?.connected),
        playing: Boolean(player?.playing),
        paused: Boolean(player?.paused),
        positionMs: Number.isFinite(Number(player?.position)) ? Number(player.position) : 'unknown',
        track: getTrackTitle(player),
        durationMs: Number(player?.current?.info?.length) || 'unknown',
    }));
}

export function startLavalinkDiagnostics(client) {
    const previousPlayers = new Map();
    const configuredNodes = lavalinkConfig.nodes.map((node) => ({
        name: node.name || 'unnamed',
        endpoint: node.host && node.port ? `${node.host}:${node.port}` : 'unknown',
        secure: Boolean(node.secure),
    }));

    logger.info(`[Lavalink Diagnostics] Enabled. Search platform: ${lavalinkConfig.defaultSearchPlatform}; REST version: ${lavalinkConfig.restVersion}.`);
    logger.info(`[Lavalink Diagnostics] Configured nodes: ${JSON.stringify(configuredNodes)}`);

    const report = (reason) => {
        const nodes = getNodeSnapshot(client);
        const players = getPlayerSnapshot(client);
        const disconnectedNodes = nodes.filter((node) => !node.connected).map((node) => node.name);
        const stalledPlayers = [];
        const snapshotTime = Date.now();

        for (const player of players) {
            const previous = previousPlayers.get(player.guildId);
            const hasPosition = typeof player.positionMs === 'number';
            if (
                previous
                && hasPosition
                && snapshotTime - previous.checkedAt >= DIAGNOSTIC_INTERVAL_MS - 5000
                && previous.track === player.track
                && player.playing
                && !player.paused
                && Math.abs(player.positionMs - previous.positionMs) <= 1000
            ) {
                stalledPlayers.push({
                    guildId: player.guildId,
                    node: player.node,
                    track: player.track,
                    positionMs: player.positionMs,
                    intervalMs: DIAGNOSTIC_INTERVAL_MS,
                });
            }

            previousPlayers.set(player.guildId, {
                track: player.track,
                positionMs: player.positionMs,
                checkedAt: snapshotTime,
            });
        }

        for (const stalled of stalledPlayers) {
            logger.error(`[Lavalink Diagnostics] PLAYBACK_NOT_ADVANCING ${JSON.stringify(stalled)}`);
        }

        logger.info(`[Lavalink Diagnostics] Snapshot (${reason}): ${JSON.stringify({
            connectedNodes: nodes.filter((node) => node.connected).length,
            totalNodes: nodes.length,
            disconnectedNodes,
            stalledPlayers,
            nodes,
            activePlayers: players,
        })}`);
    };

    const onNodeConnect = (node) => {
        logger.info(`[Lavalink Diagnostics] NODE_CONNECTED ${getNodeName(node)} ${node?.host || 'unknown'}:${node?.port || 'unknown'}`);
        report('node connected');
    };

    const onNodeDisconnect = (node, reason) => {
        logger.warn(`[Lavalink Diagnostics] NODE_DISCONNECTED ${getNodeName(node)} reason=${stringifyDetails(reason)}`);
        report('node disconnected');
    };

    const onNodeError = (source, error) => {
        const node = source?.node || source;
        const name = source?.guildId ? `player guild ${source.guildId}` : getNodeName(node);
        logger.error(`[Lavalink Diagnostics] NODE_OR_PLAYER_ERROR target=${name} details=${stringifyDetails(error)}`);
    };

    const onTrackStart = (player, track) => {
        logger.info(`[Lavalink Diagnostics] TRACK_START guild=${player?.guildId || 'unknown'} node=${getPlayerNodeName(player)} title=${track?.info?.title || 'unknown'} durationMs=${Number(track?.info?.length) || 'unknown'}`);
    };

    const onTrackStuck = (player, track, payload) => {
        logger.error(`[Lavalink Diagnostics] TRACK_STUCK guild=${player?.guildId || 'unknown'} node=${getPlayerNodeName(player)} title=${track?.info?.title || 'unknown'} thresholdMs=${payload?.thresholdMs ?? 'unknown'} positionMs=${player?.position ?? 'unknown'}`);
        report('track stuck');
    };

    const onTrackError = (player, track, payload) => {
        const error = payload?.error || payload;
        logger.error(`[Lavalink Diagnostics] TRACK_ERROR guild=${player?.guildId || 'unknown'} node=${getPlayerNodeName(player)} title=${track?.info?.title || 'unknown'} error=${stringifyDetails(error)}`);
        report('track error');
    };

    client.riffy.on('nodeConnect', onNodeConnect);
    client.riffy.on('nodeDisconnect', onNodeDisconnect);
    client.riffy.on('nodeError', onNodeError);
    client.riffy.on('trackStart', onTrackStart);
    client.riffy.on('trackStuck', onTrackStuck);
    client.riffy.on('trackError', onTrackError);

    report('startup');

    const interval = setInterval(() => report('periodic'), DIAGNOSTIC_INTERVAL_MS);
    interval.unref?.();

    client.once('destroy', () => clearInterval(interval));
    return () => clearInterval(interval);
}
