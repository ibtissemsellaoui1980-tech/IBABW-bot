import { Events, ChannelType } from 'discord.js';
import { getAutoReactionConfig, applyConfiguredReaction } from '../services/autoReactionService.js';
import { logger } from '../utils/logger.js';

export default {
  name: Events.ThreadCreate,
  async execute(thread, newlyCreated) {
    if (!newlyCreated || !thread.guild || thread.parent?.type !== ChannelType.GuildForum) return;
    try {
      const client = thread.client;
      const settings = await getAutoReactionConfig(client, thread.guild.id);
      const configured = settings.forums?.[thread.parentId];
      if (!configured?.emoji) return;
      const starterMessage = await thread.fetchStarterMessage().catch(() => null);
      if (starterMessage) await applyConfiguredReaction(starterMessage, configured.emoji);
    } catch (error) {
      logger.error('Error applying automatic forum reaction:', error);
    }
  },
};
