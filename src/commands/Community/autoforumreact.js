import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import {
  getAutoReactionConfig,
  parseReactionEmojis,
  saveAutoReactionConfig,
} from '../../services/autoReactionService.js';

export default {
  data: new SlashCommandBuilder()
    .setName('autoforumreact')
    .setDescription('Manage automatic reactions on new forum posts.')
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(subcommand => subcommand.setName('add').setDescription('Add or update forum auto-reactions')
      .addChannelOption(option => option.setName('forum').setDescription('Forum channel').addChannelTypes(ChannelType.GuildForum).setRequired(true))
      .addStringOption(option => option.setName('reaction').setDescription('Emoji(s), separated by spaces or commas').setRequired(true).setMaxLength(500)))
    .addSubcommand(subcommand => subcommand.setName('list').setDescription('List configured forum auto-reactions'))
    .addSubcommand(subcommand => subcommand.setName('remove').setDescription('Remove forum auto-reactions')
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
        const rawReaction = interaction.options.getString('reaction', true);
        const emojis = parseReactionEmojis(rawReaction);
        if (!emojis) return interaction.editReply('One or more emojis are invalid. Use Unicode or custom server emojis, separated by spaces or commas.');
        settings.forums[forum.id] = {
          emojis,
          display: rawReaction.trim(),
        };
        await saveAutoReactionConfig(client, interaction.guildId, settings);
        return interaction.editReply(`New posts in <#${forum.id}> will now receive these reactions: ${rawReaction.trim()}`);
      }
      if (action === 'remove') {
        const forum = interaction.options.getChannel('forum', true);
        if (!settings.forums[forum.id]) return interaction.editReply(`There are no auto-reactions configured for <#${forum.id}>.`);
        delete settings.forums[forum.id];
        await saveAutoReactionConfig(client, interaction.guildId, settings);
        return interaction.editReply(`Removed the auto-reactions from <#${forum.id}>.`);
      }
      const entries = Object.entries(settings.forums);
      if (!entries.length) return interaction.editReply('No forum auto-reactions are configured.');
      return interaction.editReply(entries.map(([id, item]) => {
        const display = item.display || (item.emojis || [item.emoji]).filter(Boolean).join(' ');
        return `• <#${id}> — ${display}`;
      }).join('\n'));
    } catch (error) {
      return interaction.editReply('I could not load or save forum auto-reactions. Check the database and try again.');
    }
  },
};
