import { getColor } from '../../config/bot.js';
import { SlashCommandBuilder, PermissionFlagsBits, PermissionsBitField, ChannelType, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { createEmbed, successEmbed, infoEmbed, warningEmbed } from '../../utils/embeds.js';
import { getGuildConfig, setGuildConfig } from '../../services/config/guildConfig.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { logger } from '../../utils/logger.js';
import { handleInteractionError, replyUserError, ErrorTypes } from '../../utils/errorHandler.js';

import ticketConfig from './modules/ticket_dashboard.js';

export default {
    data: new SlashCommandBuilder()
        .setName("ticket")
        .setDescription("Manages the server's ticket system.")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand((subcommand) =>
            subcommand
                .setName("setup")
                .setDescription(
                    "Sets up the ticket creation panel in a specified channel.",
                )
                .addChannelOption((option) =>
                    option
.setName("panel_channel")
                        .setDescription(
                            "The channel where the ticket panel will be sent.",
                        )
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true),
                )

                .addStringOption((option) =>
                    option
                        .setName("panel_message")
                        .setDescription(
                            "The main message/description for the ticket panel.",
                        )
                        .setRequired(true),
                )
                .addStringOption((option) =>
                    option
                        .setName("button_label")
                        .setDescription(
                            "The label for the ticket creation button (default: Create Ticket)",
                        )
                        .setRequired(false),
                )
                .addStringOption((option) =>
                    option
                        .setName("button_color")
                        .setDescription("Choose the color of the ticket creation button (default: Blue).")
                        .addChoices(
                            { name: "Blue", value: "primary" },
                            { name: "Grey", value: "secondary" },
                            { name: "Green", value: "success" },
                            { name: "Red", value: "danger" },
                        )
                        .setRequired(false),
                )
                .addStringOption((option) =>
                    option
                        .setName("button_emoji")
                        .setDescription("Emoji shown on the ticket creation button (default: 📩).")
                        .setMaxLength(100)
                        .setRequired(false),
                )
                .addChannelOption((option) =>
                    option
                        .setName("category")
                        .setDescription(
                            "The category where new tickets will be created (optional).",
                        )
                        .addChannelTypes(ChannelType.GuildCategory)
                        .setRequired(false),
                )
                .addChannelOption((option) =>
                    option
                        .setName("closed_category")
                        .setDescription(
                            "The category where closed tickets will be moved (optional).",
                        )
                        .addChannelTypes(ChannelType.GuildCategory)
                        .setRequired(false),
                )
                .addRoleOption((option) =>
                    option
                        .setName("staff_role")
                        .setDescription(
                            "The role that can access tickets (optional).",
                        )
                        .setRequired(false),
                )
                .addIntegerOption((option) =>
                    option
                        .setName("max_tickets_per_user")
                        .setDescription("Maximum number of open tickets per user (0 = infinite, default: 3)")
                        .setMinValue(0)
                        .setMaxValue(10)
                        .setRequired(false),
                )
                .addBooleanOption((option) =>
                    option
                        .setName("dm_on_close")
                        .setDescription("Send DM to user when their ticket is closed (default: true)")
                        .setRequired(false),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName("dashboard")
                .setDescription("Open the interactive ticket system dashboard"),
        ),
    category: "ticket",

    async execute(interaction, config, client) {
        const deferred = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
        if (!deferred) {
            return;
        }

        if (
            !interaction.member.permissions.has(
                PermissionFlagsBits.ManageChannels,
            )
        ) {
            logger.warn('Ticket command permission denied', {
                userId: interaction.user.id,
                guildId: interaction.guildId,
                commandName: 'ticket'
            });
            return await replyUserError(interaction, { type: ErrorTypes.PERMISSION, message: 'You need the `Manage Channels` permission for this action.' });
        }

        const subcommand = interaction.options.getSubcommand();

        if (subcommand === "dashboard") {
            return ticketConfig.execute(interaction, config, client);
        }

        if (subcommand === "setup") {
            const existingConfig = await getGuildConfig(client, interaction.guildId);
            const panelChannel =
                interaction.options.getChannel("panel_channel");
            const categoryChannel = interaction.options.getChannel("category");
            const closedCategoryChannel = interaction.options.getChannel("closed_category");
            const staffRole = interaction.options.getRole("staff_role");
const panelMessage = interaction.options.getString("panel_message") || "Click the button below to create a support ticket.";
            const buttonLabel =
                interaction.options.getString("button_label") ||
"Create Ticket";
            const buttonColor = interaction.options.getString("button_color") || "primary";
            const buttonEmoji = interaction.options.getString("button_emoji") || "📩";
            const buttonStyles = {
                primary: ButtonStyle.Primary,
                secondary: ButtonStyle.Secondary,
                success: ButtonStyle.Success,
                danger: ButtonStyle.Danger,
            };
            const maxTicketsPerUser = interaction.options.getInteger("max_tickets_per_user") ?? 3;
const dmOnClose = interaction.options.getBoolean("dm_on_close") !== false;

            const existingSetups = Array.isArray(existingConfig.ticketSetups)
                ? existingConfig.ticketSetups
                : (existingConfig.ticketPanelChannelId ? [{
                    id: 'default',
                    panelChannelId: existingConfig.ticketPanelChannelId,
                    panelMessageId: existingConfig.ticketPanelMessageId || null,
                    panelMessage: existingConfig.ticketPanelMessage || 'Click the button below to create a support ticket.',
                    buttonLabel: existingConfig.ticketButtonLabel || 'Create Ticket',
                    ticketButtonStyle: existingConfig.ticketButtonStyle || 'primary',
                    ticketButtonEmoji: existingConfig.ticketButtonEmoji || '📩',
                    ticketCategoryId: existingConfig.ticketCategoryId || null,
                    ticketClosedCategoryId: existingConfig.ticketClosedCategoryId || null,
                    ticketStaffRoleId: existingConfig.ticketStaffRoleId || null,
                    maxTicketsPerUser: existingConfig.maxTicketsPerUser ?? 3,
                    dmOnClose: existingConfig.dmOnClose !== false,
                }] : []);
            const setupId = existingSetups.length === 0 ? 'default' : `ts_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
            const setupEmbed = createEmbed({ 
                title: "Support Tickets", 
description: panelMessage,
                color: getColor('info')
            });

            const ticketButton = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(setupId === 'default' ? "create_ticket" : `create_ticket:${setupId}`)
.setLabel(buttonLabel)
                    .setStyle(buttonStyles[buttonColor] || ButtonStyle.Primary)
                    .setEmoji(buttonEmoji),
            );

            try {
                const sentPanel = await panelChannel.send({
                    embeds: [setupEmbed],
                    components: [ticketButton],
                });

                if (client.db && interaction.guildId) {
                    const currentConfig = existingConfig;
                    const setup = {
                        id: setupId,
                        panelChannelId: panelChannel.id,
                        panelMessageId: sentPanel?.id || null,
                        panelMessage,
                        buttonLabel,
                        ticketButtonStyle: buttonColor,
                        ticketButtonEmoji: buttonEmoji,
                        ticketCategoryId: categoryChannel ? categoryChannel.id : null,
                        ticketClosedCategoryId: closedCategoryChannel ? closedCategoryChannel.id : null,
                        ticketStaffRoleId: staffRole ? staffRole.id : null,
                        maxTicketsPerUser,
                        dmOnClose,
                        createdAt: new Date().toISOString(),
                    };
                    currentConfig.ticketSetups = [...existingSetups, setup];

                    // Keep the first setup mirrored in legacy fields for dashboard compatibility.
                    if (setupId === 'default') {
                        currentConfig.ticketCategoryId = setup.ticketCategoryId;
                        currentConfig.ticketClosedCategoryId = setup.ticketClosedCategoryId;
                        currentConfig.ticketStaffRoleId = setup.ticketStaffRoleId;
                        currentConfig.ticketPanelChannelId = setup.panelChannelId;
                        currentConfig.ticketPanelMessageId = setup.panelMessageId;
                        currentConfig.ticketPanelMessage = setup.panelMessage;
                        currentConfig.ticketButtonLabel = setup.buttonLabel;
                        currentConfig.ticketButtonStyle = setup.ticketButtonStyle;
                        currentConfig.ticketButtonEmoji = setup.ticketButtonEmoji;
                        currentConfig.maxTicketsPerUser = setup.maxTicketsPerUser;
                        currentConfig.dmOnClose = setup.dmOnClose;
                    }

                    await setGuildConfig(client, interaction.guildId, currentConfig);
                    logger.info('Ticket configuration saved', {
                        guildId: interaction.guildId,
                        setupId,
                        categoryId: categoryChannel?.id,
                        closedCategoryId: closedCategoryChannel?.id,
                        staffRoleId: staffRole?.id,
                        maxTickets: maxTicketsPerUser,
                        dmOnClose: dmOnClose,
                    });
                } else {
                    logger.error('Ticket setup: database unavailable, panel sent but configuration was NOT saved', {
                        guildId: interaction.guildId,
                    });
                }

                let successMessage = `Ticket setup **${existingSetups.length + 1}** has been created. The panel was sent to ${panelChannel}.\\n**Setup ID:** \`${setupId}\`\\n\\nYou can run \`/ticket setup\` again to create another independent panel.`;
                
                if (categoryChannel) {
                    successMessage += `New tickets will be created in the **${categoryChannel.name}** category.`;
                } else {
                    successMessage += 'New tickets will be created in a new "Tickets" category.';
                }
                
                if (closedCategoryChannel) {
                    successMessage += `Closed tickets will be moved to **${closedCategoryChannel.name}**.`;
                }
                
                if (staffRole) {
                    successMessage += `**${staffRole.name}** role will have access to tickets.`;
                }
                
                successMessage += `\n\n**Max Tickets Per User:** ${maxTicketsPerUser === 0 ? 'Infinite' : maxTicketsPerUser}\n**DM on Close:** ${dmOnClose ? 'Enabled' : 'Disabled'}`;

                await InteractionHelper.safeEditReply(interaction, {
                    embeds: [
                        successEmbed(
                            "Ticket Panel Set Up",
                            successMessage,
                        ),
                    ],
                });

                logger.info('Ticket panel setup completed', {
                    userId: interaction.user.id,
                    userTag: interaction.user.tag,
                    guildId: interaction.guildId,
                    panelChannelId: panelChannel.id,
                    setupId,
                    categoryId: categoryChannel?.id,
                    closedCategoryId: closedCategoryChannel?.id,
                    staffRoleId: staffRole?.id,
                    maxTickets: maxTicketsPerUser,
                    dmOnClose: dmOnClose,
                    commandName: 'ticket_setup'
                });

                const logEmbed = createEmbed({
                    title: "Ticket System Setup (Configuration Log)",
                    description: `The ticket panel was set up in ${panelChannel} by ${interaction.user}.`,
                    color: getColor('warning')
                })
                    .addFields(
                        {
                            name: "Panel Channel",
                            value: panelChannel.toString(),
                            inline: true,
                        },
                        {
                            name: "Ticket Category",
                            value: categoryChannel
                                ? categoryChannel.toString()
                                : "None specified.",
                            inline: true,
                        },
                        {
                            name: "Closed Category",
                            value: closedCategoryChannel
                                ? closedCategoryChannel.toString()
                                : "None specified.",
                            inline: true,
                        },
                        {
                            name: "Staff Role",
                            value: staffRole
                                ? staffRole.toString()
                                : "None specified.",
                            inline: true,
                        },
                        {
                            name: "Max Tickets Per User",
                            value: maxTicketsPerUser === 0 ? 'Infinite' : maxTicketsPerUser.toString(),
                            inline: true,
                        },
                        {
                            name: "DM on Close",
                            value: dmOnClose ? 'Enabled' : 'Disabled',
                            inline: true,
                        },
                        {
                            name: "Moderator",
                            value: `${interaction.user.tag} (${interaction.user.id})`,
                            inline: false,
                        },
                    );

            } catch (error) {
                logger.error('Ticket setup error', {
                    error: error.message,
                    stack: error.stack,
                    userId: interaction.user.id,
                    guildId: interaction.guildId,
                    commandName: 'ticket_setup'
                });
                if (interaction.deferred || interaction.replied) {
                    await replyUserError(interaction, { type: ErrorTypes.UNKNOWN, message: 'Could not send the ticket panel or save configuration. Check the bot\'s permissions (especially the ability to send messages in the target channel) and database connection.' }).catch(err => {
                        logger.error('Failed to send error reply', {
                            error: err.message,
                            guildId: interaction.guildId
                        });
                    });
                } else {
                    await handleInteractionError(interaction, error, {
                        commandName: 'ticket_setup',
                        source: 'ticket_setup_command'
                    });
                }
            }
        }
    }
};