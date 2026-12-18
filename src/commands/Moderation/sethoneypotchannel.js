import { SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { successEmbed } from '../../utils/embeds.js';

export default {
    data: new SlashCommandBuilder()
        .setName('sethoneypotchannel')
        .setDescription('Set the channel used to catch spam bots')
        .addChannelOption(option =>
            option.setName('channel')
                .setDescription('The honeypot channel')
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(true)
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
    category: 'moderation',

    async execute(interaction, config, client) {
        const channel = interaction.options.getChannel('channel');
        const me = interaction.guild.members.me;
        const permissions = channel.permissionsFor(me);

        if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
            return InteractionHelper.universalReply(interaction, {
                embeds: [successEmbed('Missing Permissions', 'I need View Channel, Send Messages, and Embed Links in that channel.')],
                ephemeral: true
            });
        }

        const key = `guild:${interaction.guildId}:honeypot`;
        const current = await client.db.get(key) || { kicks: 0 };
        const saved = { ...current, channelId: channel.id };
        await client.db.set(key, saved);

        const avatar = client.user.displayAvatarURL({ extension: 'png', size: 256 });
        const embed = new EmbedBuilder()
            .setColor(0x111111)
            .setTitle('DO NOT SEND MESSAGES IN THIS CHANNEL')
            .setDescription('This channel is used to catch spam bots.\nAny messages sent here will result in a softban.')
            .setThumbnail(avatar);
        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`honeypot_kicks:${interaction.guildId}`)
                .setLabel(`🍯 Kicks: ${saved.kicks || 0}`)
                .setStyle(ButtonStyle.Secondary)
        );

        await channel.send({ embeds: [embed], components: [row] });
        return InteractionHelper.universalReply(interaction, {
            embeds: [successEmbed('Honeypot Channel Set', `The honeypot channel is now ${channel}.`)]
        });
    }
};
