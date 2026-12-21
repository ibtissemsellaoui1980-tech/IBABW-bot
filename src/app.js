import 'dotenv/config';
import { Client, Collection, GatewayIntentBits } from 'discord.js';
import { REST } from '@discordjs/rest';
import express from 'express';
import cron from 'node-cron';
import crypto from 'node:crypto';

import config from './config/application.js';
import { initializeDatabase } from './utils/database.js';
import { getGuildConfig } from './services/config/guildConfig.js';
import { getServerCounters, saveServerCounters, updateCounter } from './services/serverstatsService.js';
import { logger, startupLog, shutdownLog } from './utils/logger.js';
import { checkBirthdays } from './services/birthdayService.js';
import { checkGiveaways } from './services/giveawayService.js';
import { loadCommands, registerCommands as registerSlashCommands } from './handlers/loaders/commandLoader.js';
import { runSafeTask, handleTaskError, ErrorCodes } from './utils/errorHandler.js';
import { initializeMusic } from './services/music/riffySetup.js';
import { shutdownMusic } from './services/music/playerHandler.js';
import pkg from '../package.json' with { type: 'json' };
import { EXPECTED_SCHEMA_VERSION, EXPECTED_SCHEMA_LABEL } from './config/database/schemaVersion.js';

class TitanBot extends Client {
  constructor() {
    super({
      intents: [
        
        GatewayIntentBits.Guilds,                        
        GatewayIntentBits.GuildMembers,                 

        GatewayIntentBits.GuildMessages,                
        GatewayIntentBits.GuildMessageReactions,        
        GatewayIntentBits.MessageContent,               
        GatewayIntentBits.DirectMessages,

        GatewayIntentBits.GuildVoiceStates,             

        GatewayIntentBits.GuildBans,                    
      ],
    });

    this.config = config;
    this.commands = new Collection();
    this.events = new Collection();
    this.buttons = new Collection();
    this.selectMenus = new Collection();
    this.modals = new Collection();
    this.cooldowns = new Collection();
    this.db = null;
    this.rest = new REST({ version: '10' }).setToken(config.bot.token);
  }

