import { logger } from '../utils/logger.js';

// Discord's per-guild display-name styling fields are undocumented and may change.
const BOT_NAME_STYLE = {
  display_name_font_id: 14, // Orbitron / Mainframe
  display_name_effect_id: 2, // Gradient
  display_name_colors: [
    0xFFD400, // Gold yellow
    0x171717  // Near-black
  ]
};

export async function applyBotNameStyle(client, guild) {
  if (!client?.rest || !guild?.id) return false;

  try {
    await client.rest.patch(`/guilds/${guild.id}/members/@me`, {
      body: BOT_NAME_STYLE
    });

    logger.info(`Applied yellow/black bot name style in ${guild.name} (${guild.id}).`);
    return true;
  } catch (error) {
    logger.warn(
      `Could not apply bot name style in ${guild.name} (${guild.id}): ${error.message}`
    );
    return false;
  }
}

export async function applyBotNameStyleToAllGuilds(client) {
  let applied = 0;
  let failed = 0;

  for (const guild of client.guilds.cache.values()) {
    if (await applyBotNameStyle(client, guild)) applied++;
    else failed++;
  }

  logger.info(`Bot name styling: applied in ${applied} guild(s), failed in ${failed}.`);
  return { applied, failed };
}
