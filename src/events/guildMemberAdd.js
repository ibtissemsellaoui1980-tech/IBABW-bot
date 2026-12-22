import { Events, EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { getColor, botConfig } from '../config/bot.js';
import { getGuildConfig } from '../services/config/guildConfig.js';
import { getWelcomeConfig } from '../utils/database.js';
import { formatWelcomeMessage } from '../utils/welcome.js';
import { logEvent, EVENT_TYPES } from '../services/loggingService.js';
import { getServerCounters, updateCounter } from '../services/serverstatsService.js';
import { setBirthday as dbSetBirthday } from '../utils/database.js';
import { logger } from '../utils/logger.js';

export default {
  name: Events.GuildMemberAdd,
  once: false,
  
  async execute(member) {
    try {
        const { guild, user } = member;
        
        const config = await getGuildConfig(member.client, guild.id);
        
        const welcomeConfig = await getWelcomeConfig(member.client, guild.id);
        
        const welcomeChannelId = welcomeConfig?.channelId;

        if (welcomeConfig?.enabled && welcomeChannelId) {
            const channel = guild.channels.cache.get(welcomeChannelId);
            const me = guild.members.me;
            const permissions = channel?.isTextBased?.() && me ? channel.permissionsFor(me) : null;
            // Skip only the welcome message if permissions are missing; the rest of the
            // join pipeline (auto-role, verification, logging, counters) must still run.
            if (permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
                const formatData = { user, guild, member };
                const welcomeMessage = formatWelcomeMessage(
                    welcomeConfig.welcomeMessage || welcomeConfig.welcomeEmbed?.description || botConfig.welcome?.defaultWelcomeMessage || 'Welcome {user} to {server}!',
                    formatData
                );

                const messageContent = welcomeConfig.welcomePing ? user.toString() : null;

                const embedTitle = formatWelcomeMessage(
                    welcomeConfig.welcomeEmbed?.title || '🎉 Welcome!',
                    formatData
                );
                const embedFooter = welcomeConfig.welcomeEmbed?.footer
                    ? formatWelcomeMessage(welcomeConfig.welcomeEmbed.footer, formatData)
                    : `Welcome to ${guild.name}!`;

                const canEmbed = permissions.has(PermissionFlagsBits.EmbedLinks);

                if (!canEmbed) {
                    await channel.send({
                        content: messageContent || welcomeMessage
                    });
                } else {
                    const embed = new EmbedBuilder()
                        .setColor(welcomeConfig.welcomeEmbed?.color || getColor('success'))
                        .setTitle(embedTitle)
                        .setDescription(welcomeMessage)
                        .setThumbnail(user.displayAvatarURL())
                        .addFields(
                            { name: 'User', value: `${user.tag} (${user.id})`, inline: true },
                            { name: 'Member Count', value: guild.memberCount.toString(), inline: true }
                        )
                        .setTimestamp()
                        .setFooter({ text: embedFooter });
                    
                    if (welcomeConfig.welcomeImage) {
                        embed.setImage(welcomeConfig.welcomeImage);
                    } else if (welcomeConfig.welcomeEmbed?.image?.url) {
                        embed.setImage(welcomeConfig.welcomeEmbed.image.url);
                    }
                    
                    await channel.send({ 
                        content: messageContent,
                        embeds: [embed] 
                    });
                }
            }
        }
        
        // AutoRole is independent from verification. Always attempt configured
        // roles, including for members who already have a verified role.
        const configuredRoleIds = Array.isArray(welcomeConfig?.roleIds)
            ? [...new Set(welcomeConfig.roleIds.map(String).filter(Boolean))]
            : [];

        if (configuredRoleIds.length > 0) {
            const delay = Math.max(0, Number(welcomeConfig.autoRoleDelay) || 0);
            const assignConfiguredRoles = async () => {
                const botMember = await guild.members.fetchMe().catch(() => guild.members.me);
                if (!botMember) {
                    logger.error(`[Autorole] Could not resolve bot member in guild ${guild.id}`);
                    return;
                }

                if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
                    logger.error(`[Autorole] Missing Manage Roles permission in guild ${guild.id}`);
                    return;
                }

                const latestMember = await guild.members.fetch(member.id).catch(() => member);
                const roles = await guild.roles.fetch().catch(() => guild.roles.cache);
                let assigned = 0;

                for (const roleId of configuredRoleIds) {
                    const role = roles.get(roleId);
                    if (!role) {
                        logger.warn(`[Autorole] Configured role ${roleId} was not found in guild ${guild.id}`);
                        continue;
                    }
                    if (role.managed || role.id === guild.id) {
                        logger.warn(`[Autorole] Cannot assign managed/@everyone role ${role.name} (${role.id}) in guild ${guild.id}`);
                        continue;
                    }
                    if (role.position >= botMember.roles.highest.position) {
                        logger.warn(`[Autorole] Role hierarchy blocks ${role.name} (${role.id}) in guild ${guild.id}`);
                        continue;
                    }
                    if (latestMember.roles.cache.has(role.id)) continue;

                    try {
                        await latestMember.roles.add(role, 'Configured automatic role on member join');
                        assigned++;
                        logger.info(`[Autorole] Assigned ${role.name} (${role.id}) to ${latestMember.id} in guild ${guild.id}`);
                    } catch (error) {
                        logger.error(`[Autorole] Failed assigning ${role.name} (${role.id}) to ${latestMember.id} in guild ${guild.id}: ${error.message}`);
                    }
                }

                logger.info(`[Autorole] Join processing complete for ${latestMember.id} in guild ${guild.id}: ${assigned}/${configuredRoleIds.length} role(s) assigned`);
            };

            if (delay > 0) {
                const timeout = setTimeout(() => {
                    assignConfiguredRoles().catch(error => {
                        logger.error(`[Autorole] Delayed role assignment failed for member ${member.id} in guild ${guild.id}:`, error);
                    });
                }, delay * 1000);
                if (typeof timeout.unref === 'function') timeout.unref();
            } else {
                await assignConfiguredRoles();
            }
        }
        
        if (config?.verification?.enabled || config?.verification?.autoVerify?.enabled) {
            const unverifiedRoleId = config.verification.unverifiedRoleId;
            if (config.verification.enabled && unverifiedRoleId) {
                const unverifiedRole = guild.roles.cache.get(unverifiedRoleId);
                const botMember = guild.members.me;
                if (unverifiedRole && botMember?.permissions.has(PermissionFlagsBits.ManageRoles)
                    && !unverifiedRole.managed && unverifiedRole.id !== guild.id
                    && unverifiedRole.position < botMember.roles.highest.position
                    && !member.roles.cache.has(config.verification.roleId)
                    && !member.roles.cache.has(unverifiedRole.id)) {
                    try {
                        await member.roles.add(unverifiedRole, 'Member joined and has not verified yet');
                    } catch (error) {
                        logger.error(`[Verification] Failed to assign unverified role to ${member.id} in ${guild.id}: ${error.message}`);
                    }
                }
            }
            await handleVerification(member, guild, config.verification, member.client);
        }

        try {
            await logEvent({
                client: member.client,
                guildId: guild.id,
                eventType: EVENT_TYPES.MEMBER_JOIN,
                data: {
                    title: 'User joined',
                    lines: [
                        `**User:** ${user.toString()} (${user.displayName !== user.username ? `@${user.displayName}` : user.tag})`,
                        `**ID:** \`${user.id}\``,
                        `**Created:** <t:${Math.floor(user.createdTimestamp / 1000)}:R>`,
                        `**Members:** ${guild.memberCount}`,
                    ],
                    quoted: false,
                    thumbnail: user.displayAvatarURL({ dynamic: true }),
                    userId: user.id,
                }
            });
        } catch (error) {
            logger.debug('Error logging member join:', error);
        }

        try {
            const counters = await getServerCounters(member.client, guild.id);
            for (const counter of counters) {
                if (counter && counter.type && counter.channelId && counter.enabled !== false) {
                    await updateCounter(member.client, guild, counter);
                }
            }
        } catch (error) {
            logger.debug('Error updating counters on member join:', error);
        }

        try {
            const backupKey = `guild:${guild.id}:birthdays:left`;
            const backup = (await member.client.db.get(backupKey)) || {};
            if (backup[user.id]) {
                const { month, day } = backup[user.id];
                await dbSetBirthday(member.client, guild.id, user.id, month, day);
                delete backup[user.id];
                await member.client.db.set(backupKey, backup);
                logger.debug(`Birthday restored for user ${user.id} in guild ${guild.id}`);
            }
        } catch (error) {
            logger.debug('Error restoring birthday on member join:', error);
        }
        
    } catch (error) {
        logger.error('Error in guildMemberAdd event:', error);
    }
  }
};

async function handleVerification(member, guild, verificationConfig, client) {
    const { autoVerifyOnJoin } = await import('../services/verificationService.js');
    
    try {
        const result = await autoVerifyOnJoin(client, guild, member, verificationConfig);
        
        if (result.autoVerified) {
            logger.info('User auto-verified on join', {
                guildId: guild.id,
                userId: member.id,
                userTag: member.user.tag,
                roleName: result.roleName,
                criteria: result.criteria
            });
        } else {
            logger.debug('User not auto-verified on join', {
                guildId: guild.id,
                userId: member.id,
                reason: result.reason
            });
        }

    } catch (error) {
        logger.error('Error in auto-verification for member', {
            guildId: guild.id,
            userId: member.id,
            userTag: member.user.tag,
            error: error.message
        });
    }
}

async function assignRoleSafely(member, role) {
    try {
        await member.roles.add(role);
    } catch (error) {
        logger.warn(`Failed to assign role ${role.id} to member ${member.id}:`, error);
    }
}