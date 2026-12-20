import { Events } from "discord.js";
import { logger, startupLog } from "../utils/logger.js";
import config from "../config/application.js";
import { reconcileReactionRoleMessages } from "../services/reactionRoleService.js";
import { reconcileTicketPanels, reconcileVerificationPanels, reconcileReactionRolePanelHealth } from "../services/panelHealthService.js";
import { reconcileLevelRoles } from "../services/leveling/levelRoleSyncService.js";
import { initRiffyAfterReady } from "../services/music/riffySetup.js";
import { applyBotNameStyleToAllGuilds } from "../services/botNameStyle.js";

export default {
  name: Events.ClientReady,
  once: true,

  async execute(client) {
    try {
      startupLog(`Ready! Logged in as ${client.user.tag}`);
      startupLog(`Serving ${client.guilds.cache.size} guild(s)`);
      startupLog(`Loaded ${client.commands.size} commands`);

      // Apply the presence configured in src/config/bot.js.
      try {
        const presence = client.user.setPresence(config.bot.presence);
        startupLog(`Configured presence submitted: ${JSON.stringify(presence.activities.map(activity => ({
          name: activity.name,
          type: activity.type,
          url: activity.url ?? null,
          buttons: activity.buttons ?? [],
        }))) }`);
      } catch (presenceError) {
        logger.error("Failed to set configured presence:", presenceError);
      }

      await applyBotNameStyleToAllGuilds(client);

      // Discord may clear the per-server display-name style when the bot account
      // name is changed. Reapply it after Discord reports the bot's own update.
      client.on(Events.UserUpdate, (oldUser, newUser) => {
        if (newUser.id !== client.user.id) return;

        const botNameChanged =
          oldUser.username !== newUser.username ||
          oldUser.globalName !== newUser.globalName;

        if (!botNameChanged) return;

        startupLog("Bot account name changed; reapplying the yellow/black display-name style.");
        setTimeout(() => {
          applyBotNameStyleToAllGuilds(client);
        }, 1500);
      });

      if (client.config?.features?.music) {
        initRiffyAfterReady(client);
      }

      const reconciliationSummary = await reconcileReactionRoleMessages(client);
      startupLog(
        `Reaction role reconciliation: scanned ${reconciliationSummary.scannedMessages}, removed ${reconciliationSummary.removedMessages}, errors ${reconciliationSummary.errors}`
      );

      const ticketPanelSummary = await reconcileTicketPanels(client);
      startupLog(
        `Ticket panel health: scanned ${ticketPanelSummary.scannedGuilds} guilds, healthy ${ticketPanelSummary.healthyPanels}, deleted ${ticketPanelSummary.deletedPanels}, missing channel ${ticketPanelSummary.missingChannels}, recovered ${ticketPanelSummary.recoveredIds}, errors ${ticketPanelSummary.errors}`
      );

      const verificationPanelSummary = await reconcileVerificationPanels(client);
      startupLog(
        `Verification panel health: scanned ${verificationPanelSummary.scannedGuilds} guilds, healthy ${verificationPanelSummary.healthyPanels}, deleted ${verificationPanelSummary.deletedPanels}, missing channel ${verificationPanelSummary.missingChannels}, recovered ${verificationPanelSummary.recoveredIds}, errors ${verificationPanelSummary.errors}`
      );

      const reactionRolePanelSummary = await reconcileReactionRolePanelHealth(client);
      startupLog(
        `Reaction role panel health: scanned ${reactionRolePanelSummary.scannedPanels} panels, healthy ${reactionRolePanelSummary.healthyPanels}, deleted ${reactionRolePanelSummary.deletedPanels}, missing channel ${reactionRolePanelSummary.missingChannels}, recovered ${reactionRolePanelSummary.recoveredIds}, errors ${reactionRolePanelSummary.errors}`
      );

      const levelRoleSummary = await reconcileLevelRoles(client);
      startupLog(
        `Level role sync: scanned ${levelRoleSummary.scannedGuilds} guilds, pruned ${levelRoleSummary.prunedRewardEntries} stale rewards, re-awarded ${levelRoleSummary.rolesReAwarded} roles, errors ${levelRoleSummary.errors}`
      );

    } catch (error) {
      logger.error("Error in ready event:", error);
    }
  },
};