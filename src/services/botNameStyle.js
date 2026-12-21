import { logger } from '../utils/logger.js';

// Discord's per-server display-name styles are undocumented and may change.
// Current observed member shape: display_name_styles: { font_id, effect_id, colors }.
const BOT_NAME_STYLE = {
  display_name_styles: {
    font_id: 14, // Mainframe (Orbitron)
    effect_id: 2, // Gradient
    colors: [
      0xFFD400, // Gold yellow
      0x171717  // Near-black
    ]
  }
};

export async function applyBotNameStyle(client, guild) {
  if (!client?.rest || !guild?.id) return false;

  try {
    const response = await client.rest.patch(`/guilds/${guild.id}/members/@me`, {
      body: BOT_NAME_STYLE
    });

    const returnedStyle = response?.display_name_styles;
    if (
      returnedStyle &&
      returnedStyle.font_id === BOT_NAME_STYLE.display_name_styles.font_id &&
      returnedStyle.effect_id === BOT_NAME_STYLE.display_name_styles.effect_id &&
      Array.isArray(returnedStyle.colors) &&
      returnedStyle.colors.length === BOT_NAME_STYLE.display_name_styles.colors.length &&
      returnedStyle.colors.every((color, index) => color === BOT_NAME_STYLE.display_name_styles.colors[index])
    ) {
      logger.info(`Verified yellow/black display-name style in ${guild.name} (${guild.id}).`);
      return true;
    }

    logger.warn(
      `Discord accepted the display-name style request for ${guild.name} (${guild.id}), but did not return a matching display_name_styles value. The style is not confirmed.`
    );
    return false;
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

  logger.info(`Bot name styling: verified in ${applied} guild(s), unconfirmed/failed in ${failed}.`);
  return { applied, failed };
}