  async start() {
    try {
      startupLog('Starting TitanBot...');
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      startupLog('Initializing database...');
      const dbInstance = await initializeDatabase();
      this.db = dbInstance.db;

      // Keep the owner's region consistent across all existing Tierz records.
      const tierGuildId = String(process.env.GUILD_ID || '').trim();
      const ownerDiscordId = '1480595747366768790';
      if (tierGuildId) {
        try {
          const tierKey = 'guild:' + tierGuildId + ':ibabw:tier-testing';
          const tierState = await this.db.get(tierKey, null);
          let ownerRegionUpdates = 0;
          for (const entry of tierState?.logs || []) {
            if (entry?.type === 'ticket-created' && String(entry.actorId) === ownerDiscordId && entry.region !== 'AF') {
              entry.region = 'AF';
              ownerRegionUpdates++;
            }
          }
          if (ownerRegionUpdates) {
            await this.db.set(tierKey, tierState);
            startupLog(`Set AF region on ${ownerRegionUpdates} existing owner tier ticket(s).`);
          }
        } catch (error) {
          logger.error('Could not update the owner region on existing tier records:', error);
        }
      }

      // Keep the tier website records independent from the capped operational audit log.
      const tierRecordsGuildId = String(process.env.GUILD_ID || '').trim();
      if (tierRecordsGuildId) {
        try {
          const logKey = 'guild:' + tierRecordsGuildId + ':ibabw:tier-testing';
          const recordsKey = 'guild:' + tierRecordsGuildId + ':ibabw:tier-records:v1';
          const tierState = await this.db.get(logKey, null);
          const storedRecords = await this.db.get(recordsKey, { version: 1, records: [] });
          const records = Array.isArray(storedRecords?.records) ? storedRecords.records : [];
          const knownLogIds = new Set(records.map(record => String(record.sourceLogId || record.id || '')));
          const modeMap = { Sword: 'Sword', Enchant: 'Enchant', Pot: 'Pot', Soup: 'Soup', UHC: 'UHC', Hole: 'Hole', Skywars: 'SWS', Bedwars: 'BWS', SWS: 'SWS', BWS: 'BWS', Combo: 'Combo' };
          let migrated = 0;
          for (const entry of tierState?.logs || []) {
            if (entry?.type !== 'tier-result' || String(entry.guildId) !== tierRecordsGuildId || !entry.testeeId || !entry.tier || !modeMap[entry.gamemode]) continue;
            const sourceLogId = String(entry.id || '');
            if (sourceLogId && knownLogIds.has(sourceLogId)) continue;
            const gamemode = modeMap[entry.gamemode];
            const resultTime = Date.parse(entry.timestamp || 0);
            const matchingTickets = (tierState.logs || []).filter(log =>
              log?.type === 'ticket-created'
              && modeMap[log.gamemode] === gamemode
              && log.region
              && Date.parse(log.timestamp || 0) <= resultTime
            );
            // Prefer the exact ticket channel recorded on newer tier-result logs.
            // For older logs, fall back to the player who opened the ticket.
            const regionEntry = matchingTickets
              .filter(log => entry.ticketChannelId
                ? String(log.ticketChannelId) === String(entry.ticketChannelId)
                : String(log.actorId) === String(entry.testeeId))
              .sort((a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0))[0];
            records.push({
              id: sourceLogId || crypto.randomUUID(),
              sourceLogId: sourceLogId || null,
              guildId: tierRecordsGuildId,
              playerId: String(entry.testeeId),
              player: String(entry.testeeTag || entry.testeeId),
              gamemode,
              tier: String(entry.tier).toUpperCase(),
              score: String(entry.score || ''),
              region: String(entry.region || regionEntry?.region || ''),
              testerId: String(entry.actorId || ''),
              updatedAt: entry.timestamp || new Date().toISOString(),
              comment: String(entry.comment || '')
            });
            if (sourceLogId) knownLogIds.add(sourceLogId);
            migrated++;
          }
          // Normalize every stored region and force the owner's region to AF, including
          // records migrated by an earlier version of this migration.
          let normalized = false;
          for (const record of records) {
            const desiredRegion = String(record.playerId) === '1480595747366768790'
              ? 'AF'
              : String(record.region || '').trim().toUpperCase();
            if (record.region !== desiredRegion) {
              record.region = desiredRegion;
              normalized = true;
            }
            // Backfill missing legacy regions from the ticket associated with this result.
            if (!record.region && String(record.playerId) !== ownerDiscordId) {
              const resultLog = (tierState?.logs || []).find(log =>
                log?.type === 'tier-result'
                && String(log.id || '') === String(record.sourceLogId || record.id || '')
              );
              const resultTime = Date.parse(record.updatedAt || resultLog?.timestamp || 0);
              const ticketLogs = (tierState?.logs || []).filter(log => log?.type === 'ticket-created'
                && modeMap[log.gamemode] === record.gamemode
                && log.region
                && Date.parse(log.timestamp || 0) <= resultTime);
              const newestFirst = (a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0);
              const matchingTicket = ticketLogs.filter(log => resultLog?.ticketChannelId
                && String(log.ticketChannelId) === String(resultLog.ticketChannelId)).sort(newestFirst)[0]
                || ticketLogs.filter(log => String(log.actorId) === String(record.playerId)).sort(newestFirst)[0];
              if (matchingTicket?.region) {
                record.region = String(matchingTicket.region).trim().toUpperCase();
                normalized = true;
              }
            }
          }
          if (migrated || normalized || !Array.isArray(storedRecords?.records)) {
            await this.db.set(recordsKey, { version: 1, records });
            startupLog(`Migrated ${migrated} existing tier result(s) into permanent tier records.`);
          } else {
            startupLog(`Permanent tier records loaded: ${records.length}.`);
          }
        } catch (error) {
          logger.error('Could not migrate existing tier results into permanent storage:', error);
        }
      }

      // Check database status and report
      const dbStatus = this.db.getStatus();
      if (dbStatus.isDegraded) {
        logger.warn('');
        logger.warn('╔═══════════════════════════════════════════════════════╗');
        logger.warn('║ ⚠️  DATABASE RUNNING IN DEGRADED MODE                 ║');
        logger.warn('║                                                       ║');
        logger.warn('║ Connection: Persistent File Storage (PostgreSQL down) ║');
        logger.warn('║ Data Persistence: Local disk; mount persistent disk  ║');
        logger.warn('║ Action: Configure PostgreSQL for multi-instance use ║');
        logger.warn('╚═══════════════════════════════════════════════════════╝');
        logger.warn('');
      } else {
        startupLog(`✅ Database Status: ${dbStatus.connectionType} (fully operational)`);
      }
      
      startupLog('Starting web server...');
      await this.startWebServer();
      
      startupLog('Loading commands...');
      await loadCommands(this);
      startupLog(`Commands loaded: ${this.commands.size}`);
      
      startupLog('Loading handlers...');
      await this.loadHandlers();
      startupLog('Handlers loaded');

      initializeMusic(this);
      
      startupLog('Logging into Discord...');
      await this.login(this.config.bot.token);
      startupLog('Discord login successful');
      
      startupLog('Registering slash commands globally...');
      await this.registerCommands();
      startupLog('Slash commands registration complete');
      
      const databaseMode = dbStatus.isDegraded
        ? 'Persistent local file fallback (mount persistent disk)'
        : 'Connected (persistent data enabled)';
      const handlerSummary = `${this.buttons.size} buttons, ${this.selectMenus.size} menus, ${this.modals.size} modals`;
      startupLog(
        `ONLINE ✅ | ${this.commands.size} commands loaded | ${handlerSummary} | Database: ${databaseMode}`
      );
      
      this.setupCronJobs();
    } catch (error) {
      logger.error('Failed to start bot:', error);
      process.exit(1);
    }
  }

