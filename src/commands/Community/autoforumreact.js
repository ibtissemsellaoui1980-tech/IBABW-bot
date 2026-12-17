import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import {
  getAutoReactionConfig,
  normalizeReactionEmoji,
  saveAutoReactionConfig,
} from '../../services/autoReactionService.js';

export default {
  data: new SlashCommandBuilder()
    .setName('autoforumreact')
    .setDescription('Manage automatic reactions on new forum posts.')
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(subcommand => subcommand.setName('add').setDescription('Add or update a forum auto-reaction')
      .addChannelOption(option => option.setName('forum').setDescription('Forum channel').addChannelTypes(ChannelType.GuildForum).setRequired(true))
      .addStringOption(option => option.setName('reaction').setDescription('Emoji to react with').setRequired(true).setMaxLength(100)))
    .addSubcommand(subcommand => subcommand.setName('list').setDescription('List configured forum auto-reactions'))
    .addSubcommand(subcommand => subcommand.setName('remove').setDescription('Remove a forum auto-reaction')
      .addChannelOption(option => option.setName('forum').setDescription('Forum channel').addChannelTypes(ChannelType.GuildForum).setRequired(true))),
  category: 'Community',
  async execute(interaction, _config, client) {
    if (!interaction.inGuild()) return interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    const action = interaction.options.getSubcommand();
    try {
      const settings = await getAutoReactionConfig(client, interaction.guildId);
      settings.forums ??= {};
      if (action === 'add') {
        const forum = interaction.options.getChannel('forum', true);
        const rawEmoji = interaction.options.getString('reaction', true);
        const emoji = normalizeReactionEmoji(rawEmoji);
        if (!emoji) return interaction.editReply('That emoji is invalid. Use a Unicode emoji or a custom server emoji.');
        settings.forums[forum.id] = { emoji, display: rawEmoji };
        await saveAutoReactionConfig(client, interaction.guildId, settings);
        return interaction.editReply(`New posts in <#${forum.id}> will now receive ${rawEmoji} automatically.`);
      }
      if (action === 'remove') {
        const forum = interaction.options.getChannel('forum', true);
        if (!settings.forums[forum.id]) return interaction.editReply(`There is no auto-reaction configured for <#${forum.id}>.`);
        delete settings.forums[forum.id];
        await saveAutoReactionConfig(client, interaction.guildId, settings);
        return interaction.editReply(`Removed the auto-reaction from <#${forum.id}>.`);
      }
      const entries = Object.entries(settings.forums);
      if (!entries.length) return interaction.editReply('No forum auto-reactions are configured.');
      return interaction.editReply(entries.map(([id, item]) => `• <#${id}> — ${item.display || item.emoji}`).join('\n'));
    } catch (error) {
      return interaction.editReply('I could not load or save forum auto-reactions. Check the database and try again.');
    }
  },
};
