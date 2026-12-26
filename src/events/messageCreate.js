import { Events, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ChannelType, PermissionFlagsBits } from 'discord.js';
import { getAutoReactionConfig, applyConfiguredReaction } from '../services/autoReactionService.js';
import { logger } from '../utils/logger.js';
import { getLevelingConfig, getUserLevelData } from '../services/leveling/leveling.js';
import { addXp } from '../services/leveling/xpSystem.js';
import { checkRateLimit } from '../utils/rateLimiter.js';
import { parsePrefixCommand } from '../utils/prefixParser.js';
import { supportsPrefixExecution, executePrefixCommand, resolvePrefixAccessKey } from '../utils/messageAdapter.js';
import { resolveCommandAlias, resolveSubcommandAlias } from '../config/commands/commandAliases.js';
import { getPrefixRestriction } from '../config/commands/prefixRestrictions.js';
import { getGuildConfig } from '../services/config/guildConfig.js';
import { getCommandPrefix, getBotMessage, isBotOwner, isCommandCategoryEnabled, isMaintenanceMode } from '../config/bot.js';
import { enforceAbuseProtection, formatCooldownDuration } from '../utils/abuseProtection.js';
import { createEmbed } from '../utils/embeds.js';
import { isCommandEnabled } from '../services/commandAccessService.js';
import {
  getCountingGameConfig,
  saveCountingGameConfig,
  isValidCountingMessage,
  recordCorrectCount,
} from '../services/countingGameService.js';

const MESSAGE_XP_RATE_LIMIT_ATTEMPTS = 12;
const MESSAGE_XP_RATE_LIMIT_WINDOW_MS = 10000;

export default {
  name: Events.MessageCreate,
  async execute(message, client) {
    try {
      if (!message.guild) return;

      try {
        const autoReactions = await getAutoReactionConfig(client, message.guild.id);
        const configuredReaction = autoReactions.channels?.[message.channel.id];
        if (configuredReaction?.emoji) await applyConfiguredReaction(message, configuredReaction.emoji);
      } catch (error) {
        logger.error('Error applying automatic message reaction:', error);
      }

      if (message.author.bot) return;

      try {
        const honeypotKey = `guild:${message.guild.id}:honeypot`;
        const honeypotConfig = await client.db.get(honeypotKey);
        if (honeypotConfig?.channelId === message.channel.id) {
          const member = message.member || await message.guild.members.fetch(message.author.id).catch(() => null);
          if (!member || member.id === message.guild.ownerId || member.permissions.has(PermissionFlagsBits.Administrator) || !member.bannable) {
            return;
          }

          try {
            await message.guild.members.ban(member.id, {
              deleteMessageSeconds: 604800,
              reason: 'Honeypot softban: message sent in the designated honeypot channel.'
            });
            try {
              await message.guild.members.unban(member.id, 'Honeypot softban completed; user may rejoin.');
            } catch (unbanError) {
              logger.error(`Honeypot softban could not unban user ${member.id}:`, unbanError);
              throw new Error(`Honeypot ban succeeded but unban failed for ${member.id}: ${unbanError.message}`);
            }

            let inviteLink = honeypotConfig.inviteUrl || (message.guild.vanityURLCode
              ? `https://discord.gg/${message.guild.vanityURLCode}`
              : null);

            if (!inviteLink) {
              const botMember = message.guild.members.me;
              const inviteChannels = [
                message.guild.systemChannel,
                ...message.guild.channels.cache.values()
              ].filter((channel, index, channels) =>
                channel &&
                channels.findIndex(item => item.id === channel.id) === index &&
                [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type) &&
                channel.id !== message.channel.id &&
                channel.permissionsFor(botMember)?.has(PermissionFlagsBits.CreateInstantInvite)
              );

              for (const inviteChannel of inviteChannels) {
                try {
                  const invite = await inviteChannel.createInvite({
                    maxAge: 0,
                    maxUses: 0,
                    unique: true,
                    reason: 'Permanent honeypot rejoin invite'
                  });
                  inviteLink = invite.url;
                  await client.db.set(honeypotKey, {
                    ...honeypotConfig,
                    inviteUrl: inviteLink,
                    inviteChannelId: inviteChannel.id
                  });
                  break;
                } catch (error) {
                  logger.warn(`Could not create the permanent honeypot rejoin invite in ${inviteChannel.id}:`, error);
                }
              }
            }

            const dmText = inviteLink
              ? `You have triggered the honeypot in ${message.guild.name}. If you accidentally typed in the honeypot channel, consider rejoining the server: ${inviteLink}`
              : `You have triggered the honeypot in ${message.guild.name}. If you accidentally typed in the honeypot channel, please contact a server staff member for a rejoin invite.`;
            await member.send({ content: dmText }).catch(error => {
              logger.warn(`Could not DM honeypot-kicked user ${member.id}:`, error);
            });

            const history = Array.isArray(honeypotConfig.kickHistory) ? honeypotConfig.kickHistory : [];
            const updated = {
              ...honeypotConfig,
              kicks: (Number(honeypotConfig.kicks) || 0) + 1,
              kickHistory: [{ userId: member.id, username: member.user.tag || member.user.username, timestamp: Date.now() }, ...history].slice(0, 50)
            };
            await client.db.set(honeypotKey, updated);

            const botAvatar = client.user.displayAvatarURL({ extension: 'png', size: 256 });
            const counterEmbed = new EmbedBuilder()
              .setColor(0x111111)
              .setTitle('DO NOT SEND MESSAGES IN THIS CHANNEL')
              .setDescription('This channel is used to catch spam bots.\\nAny messages sent here will result in a softban.')
              .setThumbnail(botAvatar);
            const row = new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`honeypot_kicks:${message.guild.id}`)
                .setLabel(`🍯 Kicks: ${updated.kicks}`)
                .setStyle(ButtonStyle.Secondary)
            );

            const recent = await message.channel.messages.fetch({ limit: 10 }).catch(() => null);
            const statusMessage = recent?.find(item => item.author.id === client.user.id && item.embeds.length);
            if (statusMessage) await statusMessage.edit({ embeds: [counterEmbed], components: [row] }).catch(() => {});
          } catch (error) {
            logger.error('Honeypot softban failed:', error);
          }
          return;
        }
      } catch (error) {
        logger.error('Error processing honeypot message:', error);
      }

      logger.debug(`Message received from ${message.author.tag}: ${message.content}`);

      const countingProcessed = await handleCountingGame(message, client);
      if (countingProcessed) {
        return;
      }

      await handlePrefixCommand(message, client);

      await handleLeveling(message, client);
    } catch (error) {
      logger.error('Error in messageCreate event:', error);
    }
  }
};