  async startWebServer() {
    const app = express();
    const configuredPort = Number(this.config.api?.port || process.env.PORT || 3000);
    const maxPortRetryAttempts = Number(process.env.PORT_RETRY_ATTEMPTS || 5);
    const host = process.env.WEB_HOST || '0.0.0.0';
    const configuredCors = this.config.api?.cors?.origin ?? '*';
    const knownFrontendOrigins = [
      'https://ibabw-tierz.vercel.app',
      'https://ibabw-tierz-website.vercel.app',
      'https://ibabw-tierz-ibabw.vercel.app',
      'https://ibabw-tierz-git-main-ibabw.vercel.app'
    ];
    const allowedOrigins = [...new Set([
      ...(Array.isArray(configuredCors) ? configuredCors : [configuredCors])
        .flatMap(value => String(value || '').split(','))
        .map(value => value.trim().replace(/\/$/, ''))
        .filter(Boolean),
      ...knownFrontendOrigins
    ])];
    const frontendOrigin = String(process.env.FRONTEND_URL || 'https://ibabw-tierz.vercel.app').trim().replace(/\/$/, '');

    app.use((req, res, next) => {
      const requestOrigin = String(req.headers.origin || '').trim().replace(/\/$/, '');
      const originAllowed = !requestOrigin
        || allowedOrigins.includes('*')
        || allowedOrigins.includes(requestOrigin)
        || (frontendOrigin && requestOrigin === frontendOrigin);

      res.vary('Origin');
      if (originAllowed) {
        res.setHeader('Access-Control-Allow-Origin', requestOrigin || '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        res.setHeader('Access-Control-Max-Age', '86400');
      }

      if (req.method === 'OPTIONS') {
        return originAllowed
          ? res.sendStatus(204)
          : res.status(403).json({ error: 'This website origin is not allowed by the IBABW API. Check FRONTEND_URL or CORS_ORIGIN.' });
      }
      if (requestOrigin && !originAllowed) {
        return res.status(403).json({ error: 'This website origin is not allowed by the IBABW API. Check FRONTEND_URL or CORS_ORIGIN.' });
      }
      next();
    });

    app.use(express.json({ limit: '16kb' }));

    const requestCounts = new Map();
    const windowMs = this.config.api?.rateLimit?.windowMs || 60000;
    const maxRequests = this.config.api?.rateLimit?.max || 100;
    
    app.use((req, res, next) => {
      const ip = req.ip;
      const now = Date.now();
      const windowStart = now - windowMs;
      
      if (!requestCounts.has(ip)) {
        requestCounts.set(ip, []);
      }
      
      const times = requestCounts.get(ip).filter(t => t > windowStart);
      
      if (times.length >= maxRequests) {
        return res.status(429).json({ error: 'Too many requests' });
      }
      
      times.push(now);
      requestCounts.set(ip, times);
      next();
    });

    // OAuth state and one-time codes are intentionally short-lived and in-memory.
    // Website sessions are persisted so bot restarts do not sign users out.
    const oauthStates = new Map();
    const oauthCodes = new Map();
    const webSessions = new Map();
    const webSessionsKey = 'ibabw:website-sessions:v1';
    try {
      const savedSessions = await this.db?.get?.(webSessionsKey, {});
      if (savedSessions && typeof savedSessions === 'object' && !Array.isArray(savedSessions)) {
        for (const [token, session] of Object.entries(savedSessions)) {
          if (session && session.expiresAt > Date.now() && session.profile?.id) webSessions.set(token, session);
        }
      }
      logger.info(`Restored ${webSessions.size} active website session(s).`);
    } catch (error) {
      logger.error('Could not restore website sessions:', error);
    }
    const persistWebSessions = async () => {
      const activeSessions = {};
      for (const [token, session] of webSessions) {
        if (session && session.expiresAt > Date.now()) activeSessions[token] = session;
      }
      await this.db.set(webSessionsKey, activeSessions);
    };
    const frontendUrl = String(process.env.FRONTEND_URL || 'https://ibabw-tierz.vercel.app').trim().replace(/\/$/, '');
    const trustedFrontendOrigins = new Set([
      frontendUrl,
      'https://ibabw-tierz.vercel.app',
      'https://ibabw-tierz-website.vercel.app',
      'https://ibabw-tierz-ibabw.vercel.app',
      'https://ibabw-tierz-git-main-ibabw.vercel.app',
      ...allowedOrigins.filter(origin => origin !== '*')
    ]);
    const oauthClientId = String(process.env.DISCORD_CLIENT_ID || this.config.bot.clientId || '').trim();
    const oauthClientSecret = String(process.env.DISCORD_CLIENT_SECRET || '').trim();
    const oauthRedirectUri = String(process.env.DISCORD_REDIRECT_URI || '').trim();
    const authTtl = 7 * 24 * 60 * 60 * 1000;
    const makeCdnUrl = (userId, hash, type, size = 512) => {
      if (!hash) return null;
      const extension = hash.startsWith('a_') ? 'gif' : 'png';
      return `https://cdn.discordapp.com/${type}/${userId}/${hash}.${extension}?size=${size}`;
    };

    app.get('/auth/discord', (req, res) => {
      if (!oauthClientId || !oauthClientSecret || !oauthRedirectUri) {
        return res.status(503).send('Discord OAuth is not configured on the IBABW API.');
      }
      const state = crypto.randomBytes(32).toString('hex');
      const forceConsent = String(req.query.prompt || '').toLowerCase() === 'consent';
      const requestedReturnUrl = String(req.query.return_to || '').trim().replace(/\/$/, '');
      const returnUrl = trustedFrontendOrigins.has(requestedReturnUrl) ? requestedReturnUrl : frontendUrl;
      oauthStates.set(state, { expiresAt: Date.now() + 10 * 60 * 1000, forceConsent, returnUrl });
      for (const [key, value] of oauthStates) if (value.expiresAt < Date.now()) oauthStates.delete(key);
      const params = new URLSearchParams({
        client_id: oauthClientId,
        response_type: 'code',
        redirect_uri: oauthRedirectUri,
        scope: 'identify guilds.join',
        state,
        prompt: forceConsent ? 'consent' : 'none'
      });
      return res.redirect('https://discord.com/oauth2/authorize?' + params.toString());
    });

    app.get('/auth/discord/callback', async (req, res) => {
      const state = String(req.query.state || '');
      const stateData = oauthStates.get(state);
      oauthStates.delete(state);
      if (!state || !stateData || stateData.expiresAt < Date.now()) {
        return res.status(400).send('Discord authorization expired or could not be verified. Please return to the IBABW website and try again.');
      }
      const callbackFrontendUrl = stateData.returnUrl || frontendUrl;
      if (req.query.error) {
        if (!stateData.forceConsent && String(req.query.error) !== 'access_denied') {
          return res.redirect(callbackFrontendUrl + '/?auth_retry=consent');
        }
        return res.redirect(callbackFrontendUrl + '/?auth_error=discord_denied');
      }
      const code = String(req.query.code || '');
      if (!code || !callbackFrontendUrl) return res.status(400).send('Discord OAuth callback is missing required configuration.');
      try {
        const tokenResponse = await fetch('https://discord.com/api/v10/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: oauthClientId,
            client_secret: oauthClientSecret,
            grant_type: 'authorization_code',
            code,
            redirect_uri: oauthRedirectUri
          })
        });
        const tokenData = await tokenResponse.json();
        if (!tokenResponse.ok || !tokenData.access_token) throw new Error(tokenData.error_description || 'Discord token exchange failed.');

        const userResponse = await fetch('https://discord.com/api/v10/users/@me', {
          headers: { Authorization: 'Bearer ' + tokenData.access_token }
        });
        const user = await userResponse.json();
        if (!userResponse.ok || !user.id) throw new Error('Could not retrieve the authorized Discord profile.');

        const guildId = String(process.env.GUILD_ID || '').trim();
        if (!guildId) throw new Error('The IBABW server ID is not configured.');
        const joinResponse = await fetch('https://discord.com/api/v10/guilds/' + guildId + '/members/' + user.id, {
          method: 'PUT',
          headers: {
            Authorization: 'Bot ' + this.config.bot.token,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ access_token: tokenData.access_token })
        });
        if (!joinResponse.ok && joinResponse.status !== 204) {
          const joinError = await joinResponse.json().catch(() => ({}));
          throw new Error(joinError.message || 'IBABW could not add this account to the Discord server.');
        }

        const profile = {
          id: user.id,
          username: user.username,
          displayName: user.global_name || user.username,
          avatarUrl: makeCdnUrl(user.id, user.avatar, 'avatars', 256),
          bannerUrl: makeCdnUrl(user.id, user.banner, 'banners', 1024),
          joinedServer: true,
          ownerAccess: user.id === '1480595747366768790'
        };
        const exchangeCode = crypto.randomBytes(32).toString('hex');
        oauthCodes.set(exchangeCode, { profile, expiresAt: Date.now() + 60 * 1000 });
        for (const [key, value] of oauthCodes) if (value.expiresAt < Date.now()) oauthCodes.delete(key);
        return res.redirect(callbackFrontendUrl + '/?discord_code=' + encodeURIComponent(exchangeCode));
      } catch (error) {
        logger.error('Discord OAuth callback failed:', error);
        return res.redirect(callbackFrontendUrl + '/?auth_error=discord_setup');
      }
    });

    app.post('/auth/exchange', async (req, res) => {
      const code = String(req.body?.code || '');
      const entry = oauthCodes.get(code);
      oauthCodes.delete(code);
      if (!entry || entry.expiresAt < Date.now()) return res.status(401).json({ error: 'Login code expired. Please sign in again.' });
      const sessionToken = crypto.randomBytes(32).toString('hex');
      webSessions.set(sessionToken, { profile: entry.profile, expiresAt: Date.now() + authTtl });
      await persistWebSessions();
      return res.json({ token: sessionToken, user: entry.profile });
    });

    app.post('/auth/owner-login', async (req, res) => {
      const configuredCode = String(process.env.OWNER_ACCESS_CODE || '');
      const suppliedCode = String(req.body?.code || '');
      if (configuredCode.length < 9 || suppliedCode.length !== configuredCode.length) {
        return res.status(401).json({ error: 'Owner access is not configured or the code is incorrect.' });
      }
      const suppliedBuffer = Buffer.from(suppliedCode);
      const configuredBuffer = Buffer.from(configuredCode);
      if (suppliedBuffer.length !== configuredBuffer.length || !crypto.timingSafeEqual(suppliedBuffer, configuredBuffer)) {
        return res.status(401).json({ error: 'Incorrect owner access code.' });
      }
      const ownerId = '1480595747366768790';
      let profile = { id: ownerId, username: 'D4rk', displayName: 'D4rk', avatarUrl: null, bannerUrl: null, joinedServer: true, ownerAccess: true };
      try {
        const owner = await this.users.fetch(ownerId);
        profile = {
          id: owner.id,
          username: owner.username,
          displayName: owner.globalName || owner.username,
          avatarUrl: makeCdnUrl(owner.id, owner.avatar, 'avatars', 256),
          bannerUrl: makeCdnUrl(owner.id, owner.banner, 'banners', 1024),
          joinedServer: true,
          ownerAccess: true
        };
      } catch (error) {
        logger.warn('Could not fetch owner Discord profile for owner login:', error.message);
      }
      const sessionToken = crypto.randomBytes(32).toString('hex');
      webSessions.set(sessionToken, { profile, expiresAt: Date.now() + authTtl });
      await persistWebSessions();
      return res.json({ token: sessionToken, user: profile });
    });

    app.get('/auth/me', async (req, res) => {
      const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const session = webSessions.get(token);
      if (!session || session.expiresAt < Date.now()) {
        webSessions.delete(token);
        await persistWebSessions();
        return res.status(401).json({ error: 'Not signed in.' });
      }
      return res.json({ user: session.profile });
    });

    app.post('/auth/logout', async (req, res) => {
      const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      webSessions.delete(token);
      await persistWebSessions();
      return res.status(204).end();
    });

    const websitePermissions = ['managePlayers', 'manageTesters', 'manageRankings', 'manageUsers', 'manageSettings'];
    const getWebsiteAdminKey = guildId => 'guild:' + guildId + ':ibabw:website-admins';
    const getWebsiteTestersKey = guildId => 'guild:' + guildId + ':ibabw:website-testers';
    const getWebsiteSettingsKey = guildId => 'guild:' + guildId + ':ibabw:website-settings';
    const getWebSession = async req => {
      const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const session = webSessions.get(token);
      if (!session || session.expiresAt < Date.now()) {
        webSessions.delete(token);
        return null;
      }
      return session;
    };
    const getWebPermissions = async session => {
      if (session.profile.ownerAccess || session.profile.id === '1480595747366768790') return { owner: true, permissions: websitePermissions };
      const guildId = String(process.env.GUILD_ID || '').trim();
      const stored = await this.db?.get?.(getWebsiteAdminKey(guildId), {});
      const admins = stored && typeof stored === 'object' ? stored : {};
      const entry = admins[String(session.profile.id)];
      return entry ? { owner: false, permissions: websitePermissions.filter(permission => Array.isArray(entry.permissions) && entry.permissions.includes(permission)) } : { owner: false, permissions: [] };
    };
    const requireWebsitePermission = permission => async (req, res, next) => {
      try {
        const session = await getWebSession(req);
        if (!session) return res.status(401).json({ error: 'Not signed in.' });
        const access = await getWebPermissions(session);
        if (!access.permissions.includes(permission)) return res.status(403).json({ error: 'You do not have permission to perform this action.' });
        req.websiteSession = session;
        req.websiteAccess = access;
        next();
      } catch (error) {
        logger.error('Website permission check failed:', error);
        return res.status(500).json({ error: 'Could not verify website permissions.' });
      }
    };
    app.get('/api/admin', async (req, res) => {
      try {
        const session = await getWebSession(req);
        if (!session) return res.status(401).json({ error: 'Not signed in.' });
        const access = await getWebPermissions(session);
        if (!access.permissions.length) return res.status(403).json({ error: 'Admin access required.' });
        const guildId = String(process.env.GUILD_ID || '').trim();
        const [admins, testers, settings] = await Promise.all([
          this.db?.get?.(getWebsiteAdminKey(guildId), {}),
          this.db?.get?.(getWebsiteTestersKey(guildId), []),
          this.db?.get?.(getWebsiteSettingsKey(guildId), {})
        ]);
        return res.json({ access, permissions: websitePermissions, admins: admins && typeof admins === 'object' ? admins : {}, testers: Array.isArray(testers) ? testers : [], settings: settings && typeof settings === 'object' ? settings : {} });
      } catch (error) {
        logger.error('Could not load website admin data:', error);
        return res.status(500).json({ error: 'Could not load admin data.' });
      }
    });
    app.put('/api/admin/users/:userId', requireWebsitePermission('manageUsers'), async (req, res) => {
      if (!req.websiteAccess.owner) return res.status(403).json({ error: 'Only the website owner can grant or revoke admin accounts.' });
      const guildId = String(process.env.GUILD_ID || '').trim();
      const userId = String(req.params.userId || '').trim();
      const permissions = Array.isArray(req.body?.permissions) ? req.body.permissions.filter(value => websitePermissions.includes(value)) : [];
      if (!/^\d{15,22}$/.test(userId) || userId === '1480595747366768790') return res.status(400).json({ error: 'Invalid or protected Discord user ID.' });
      try {
        const key = getWebsiteAdminKey(guildId);
        const admins = await this.db.get(key, {});
        if (!permissions.length) delete admins[userId];
        else admins[userId] = { permissions, updatedBy: req.websiteSession.profile.id, updatedAt: new Date().toISOString() };
        await this.db.set(key, admins);
        return res.json({ success: true, admins });
      } catch (error) {
        logger.error('Could not update website admin:', error);
        return res.status(500).json({ error: 'Could not update admin permissions.' });
      }
    });
    app.put('/api/admin/testers/:userId', requireWebsitePermission('manageTesters'), async (req, res) => {
      const guildId = String(process.env.GUILD_ID || '').trim();
      const userId = String(req.params.userId || '').trim();
      if (!/^\d{15,22}$/.test(userId)) return res.status(400).json({ error: 'Enter a valid Discord user ID.' });
      try {
        const key = getWebsiteTestersKey(guildId);
        const testers = await this.db.get(key, []);
        const next = new Set(Array.isArray(testers) ? testers.map(String) : []);
        if (req.body?.enabled === false) next.delete(userId); else next.add(userId);
        await this.db.set(key, [...next]);
        return res.json({ success: true, testers: [...next] });
      } catch (error) {
        logger.error('Could not update website testers:', error);
        return res.status(500).json({ error: 'Could not update tester access.' });
      }
    });
    app.patch('/api/admin/tiers/:playerId/:gamemode', requireWebsitePermission('manageRankings'), async (req, res) => {
      const guildId = String(process.env.GUILD_ID || '').trim();
      const playerId = String(req.params.playerId || '').trim();
      const modeMap = { Sword: 'Sword', Enchant: 'Enchant', Pot: 'Pot', Soup: 'Soup', UHC: 'UHC', Hole: 'Hole', SWS: 'SWS', BWS: 'BWS', Combo: 'Combo' };
      const gamemode = modeMap[req.params.gamemode];
      const tier = String(req.body?.tier || '').toUpperCase();
      const score = String(req.body?.score ?? '').slice(0, 40);
      const region = String(req.body?.region ?? '').trim().toUpperCase().slice(0, 30);
      if (!/^\d{15,22}$/.test(playerId) || !gamemode || !/^(HT|LT)[1-5]$/.test(tier)) return res.status(400).json({ error: 'Invalid player, gamemode, or tier.' });
      try {
        const key = 'guild:' + guildId + ':ibabw:tier-records:v1';
        const stored = await this.db.get(key, { version: 1, records: [] });
        const records = Array.isArray(stored?.records) ? stored.records : [];
        const matches = records.filter(record => String(record.guildId) === guildId && String(record.playerId) === playerId && record.gamemode === gamemode)
          .sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
        if (!matches.length) return res.status(404).json({ error: 'Tier record not found.' });
        const target = matches[0];
        target.tier = tier;
        target.score = score;
        target.region = region;
        target.websiteEditedBy = req.websiteSession.profile.id;
        target.websiteEditedAt = new Date().toISOString();
        await this.db.set(key, { version: 1, records });
        tierRankingCache = { expiresAt: 0, payload: null };
        return res.json({ success: true });
      } catch (error) {
        logger.error('Could not update website tier record:', error);
        return res.status(500).json({ error: 'Could not update tier record.' });
      }
    });
    app.delete('/api/admin/tiers/:playerId/:gamemode', requireWebsitePermission('manageRankings'), async (req, res) => {
      const guildId = String(process.env.GUILD_ID || '').trim();
      const playerId = String(req.params.playerId || '').trim();
      const gamemode = String(req.params.gamemode || '');
      const key = 'guild:' + guildId + ':ibabw:tier-records:v1';
      try {
        const stored = await this.db.get(key, { version: 1, records: [] });
        const records = Array.isArray(stored?.records) ? stored.records : [];
        const remaining = records.filter(record => !(String(record.guildId) === guildId && String(record.playerId) === playerId && record.gamemode === gamemode));
        if (remaining.length === records.length) return res.status(404).json({ error: 'Tier record not found.' });
        await this.db.set(key, { version: 1, records: remaining });
        tierRankingCache = { expiresAt: 0, payload: null };
        return res.json({ success: true });
      } catch (error) {
        logger.error('Could not delete website tier record:', error);
        return res.status(500).json({ error: 'Could not delete tier record.' });
      }
    });
    app.patch('/api/admin/players/:playerId', requireWebsitePermission('managePlayers'), async (req, res) => {
      const guildId = String(process.env.GUILD_ID || '').trim();
      const playerId = String(req.params.playerId || '').trim();
      const displayName = String(req.body?.displayName || '').trim().slice(0, 80);
      if (!/^\d{15,22}$/.test(playerId) || !displayName) return res.status(400).json({ error: 'Enter a valid player ID and display name.' });
      try {
        const key = 'guild:' + guildId + ':ibabw:tier-records:v1';
        const stored = await this.db.get(key, { version: 1, records: [] });
        const records = Array.isArray(stored?.records) ? stored.records : [];
        let changed = 0;
        for (const record of records) {
          if (String(record.guildId) === guildId && String(record.playerId) === playerId) {
            record.player = displayName;
            changed++;
          }
        }
        if (!changed) return res.status(404).json({ error: 'Player not found.' });
        await this.db.set(key, { version: 1, records });
        tierRankingCache = { expiresAt: 0, payload: null };
        return res.json({ success: true, updated: changed });
      } catch (error) {
        logger.error('Could not update website player:', error);
        return res.status(500).json({ error: 'Could not update player.' });
      }
    });
    app.put('/api/admin/settings', requireWebsitePermission('manageSettings'), async (req, res) => {
      const guildId = String(process.env.GUILD_ID || '').trim();
      const announcement = String(req.body?.announcement || '').slice(0, 240);
      try {
        const settings = { announcement, updatedBy: req.websiteSession.profile.id, updatedAt: new Date().toISOString() };
        await this.db.set(getWebsiteSettingsKey(guildId), settings);
        return res.json({ success: true, settings });
      } catch (error) {
        logger.error('Could not update website settings:', error);
        return res.status(500).json({ error: 'Could not update website settings.' });
      }
    });

    app.get('/health', (req, res) => {
      const dbStatus = this.db?.getStatus?.() || { isDegraded: 'unknown' };
      const status = {
        status: 'healthy',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        database: {
          connected: dbStatus.connectionType !== 'none',
          degraded: dbStatus.isDegraded,
          type: dbStatus.connectionType
        }
      };
      res.status(200).json(status);
    });

    app.get('/ready', (req, res) => {
      const dbStatus = this.db?.getStatus?.() || { isDegraded: true, connectionType: 'none' };
      const hasPersistentStorage = ['postgresql', 'file'].includes(dbStatus.connectionType);
      const isReady = this.isReady() && hasPersistentStorage;

      const metrics = {
        guildCount: this.guilds?.cache?.size ?? 0,
        commandCount: this.commands?.size ?? 0,
        database: {
          mode: dbStatus.connectionType,
          degraded: dbStatus.isDegraded,
          degradedReason: dbStatus.degradedReason ?? null,
        },
        schemaVersion: EXPECTED_SCHEMA_VERSION,
        schemaLabel: EXPECTED_SCHEMA_LABEL,
      };

      if (isReady) {
        return res.status(200).json({
          ready: true,
          message: 'Bot is ready',
          metrics,
        });
      }

      res.status(503).json({
        ready: false,
        reason: !this.isReady() ? 'Bot not Ready' : 'Persistent storage unavailable',
        metrics,
      });
    });

    // Public, read-only IBABW tier rankings. GUILD_ID is the sole source guild.
    // Cache the assembled response briefly so page refreshes do not repeatedly hit storage.
    let tierRankingCache = { expiresAt: 0, payload: null };
    app.get('/api/tiers', async (req, res) => {
      const guildId = String(process.env.GUILD_ID || '').trim();
      if (!guildId) return res.status(503).json({ error: 'GUILD_ID is not configured on the bot.' });

      const now = Date.now();
      if (tierRankingCache.payload && tierRankingCache.expiresAt > now) {
        return res
          .set('Cache-Control', 'public, max-age=15, stale-while-revalidate=30')
          .json(tierRankingCache.payload);
      }

      try {
        const stored = await this.db?.get?.('guild:' + guildId + ':ibabw:tier-records:v1', { version: 1, records: [] });
        const records = Array.isArray(stored?.records) ? stored.records : [];
        const latest = new Map();
        const peakTiers = new Map();
        const tierOrder = ['HT1', 'LT1', 'HT2', 'LT2', 'HT3', 'LT3', 'HT4', 'LT4', 'HT5', 'LT5'];

        for (const entry of records) {
          if (String(entry.guildId) !== guildId || !entry.playerId || !entry.player || !entry.tier || !entry.gamemode) continue;
          const key = String(entry.playerId) + ':' + String(entry.gamemode);
          const tier = String(entry.tier).toUpperCase();
          if (!tierOrder.includes(tier)) continue;
          const previousPeak = peakTiers.get(key);
          if (!previousPeak || tierOrder.indexOf(tier) < tierOrder.indexOf(previousPeak)) peakTiers.set(key, tier);
          const record = {
            playerId: String(entry.playerId),
            player: String(entry.player),
            gamemode: String(entry.gamemode),
            tier,
            peakTier: peakTiers.get(key),
            score: String(entry.score || ''),
            region: String(entry.playerId) === '1480595747366768790' ? 'AF' : String(entry.region || '').trim().toUpperCase(),
            testerId: String(entry.testerId || ''),
            updatedAt: entry.updatedAt || null
          };
          const previous = latest.get(key);
          if (!previous || Date.parse(record.updatedAt || 0) >= Date.parse(previous.updatedAt || 0)) latest.set(key, record);
        }
        for (const [key, record] of latest) record.peakTier = peakTiers.get(key) || record.tier;

        const guild = this.guilds.cache.get(guildId);
        const results = [...latest.values()]
          .sort((a, b) => a.gamemode.localeCompare(b.gamemode) || a.player.localeCompare(b.player))
          .map(record => {
            // Only use Discord's local cache. Never make a REST request per player here.
            const member = guild?.members.cache.get(record.playerId);
            return {
              ...record,
              player: member?.displayName || record.player,
              displayName: member?.displayName || record.player,
              username: member?.user?.username || record.player,
              avatarUrl: member?.displayAvatarURL?.({ size: 128 }) || null,
              bannerUrl: member?.user?.bannerURL?.({ size: 512 }) || null
            };
          });

        const payload = {
          guildId,
          totalResults: records.filter(entry => String(entry.guildId) === guildId).length,
          players: new Set(results.map(entry => entry.playerId)).size,
          results
        };

        tierRankingCache = { payload, expiresAt: Date.now() + 20000 };
        return res.set('Cache-Control', 'public, max-age=15, stale-while-revalidate=30').json(payload);
      } catch (error) {
        logger.error('Could not load public IBABW tier rankings:', error);
        // If storage briefly fails, serve the last successful snapshot rather than failing the page.
        if (tierRankingCache.payload) {
          return res
            .set('Cache-Control', 'public, max-age=5, stale-if-error=60')
            .json(tierRankingCache.payload);
        }
        return res.status(500).json({ error: 'Could not load tier rankings.' });
      }
    });
    // Public all-time CPS leaderboards, with one personal best per duration.
    const cpsLeaderboardKey = 'ibabw:cps-leaderboards:v1';
    app.get('/api/cps/leaderboard', async (req, res) => {
      const duration = Number(req.query.duration);
      const allowedDurations = [1, 2, 5, 10, 15, 30, 60, 100];
      if (!allowedDurations.includes(duration)) return res.status(400).json({ error: 'Choose a valid CPS test duration.' });
      try {
        const stored = await this.db?.get?.(cpsLeaderboardKey, {});
        const entries = stored && typeof stored === 'object' ? Object.values(stored) : [];
        const results = entries
          .filter(entry => Number(entry.duration) === duration && entry.userId && Number.isFinite(Number(entry.cps)))
          .sort((a, b) => Number(b.cps) - Number(a.cps) || String(a.updatedAt).localeCompare(String(b.updatedAt)))
          .slice(0, 100)
          .map((entry, index) => ({ rank: index + 1, userId: String(entry.userId), displayName: String(entry.displayName || 'Discord user'), avatarUrl: entry.avatarUrl || null, duration, clicks: Number(entry.clicks), cps: Number(entry.cps), updatedAt: entry.updatedAt }));
        return res.set('Cache-Control', 'public, max-age=10, stale-while-revalidate=20').json({ duration, total: results.length, results });
      } catch (error) {
        logger.error('Could not load CPS leaderboard:', error);
        return res.status(500).json({ error: 'Could not load the CPS leaderboard.' });
      }
    });
    app.post('/api/cps/score', async (req, res) => {
      const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const session = webSessions.get(token);
      if (!session || session.expiresAt < Date.now()) {
        webSessions.delete(token);
        await persistWebSessions();
        return res.status(401).json({ error: 'Sign in with Discord to submit a leaderboard score.' });
      }
      const duration = Number(req.body?.duration);
      const clicks = Number(req.body?.clicks);
      const allowedDurations = [1, 2, 5, 10, 15, 30, 60, 100];
      if (!allowedDurations.includes(duration) || !Number.isSafeInteger(clicks) || clicks < 1 || clicks > duration * 30) {
        return res.status(400).json({ error: 'Invalid CPS result.' });
      }
      const userId = String(session.profile.id || '');
      if (!/^\d{15,22}$/.test(userId)) return res.status(401).json({ error: 'Your Discord session is invalid. Please sign in again.' });
      try {
        const stored = await this.db.get(cpsLeaderboardKey, {});
        const scores = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
        const key = duration + ':' + userId;
        const cps = Number((clicks / duration).toFixed(3));
        const previous = scores[key];
        if (!previous || cps > Number(previous.cps)) {
          scores[key] = {
            userId,
            displayName: String(session.profile.displayName || session.profile.username || 'Discord user').slice(0, 80),
            avatarUrl: session.profile.avatarUrl || null,
            duration,
            clicks,
            cps,
            updatedAt: new Date().toISOString()
          };
          await this.db.set(cpsLeaderboardKey, scores);
        }
        return res.json({ success: true, personalBest: scores[key], improved: !previous || cps > Number(previous.cps) });
      } catch (error) {
        logger.error('Could not save CPS leaderboard score:', error);
        return res.status(500).json({ error: 'Could not save your CPS score.' });
      }
    });

    app.get('/', (req, res) => {
      res.status(200).json({ 
        message: 'TitanBot System Online',
        version: pkg.version,
        timestamp: new Date().toISOString()
      });
    });

    const startServer = (port, attempt = 0) => {
      let hasStartedListening = false;
      const server = app.listen(port, host, () => {
        hasStartedListening = true;
        this.webServer = server;
        startupLog(`✅ Web Server running on ${host}:${port}`);
        startupLog(`Health endpoint: http://${host}:${port}/health`);
        startupLog(`Ready endpoint: http://${host}:${port}/ready`);
      });

      server.on('error', (error) => {
        const errorCode = error?.code || 'UNKNOWN_ERROR';
        const errorMessage = error?.message || 'Unknown server error';

        if (!hasStartedListening && errorCode === 'EADDRINUSE' && attempt < maxPortRetryAttempts) {
          const nextPort = port + 1;
          startupLog(`Port ${port} is already in use. Trying port ${nextPort}...`);
          setTimeout(() => startServer(nextPort, attempt + 1), 250);
          return;
        }

        if (hasStartedListening && errorCode === 'EADDRINUSE') {
          logger.warn(`Web server reported a duplicate bind warning on ${host}:${port}, but the bot remains online.`);
          return;
        }

        logger.error(`❌ Web server error on port ${port} (${errorCode}): ${errorMessage}`);

        if (!hasStartedListening) {
          process.exit(1);
        }
      });
    };

    startServer(configuredPort, 0);
  }

  setupCronJobs() {
    cron.schedule('0 6 * * *', runSafeTask('birthday_check', () => checkBirthdays(this)));
    cron.schedule('* * * * *', runSafeTask('giveaway_check', () => checkGiveaways(this)));
    cron.schedule('*/15 * * * *', runSafeTask('counter_update', () => this.updateAllCounters()));
  }

  async updateAllCounters() {
    if (!this.db) {
      logger.warn('Database not available for counter updates');
      return;
    }
    
    for (const [guildId, guild] of this.guilds.cache) {
      try {
        const counters = await getServerCounters(this, guildId);
        const validCounters = [];
        const orphanedCounters = [];
        
        for (const counter of counters) {
          if (counter && counter.type && counter.channelId && counter.enabled !== false) {
            const channel = guild.channels.cache.get(counter.channelId);
            if (channel) {
              validCounters.push(counter);
              await updateCounter(this, guild, counter);
            } else {
              orphanedCounters.push(counter);
              logger.info(`Removing orphaned counter ${counter.id} (type: ${counter.type}, deleted channel: ${counter.channelId}) from guild ${guildId}`);
            }
          }
        }
        
        // Save cleaned counters if any were orphaned
        // Save cleaned counters if any were orphaned
        if (orphanedCounters.length > 0) {
          await saveServerCounters(this, guildId, validCounters);
          logger.info(`Cleaned up ${orphanedCounters.length} orphaned counter(s) from guild ${guildId} during scheduled update`);
        }
      } catch (error) {
        logger.error(`Error updating counters for guild ${guildId}:`, error);
      }
    }
  }

  async loadHandlers() {
    startupLog('Loading handlers...');
    const handlers = [
      { path: 'events', type: 'default', required: true },
      { path: 'interactions', type: 'default', required: true }
    ];

    for (const handler of handlers) {
      try {
        startupLog(`Loading handler: ${handler.path}`);
        const module = await import(`./handlers/loaders/${handler.path}.js`);
        const loaderFn = handler.type.startsWith('named:')
          ? module[handler.type.split(':')[1]]
          : module.default;

        if (typeof loaderFn === 'function') {
          await loaderFn(this);
          startupLog(`✅ Loaded ${handler.path}`);
        } else {
          throw new Error(`Invalid loader export from ${handler.path}`);
        }
      } catch (error) {
        if (handler.required) {
          logger.error(`❌ Failed to load required handler ${handler.path}:`, error.message);
          throw error;
        } else if (error.code !== 'MODULE_NOT_FOUND') {
          logger.warn(`⚠️  Failed to load optional handler ${handler.path}:`, error.message);
        }
      }
    }
  }

  async registerCommands() {
    try {
      await registerSlashCommands(this, { clientId: this.config.bot.clientId });
    } catch (error) {
      logger.error('Error registering commands:', error);
    }
  }

  async shutdown(reason = 'UNKNOWN') {
    shutdownLog(`Bot is shutting down (${reason})...`);
    logger.info(`\n${'='.repeat(60)}`);
    logger.info(`🛑 Graceful Shutdown Initiated (${reason})`);
    logger.info(`${'='.repeat(60)}`);

    try {
      
      logger.info('Stopping cron jobs...');
      cron.getTasks().forEach(task => task.stop());
      logger.info('✅ Cron jobs stopped');

      logger.info('Stopping music players...');
      await shutdownMusic(this);
      logger.info('✅ Music players stopped');

      if (this.webServer) {
        logger.info('Closing web server...');
        await new Promise((resolve) => this.webServer.close(resolve));
        logger.info('✅ Web server closed');
      }

      // Close database connection
      // Close database connection
      if (this.db && this.db.db) {
        logger.info('Closing database connection...');
        try {
          if (this.db.db.pool) {
            await this.db.db.pool.end();
            logger.info('✅ Database connection closed');
          }
        } catch (error) {
          logger.warn('Error closing database pool:', error.message);
        }
      }

      logger.info('Destroying Discord client...');
      if (this.isReady()) {
        try {
          this.destroy();
          logger.info('✅ Discord client destroyed');
        } catch (error) {

          logger.warn('Discord client destroy warning (non-critical):', error.message);
        }
      }

      logger.info('✅ Graceful shutdown complete');
  shutdownLog('Bot stopped successfully.');
      process.exit(0);
    } catch (error) {
      logger.error('Error during graceful shutdown:', error);
      process.exit(1);
    }
  }
}

