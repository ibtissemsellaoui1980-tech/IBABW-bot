import { getColor } from '../../config/bot.js';
import { SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder, MessageFlags } from 'discord.js';
import { getWelcomeConfig, updateWelcomeConfig } from '../../utils/database.js';
import { formatWelcomeMessage, truncateForEmbedField } from '../../utils/welcome.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { ErrorTypes, replyUserError } from '../../utils/errorHandler.js';

export default {
    data: new SlashCommandBuilder()
        .setName('welcome')
        .setDescription('Configure the welcome system')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand(subcommand =>
            subcommand
                .setName('setup')
                .setDescription('Set up the welcome message')
                .addChannelOption(option =>
                    option.setName('channel')
                        .setDescription('The channel to send welcome messages to')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true))
                .addStringOption(option =>
                    option.setName('message')
                        .setDescription('Welcome message. Variables: {user}, {username}, {server}, {memberCount}')
                        .setRequired(true))
                .addStringOption(option =>
                    option.setName('image')
                        .setDescription('URL of the image to include in the welcome message')
                        .setRequired(false))
                .addBooleanOption(option =>
                    option.setName('ping')
                        .setDescription('Whether to ping the user in the welcome message')
                        .setRequired(false))
        )
        .addSubcommand(subcommand => subcommand.setName('test').setDescription('Send a test welcome message to the configured channel')),

    async execute(interaction) {
        try {
            const deferSuccess = await InteractionHelper.safeDefer(interaction);
            if (!deferSuccess) {
                logger.warn(`Welcome interaction defer failed`, {
                    userId: interaction.user.id,
                    guildId: interaction.guildId,
                    commandName: 'welcome'
                });
                return;
            }
        } catch (deferError) {
            logger.error(`Welcome defer error`, { error: deferError.message });
            return;
        }

        const { options, guild, client } = interaction;

        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return await replyUserError(interaction, { type: ErrorTypes.PERMISSION, message: 'You need the **Manage Server** permission to use `/welcome`.' });
        }

        const subcommand = options.getSubcommand();

        if (subcommand === 'test') {
            const config = await getWelcomeConfig(client, guild.id);
            const channel = config?.channelId ? guild.channels.cache.get(config.channelId) : null;
            if (!config?.enabled || !channel?.isTextBased?.()) return await replyUserError(interaction, { type: ErrorTypes.UNKNOWN, message: 'Welcome is not configured or its channel is unavailable. Run /welcome setup first.' });

            const formatData = { user: interaction.user, guild, member: interaction.member };
            const welcomeMessage = formatWelcomeMessage(
                config.welcomeMessage || config.welcomeEmbed?.description || 'Welcome {user} to {server}!',
                formatData
            );
            const pingContent = config.welcomePing && !welcomeMessage.includes(interaction.user.toString())
                ? interaction.user.toString()
                : null;
            const embedTitle = formatWelcomeMessage(config.welcomeEmbed?.title || '🎉 Welcome!', formatData);
            const embedFooter = config.welcomeEmbed?.footer
                ? formatWelcomeMessage(config.welcomeEmbed.footer, formatData)
                : `Welcome to ${guild.name}!`;
            const me = guild.members.me;
            const permissions = me ? channel.permissionsFor(me) : null;

            if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
                return await replyUserError(interaction, { type: ErrorTypes.PERMISSION, message: 'I need permission to view and send messages in the configured welcome channel.' });
            }

            if (!permissions.has(PermissionFlagsBits.EmbedLinks)) {
                await channel.send({
                    content: [pingContent, welcomeMessage].filter(Boolean).join(' '),
                    allowedMentions: config.welcomePing ? { users: [interaction.user.id] } : { parse: [] }
                });
            } else {
                const embed = new EmbedBuilder()
                    .setColor(config.welcomeEmbed?.color || getColor('success'))
                    .setTitle(embedTitle)
                    .setDescription(welcomeMessage)
                    .setThumbnail(interaction.user.displayAvatarURL())
                    .addFields(
                        { name: 'User', value: `${interaction.user.tag} (${interaction.user.id})`, inline: true },
                        { name: 'Member Count', value: guild.memberCount.toString(), inline: true }
                    )
                    .setTimestamp()
                    .setFooter({ text: embedFooter });

                if (config.welcomeImage) {
                    embed.setImage(config.welcomeImage);
                } else if (config.welcomeEmbed?.image?.url) {
                    embed.setImage(config.welcomeEmbed.image.url);
                }

                await channel.send({
                    content: pingContent,
                    embeds: [embed],
                    allowedMentions: config.welcomePing ? { users: [interaction.user.id] } : { parse: [] }
                });
            }

            return await InteractionHelper.safeEditReply(interaction, { content: 'Welcome test sent to ' + channel + '.' });
        }

        if (subcommand === 'setup') {
            const channel = options.getChannel('channel');
            const message = options.getString('message');
            const image = options.getString('image');
            const ping = options.getBoolean('ping') ?? false;

            const existingConfig = await getWelcomeConfig(client, guild.id);
            if (existingConfig?.channelId) {
                logger.info(`[Welcome] Setup blocked because config already exists in channel ${existingConfig.channelId} for guild ${guild.id}`);
                return await replyUserError(interaction, { type: ErrorTypes.UNKNOWN, message: `Welcome is already configured for <#${existingConfig.channelId}>. Use **/greet dashboard** to customize channel, message, ping, or image.` });
            }
            
            if (!message || message.trim().length === 0) {
                logger.warn(`[Welcome] Empty message provided by ${interaction.user.tag} in ${guild.name}`);
                return await replyUserError(interaction, { type: ErrorTypes.VALIDATION, message: 'Welcome message cannot be empty' });
            }

            if (image) {
                try {
                    new URL(image);
                } catch (e) {
                    logger.warn(`[Welcome] Invalid image URL provided by ${interaction.user.tag}: ${image}`);
                    return await replyUserError(interaction, { type: ErrorTypes.VALIDATION, message: 'Please provide a valid image URL (must start with http:// or https://' });
                }
            }

            try {
                await updateWelcomeConfig(client, guild.id, {
                    enabled: true,
                    channelId: channel.id,
                    welcomeMessage: message,
                    welcomeImage: image || undefined,
                    welcomePing: ping
                });

                logger.info(`[Welcome] Setup configured by ${interaction.user.tag} for guild ${guild.name} (${guild.id})`);

                const previewMessage = formatWelcomeMessage(message, {
                    user: interaction.user,
                    guild
                });

                const embed = new EmbedBuilder()
                    .setColor(getColor('success'))
                    .setTitle('Welcome System Configured')
                    .setDescription(`Welcome messages will now be sent to ${channel}`)
                    .addFields(
                        { name: 'Message Preview', value: truncateForEmbedField(previewMessage) },
                        { name: 'Ping User', value: ping ? 'Yes' : 'No' },
                        { name: 'Status', value: 'Enabled' }
                    )
                    .setFooter({ text: 'Tip: Use /greet dashboard to customize welcome settings' });

                if (image) {
                    embed.setImage(image);
                }

                await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
            } catch (error) {
                logger.error(`[Welcome] Failed to setup welcome system for guild ${guild.id}:`, error);
                await replyUserError(interaction, { type: ErrorTypes.UNKNOWN, message: 'An error occurred while configuring the welcome system. Please try again.' });
            }
        }
    },
};