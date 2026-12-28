import { Events } from 'discord.js';
import { getGuildConfig } from '../services/config/guildConfig.js';
import { logger } from '../utils/logger.js';

export default {
    name: Events.ChannelCreate,
    once: false,
    async execute(channel, client) {
        if (!channel.guild || !channel.permissionOverwrites?.edit) return;

        try {
            const config = await getGuildConfig(client, channel.guild.id);
            const verification = config?.verification;
            const unverifiedRoleId = verification?.enabled ? verification.unverifiedRoleId : null;

            if (!unverifiedRoleId || channel.id === verification.channelId) return;

            const role = await channel.guild.roles.fetch(unverifiedRoleId).catch(() => null);
            if (!role) {
                logger.warn('Unverified role not found while protecting newly created channel', {
                    guildId: channel.guild.id,
                    channelId: channel.id,
                    roleId: unverifiedRoleId
                });
                return;
            }

            const botMember = channel.guild.members.me;
            if (!botMember?.permissions.has('ManageChannels')) {
                logger.warn('Cannot protect newly created channel: missing Manage Channels permission', {
                    guildId: channel.guild.id,
                    channelId: channel.id
                });
                return;
            }

            await channel.permissionOverwrites.edit(
                role,
                { ViewChannel: false },
                { reason: 'Keep newly created channels hidden from unverified members' }
            );

            logger.info('Applied unverified-role visibility restriction to newly created channel', {
                guildId: channel.guild.id,
                channelId: channel.id,
                roleId: role.id
            });
        } catch (error) {
            logger.error('Failed to apply unverified-role visibility restriction to new channel', {
                guildId: channel.guild.id,
                channelId: channel.id,
                error: error.message
            });
        }
    }
};