try {
  const bot = new TitanBot();
  
  const setupShutdown = () => {
    process.on('SIGTERM', () => bot.shutdown('SIGTERM'));
    process.on('SIGINT', () => bot.shutdown('SIGINT'));
    
    process.on('uncaughtException', (error) => {
      // Process state may be corrupt after an uncaught throw; log and shut down cleanly.
      handleTaskError('uncaught_exception', error, { fatal: true });
      bot.shutdown('UNCAUGHT_EXCEPTION');
    });

    process.on('unhandledRejection', (reason) => {
      const code = reason?.code;
      if (code === 10062 || code === 40060 || code === 50027) {
        logger.warn('Recoverable Discord interaction rejection:', reason?.message || reason);
        return;
      }
      if (reason?.message?.includes('Queue is empty')) {
        return;
      }

      // A stray rejection is a bug to fix, not a reason to take the bot down.
      // Log loudly with full context; the central task handler categorizes it.
      handleTaskError('unhandled_rejection', reason instanceof Error ? reason : new Error(String(reason)), {
        errorCode: ErrorCodes.UNHANDLED_REJECTION,
      });
    });
  };
  
  setupShutdown();
  bot.start().catch((error) => {
    logger.error('Fatal error during bot startup:', error);
    bot.shutdown('STARTUP_ERROR');
  });
} catch (error) {
  logger.error('Fatal error during bot startup:', error);
  process.exit(1);
}

export default TitanBot;