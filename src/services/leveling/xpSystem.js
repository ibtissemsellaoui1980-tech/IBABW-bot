// xpSystem.js

import { logger } from '../../utils/logger.js';
import { getLevelingConfig, getXpForLevel, getUserLevelData, saveUserLevelData } from './leveling.js';
import { logEvent, EVENT_TYPES } from '../loggingService.js';
import { formatLogLine } from '../../utils/logging/logEmbeds.js';
import { Mutex } from '../../utils/mutex.js';
import { wrapServiceBoundary } from '../../utils/errorHandler.js';

/**
 * Award XP to a member. Returns null when XP is skipped (disabled/invalid amount).
 * Throws on storage or unexpected failures.
 */
export const addXp = wrapServiceBoundary(async function addXp(client, guild, member, xpToAdd) {
  const lockKey = `leveling:${guild.id}:${member.user.id}`;
  return await Mutex.runExclusive(lockKey, async () => {
    if (!xpToAdd || xpToAdd <= 0) {
      return null;
    }

    const config = await getLevelingConfig(client, guild.id);

    if (!config.enabled) {
      return null;
    }

    const levelData = await getUserLevelData(client, guild.id, member.user.id);

    levelData.xp += xpToAdd;
    levelData.totalXp += xpToAdd;
    levelData.lastMessage = Date.now();

    let xpNeededForNextLevel = getXpForLevel(levelData.level);
    let didLevelUp = false;
    const earnedRoleNames = [];
    const initialLevel = levelData.level;

    while (levelData.xp >= xpNeededForNextLevel && levelData.level < 1000) {
      levelData.xp -= xpNeededForNextLevel;
      levelData.level += 1;
      didLevelUp = true;
      xpNeededForNextLevel = getXpForLevel(levelData.level);

      logger.info(`🎉 ${member.user.tag} leveled up to level ${levelData.level} in ${guild.name}`);

      if (config.roleRewards && config.roleRewards[levelData.level]) {
        const earnedRoleName = await awardRoleReward(guild, member, config.roleRewards[levelData.level], levelData.level);
        if (earnedRoleName) earnedRoleNames.push(earnedRoleName);
      }
    }

    if (didLevelUp) {
      if (config.announceLevelUp) {
        await sendLevelUpAnnouncement(guild, member, levelData, config, earnedRoleNames);
      }
      if (earnedRoleNames.length > 0 && config.levelRoleMessage) {
        await sendRoleRewardAnnouncement(guild, member, levelData, config, earnedRoleNames);
      }

      try {
        await logEvent({
          client,
          guildId: guild.id,
          eventType: EVENT_TYPES.LEVELING_LEVELUP,
          data: {
            title: 'Level Up',
            lines: [
              formatLogLine('Member', `${member.user.tag} (\`${member.user.id}\`)`),
              formatLogLine('New Level', levelData.level.toString()),
              formatLogLine('Levels Gained', (levelData.level - initialLevel).toString()),
              formatLogLine('Total XP', levelData.totalXp.toString()),
            ],
            userId: member.user.id,
          },
        });
      } catch (logError) {
        logger.debug('Failed to log leveling event:', logError.message);
      }
    }

    await saveUserLevelData(client, guild.id, member.user.id, levelData);

    return {
      level: levelData.level,
      xp: levelData.xp,
      totalXp: levelData.totalXp,
      xpNeeded: getXpForLevel(levelData.level + 1),
      leveledUp: didLevelUp,
    };
  });
}, {
  service: 'xpSystem',
  operation: 'addXp',
  userMessage: 'Failed to award XP. Please try again.',
});

async function awardRoleReward(guild, member, roleId, level) {
  try {
    const role = guild.roles.cache.get(roleId);

    if (!role) {
      logger.warn(`Role ${roleId} not found for level ${level} reward in guild ${guild.id}`);
      return null;
    }

    if (member.roles.cache.has(roleId)) {
      return null;
    }

    await member.roles.add(role, `Level ${level} reward`);
    logger.info(`✅ Awarded role ${role.name} to ${member.user.tag} for reaching level ${level}`);
    return role.name;
  } catch (error) {
    logger.error(`Failed to award role reward to ${member.user.id}:`, error);
    return null;
  }
}


async function sendRoleRewardAnnouncement(guild, member, levelData, config, earnedRoleNames) {
  try {
    const channel = config.levelUpChannel
      ? guild.channels.cache.get(config.levelUpChannel)
      : guild.systemChannel;
    if (!channel || !channel.isTextBased()) return;
    const permissions = channel.permissionsFor(guild.members.me);
    if (!permissions || !permissions.has('SendMessages')) {
      logger.warn(`Missing permission to send role reward message in ${channel.id}`);
      return;
    }
    const message = config.levelRoleMessage
      .replace(/{user}/g, member.toString())
      .replace(/{level}/g, String(levelData.level))
      .replace(/{levelrole}/g, earnedRoleNames.join(', '))
      .replace(/{xp}/g, String(levelData.xp))
      .replace(/{xpNeeded}/g, String(getXpForLevel(levelData.level + 1)));
    await channel.send(message);
  } catch (error) {
    logger.error('Error sending role reward announcement:', error);
  }
}

async function sendLevelUpAnnouncement(guild, member, levelData, config, earnedRoleNames = []) {
  try {
    const levelUpChannel = config.levelUpChannel
      ? guild.channels.cache.get(config.levelUpChannel)
      : guild.systemChannel;

    if (!levelUpChannel || !levelUpChannel.isTextBased()) {
      return;
    }

    const permissions = levelUpChannel.permissionsFor(guild.members.me);
    if (!permissions || !permissions.has(['SendMessages', 'EmbedLinks'])) {
      logger.warn(`Missing permissions to send levelup message in ${levelUpChannel.id}`);
      return;
    }

    let message = config.levelUpMessage
      .replace(/{user}/g, member.toString())
      .replace(/{level}/g, levelData.level)
      .replace(/{xp}/g, levelData.xp)
      .replace(/{xpNeeded}/g, getXpForLevel(levelData.level + 1));

    if (earnedRoleNames.length > 0) {
      message = message.replace(/{levelrole}/g, earnedRoleNames.join(', '));
    } else {
      // Remove the entire optional reward sentence when no role was awarded.
      message = message
        .replace(/[^.!?\\n]*\\b(?:you\\s+also\\s+earned|you\\s+earned|also\\s+earned)\\s*\\{levelrole\\}[^.!?\\n]*[.!?]?/gi, '')
        .replace(/{levelrole}/g, '');
    }

    message = message.replace(/\\s{2,}/g, ' ').trim();

    await levelUpChannel.send(message).catch(error => {
      logger.error(`Failed to send level up message in channel ${levelUpChannel.id}:`, error);
    });
  } catch (error) {
    logger.error('Error sending level up announcement:', error);
  }
}