async function handlePrefixCommand(message, client) {
  try {
    const guildConfig = await getGuildConfig(client, message.guild.id);
    const prefix = guildConfig?.prefix || getCommandPrefix();
    const parsed = parsePrefixCommand(message.content, prefix);
    
    if (!parsed) {
      return; 
    }

    let { commandName, args } = parsed;
    const musicPrefixShortcut = commandName.toLowerCase();
    const MUSIC_PREFIX_SHORTCUTS = new Set(['leave', 'pause', 'resume', 'skip', 'stop', 'volume']);
    if (MUSIC_PREFIX_SHORTCUTS.has(musicPrefixShortcut)) {
      commandName = 'music';
      args = [musicPrefixShortcut, ...args];
    }

    logger.info(`Prefix command detected: ${commandName}, args: ${args.join(', ')}`);

    const resolvedCommandName = resolveCommandAlias(commandName);
    logger.info(`Resolved command name: ${resolvedCommandName}`);
    const command = client.commands.get(resolvedCommandName);

    if (!command) {
      logger.warn(`Command not found: ${resolvedCommandName}`);
      return; 
    }

    if (isMaintenanceMode() && !isBotOwner(message.author.id)) {
      await message.channel.send({
        embeds: [createEmbed({
          title: 'Maintenance Mode',
          description: getBotMessage('maintenanceMode'),
          color: 'warning',
        })],
      }).catch(() => {});
      return;
    }

    if (!isCommandCategoryEnabled(command.category)) {
      await message.channel.send({
        embeds: [createEmbed({
          title: 'Feature Disabled',
          description: getBotMessage('commandDisabled'),
          color: 'error',
        })],
      }).catch(() => {});
      return;
    }

    const restriction = getPrefixRestriction(command, args, resolveSubcommandAlias);
    if (!supportsPrefixExecution(command) || restriction.blocked) {
      if (restriction.blocked && restriction.reason) {
        const embed = createEmbed({
          title: 'Slash Command Only',
          description: `${restriction.reason}\nUse \`/${resolvedCommandName}\` instead.`,
          color: 'info',
        });
        await message.channel.send({ embeds: [embed] }).catch(() => {});
      }
      return;
    }

    if (!(await isCommandEnabled(client, message.guild.id, resolvePrefixAccessKey(command.data, args), command.category))) {
      const embed = createEmbed({
        title: 'Command Disabled',
        description: 'This command has been disabled for this server.',
        color: 'error',
      });
      await message.channel.send({ embeds: [embed] }).catch(() => {});
      return;
    }

    const mockInteractionForProtection = {
      guildId: message.guild.id,
      user: message.author,
    };
    const abuseProtection = await enforceAbuseProtection(
      mockInteractionForProtection,
      command,
      resolvedCommandName,
    );
    if (!abuseProtection.allowed) {
      const formattedCooldown = formatCooldownDuration(abuseProtection.remainingMs);
      const embed = createEmbed({
        title: 'Command Cooldown',
        description: `This command is on cooldown. Please wait ${formattedCooldown} before trying again.`,
        color: 'error',
      });
      await message.channel.send({ embeds: [embed] }).catch(() => {});
      return;
    }

    logger.info(`Executing prefix command: ${prefix}${commandName} (resolved to ${resolvedCommandName}) by ${message.author.tag}`);
    
    await executePrefixCommand(command, message, args, client, prefix, guildConfig);
  } catch (error) {
    logger.error('Error handling prefix command:', error);
  }
}

