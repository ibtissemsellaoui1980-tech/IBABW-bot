import { getColor } from '../../config/bot.js';
import { SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder, MessageFlags } from 'discord.js';
import { getWelcomeConfig, updateWelcomeConfig } from '../../utils/database.js';
import { formatWelcomeMessage, truncateForEmbedField } from '../../utils/welcome.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { ErrorTypes, replyUserError } from '../../utils/errorHandler.js';

export default {
    data: new SlashCommandBuilder()
        .setName('goodbye')
        .setDescription('Configure the goodbye message system')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand(subcommand =>
            subcommand
                .setName('setup')
                .setDescription('Set up the goodbye message')
                .addChannelOption(option =>
                    option.setName('channel')
                        .setDescription('The channel to send goodbye messages to')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true))
                .addStringOption(option =>
                    option.setName('message')
                        .setDescription('Goodbye message. Variables: {user}, {username}, {server}, {memberCount}')
                        .setRequired(true))
                .addStringOption(option =>
                    option.setName('image')
                        .setDescription('URL of the image to include in the goodbye message')
                        .setRequired(false))
                .addBooleanOption(option =>
                    option.setName('ping')
                        .setDescription('Whether to ping the user in the goodbye message')
                        .setRequired(false))
        )
        .addSubcommand(subcommand => subcommand.setName('test').setDescription('Send a test goodbye message to the configured channel')),

    async execute(interaction) {
        const deferSuccess = await InteractionHelper.safeDefer(interaction);
        if (!deferSuccess) {
            logger.warn(`Goodbye interaction defer failed`, {
                userId: interaction.user.id,
                guildId: interaction.guildId,
                commandName: 'goodbye'
            });
            return;
        }

        const { options, guild, client } = interaction;

        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return await replyUserError(interaction, { type: ErrorTypes.PERMISSION, message: 'You need the **Manage Server** permission to use `/goodbye`.' });
        }

        const subcommand = options.getSubcommand();

        if (subcommand === 'test') {
            const config = await getWelcomeConfig(client, guild.id);
            const channel = config?.goodbyeChannelId ? guild.channels.cache.get(config.goodbyeChannelId) : null;
            if (!config?.goodbyeEnabled || !channel?.isTextBased?.()) return await replyUserError(interaction, { type: ErrorTypes.UNKNOWN, message: 'Goodbye is not configured or its channel is unavailable. Run /goodbye setup first.' });

            const formatData = { user: interaction.user, guild, member: interaction.member };
            const goodbyeMessage = formatWelcomeMessage(
                config.leaveMessage || config.leaveEmbed?.description || '{user} has left the server.',
                formatData
            );
            const pingContent = config.goodbyePing && !goodbyeMessage.includes(interaction.user.toString())
                ? interaction.user.toString()
                : null;
            const embedTitle = formatWelcomeMessage(config.leaveEmbed?.title || '👋 Goodbye', formatData);
            const embedFooter = config.leaveEmbed?.footer
                ? formatWelcomeMessage(config.leaveEmbed.footer, formatData)
                : `Goodbye from ${guild.name}!`;
            const me = guild.members.me;
            const permissions = me ? channel.permissionsFor(me) : null;

            if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
                return await replyUserError(interaction, { type: ErrorTypes.PERMISSION, message: 'I need permission to view and send messages in the configured goodbye channel.' });
            }

            if (!permissions.has(PermissionFlagsBits.EmbedLinks)) {
                await channel.send({
                    content: [pingContent, goodbyeMessage].filter(Boolean).join(' '),
                    allowedMentions: config.goodbyePing ? { users: [interaction.user.id] } : { parse: [] }
                });
            } else {
                const embed = new EmbedBuilder()
                    .setTitle(embedTitle)
                    .setDescription(goodbyeMessage)
                    .setColor(config.leaveEmbed?.color || getColor('error'))
                    .setThumbnail(interaction.user.displayAvatarURL())
                    .addFields(
                        { name: 'User', value: `${interaction.user.tag} (${interaction.user.id})`, inline: true },
                        { name: 'Member Count', value: guild.memberCount.toString(), inline: true }
                    )
                    .setTimestamp()
                    .setFooter({ text: embedFooter });

                if (typeof config.leaveEmbed?.image === 'string') {
                    embed.setImage(config.leaveEmbed.image);
                } else if (config.leaveEmbed?.image?.url) {
                    embed.setImage(config.leaveEmbed.image.url);
                }

                await channel.send({
                    content: pingContent,
                    embeds: [embed],
                    allowedMentions: config.goodbyePing ? { users: [interaction.user.id] } : { parse: [] }
                });
            }

            return await InteractionHelper.safeEditReply(interaction, { content: 'Goodbye test sent to ' + channel + '.' });
        }

        if (subcommand === 'setup') {
            const channel = options.getChannel('channel');
            const message = options.getString('message');
            const image = options.getString('image');
            const ping = options.getBoolean('ping') ?? false;

            const existingConfig = await getWelcomeConfig(client, guild.id);
            if (existingConfig?.goodbyeChannelId) {
                logger.info(`[Goodbye] Setup blocked because config already exists in channel ${existingConfig.goodbyeChannelId} for guild ${guild.id}`);
                return await replyUserError(interaction, { type: ErrorTypes.UNKNOWN, message: `Goodbye is already configured for <#${existingConfig.goodbyeChannelId}>. Use **/greet dashboard** to customize channel, message, ping, or image.` });
            }

            if (!message || message.trim().length === 0) {
                logger.warn(`[Goodbye] Empty message provided by ${interaction.user.tag} in ${guild.name}`);
                return await replyUserError(interaction, { type: ErrorTypes.VALIDATION, message: 'Goodbye message cannot be empty' });
            }

            if (image) {
                try {
                    new URL(image);
                } catch (e) {
                    logger.warn(`[Goodbye] Invalid image URL provided by ${interaction.user.tag}: ${image}`);
                    return await replyUserError(interaction, { type: ErrorTypes.VALIDATION, message: 'Please provide a valid image URL (must start with http:// or https://' });
                }
            }

            try {
                await updateWelcomeConfig(client, guild.id, {
                    goodbyeEnabled: true,
                    goodbyeChannelId: channel.id,
                    leaveMessage: message,
                    goodbyePing: ping,
                    leaveEmbed: {
                        title: "Goodbye {user.tag}",
                        description: message,
                        color: getColor('error'),
                        footer: `Goodbye from ${guild.name}!`,
                        ...(image && { image: { url: image } })
                    }
                });

                logger.info(`[Goodbye] Setup configured by ${interaction.user.tag} for guild ${guild.name} (${guild.id})`);

                const previewMessage = formatWelcomeMessage(message, {
                    user: interaction.user,
                    guild
                });

                const embed = new EmbedBuilder()
                    .setColor(getColor('success'))
                    .setTitle('Goodbye System Configured')
                    .setDescription(`Goodbye messages will now be sent to ${channel}`)
                    .addFields(
                        { name: 'Message Preview', value: truncateForEmbedField(previewMessage) },
                        { name: 'Ping User', value: ping ? 'Yes' : 'No' },
                        { name: 'Status', value: 'Enabled' }
                    )
                    .setFooter({ text: 'Tip: Use /greet dashboard to customize goodbye settings' });

                if (image) {
                    embed.setImage(image);
                }

                await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
            } catch (error) {
                logger.error(`[Goodbye] Failed to setup goodbye system for guild ${guild.id}:`, error);
                await replyUserError(interaction, { type: ErrorTypes.UNKNOWN, message: 'An error occurred while configuring the goodbye system. Please try again.' });
            }
        }
    },
};