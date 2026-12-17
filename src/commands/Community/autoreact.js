import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import {
  getAutoReactionConfig,
  normalizeReactionEmoji,
  saveAutoReactionConfig,
} from '../../services/autoReactionService.js';

export default {
  data: new SlashCommandBuilder()
    .setName('autoreact')
    .setDescription('Automatically react to messages in a channel.')
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption(option => option.setName('reaction').setDescription('Emoji to react with').setRequired(true).setMaxLength(100))
    .addChannelOption(option => option.setName('channel').setDescription('Channel where messages should receive the reaction').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true)),
  category: 'Community',
  async execute(interaction, _config, client) {
    if (!interaction.inGuild()) return interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    const rawEmoji = interaction.options.getString('reaction', true);
    const emoji = normalizeReactionEmoji(rawEmoji);
    const channel = interaction.options.getChannel('channel', true);
    if (!emoji) return interaction.editReply('That emoji is invalid. Use a Unicode emoji or a custom server emoji.');
    try {
      const settings = await getAutoReactionConfig(client, interaction.guildId);
      settings.channels ??= {};
      settings.channels[channel.id] = { emoji, display: rawEmoji };
      await saveAutoReactionConfig(client, interaction.guildId, settings);
      return interaction.editReply(`Messages in <#${channel.id}> will now receive ${rawEmoji} automatically.`);
    } catch (error) {
      return interaction.editReply('I could not save the auto-reaction setting. Check the database and try again.');
    }
  },
};