async function handleCountingGame(message, client) {
  try {
    const config = await getCountingGameConfig(client, message.guild.id);
    if (!config.enabled || !config.channelId || message.channel.id !== config.channelId) {
      return false;
    }

    const content = message.content.trim();
    const validCount = isValidCountingMessage(content, config);
    const invalidAttempt = !validCount || message.author.id === config.lastUserId;

    if (invalidAttempt) {
      await message.react('❌').catch(error => {
        logger.warn('Could not add the incorrect-count reaction:', error);
      });

      await saveCountingGameConfig(client, message.guild.id, {
        ...config,
        nextNumber: 1,
        lastUserId: null,
        currentStreak: 0,
      });

      const failureMessage = await message.channel.send(`❌ Count broken by <@${message.author.id}>. The sequence has been reset to **1**.`);
      setTimeout(() => {
        message.delete().catch(() => {});
        failureMessage.delete().catch(() => {});
      }, 10000);

      return true;
    }

    await message.react('✅').catch(error => {
      logger.warn('Could not add the correct-count reaction:', error);
    });
    await recordCorrectCount(client, message.guild.id, message.author.id);
    return true;
  } catch (error) {
    logger.error('Error handling counting game:', error);
    return false;
  }
}

async function handleLeveling(message, client) {
  try {
    const rateLimitKey = `xp-event:${message.guild.id}:${message.author.id}`;
    const canProcess = await checkRateLimit(rateLimitKey, MESSAGE_XP_RATE_LIMIT_ATTEMPTS, MESSAGE_XP_RATE_LIMIT_WINDOW_MS);
    if (!canProcess) {
      return;
    }

    const levelingConfig = await getLevelingConfig(client, message.guild.id);
    
    if (!levelingConfig?.enabled) {
      return;
    }

    if (levelingConfig.ignoredChannels?.includes(message.channel.id)) {
      return;
    }

    if (levelingConfig.ignoredRoles?.length > 0) {
      const member = await message.guild.members.fetch(message.author.id).catch(() => {
        return null;
      });
      if (member && member.roles.cache.some(role => levelingConfig.ignoredRoles.includes(role.id))) {
        return;
      }
    }

    if (levelingConfig.blacklistedUsers?.includes(message.author.id)) {
      return;
    }

    if (!message.content || message.content.trim().length === 0) {
      return;
    }

    const userData = await getUserLevelData(client, message.guild.id, message.author.id);

    const cooldownTime = levelingConfig.xpCooldown || 60;
    const now = Date.now();
    const timeSinceLastMessage = now - (userData.lastMessage || 0);

    if (timeSinceLastMessage < cooldownTime * 1000) {
      return;
    }

    const minXP = levelingConfig.xpRange?.min || levelingConfig.xpPerMessage?.min || 15;
    const maxXP = levelingConfig.xpRange?.max || levelingConfig.xpPerMessage?.max || 25;

    const safeMinXP = Math.max(1, minXP);
    const safeMaxXP = Math.max(safeMinXP, maxXP);

    const xpToGive = Math.floor(Math.random() * (safeMaxXP - safeMinXP + 1)) + safeMinXP;

    let finalXP = xpToGive;
    if (levelingConfig.xpMultiplier && levelingConfig.xpMultiplier > 1) {
      finalXP = Math.floor(finalXP * levelingConfig.xpMultiplier);
    }

    const result = await addXp(client, message.guild, message.member, finalXP);

    if (result?.leveledUp) {
      logger.info(
        `${message.author.tag} leveled up to level ${result.level} in ${message.guild.name}`
      );
    }
  } catch (error) {
    logger.error('Error handling leveling for message:', error);
  }
}