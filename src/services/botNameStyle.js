import { logger } from '../utils/logger.js';

const DEFAULT_BOT_NAME_STYLE = {
  font_id: 14,
  effect_id: 2,
  colors: [0xFFD400, 0x171717]
};

const GUILD_NAME_STYLES = {
  // Original guild: keep the existing yellow-to-black style.
  '1548259040524505088': {
    font_id: 14,
    effect_id: 2,
    colors: [0xFFD400, 0x171717]
  },
  // Second guild: use an all-black gradient.
  '1508795902037459024': {
    font_id: 14,
    effect_id: 2,
    colors: [0x000000, 0x000000]
  }
};

function getBotNameStyle(guildId) {
  return {
    display_name_styles: GUILD_NAME_STYLES[guildId] || DEFAULT_BOT_NAME_STYLE
  };
}

function matchesStyle(returnedStyle, expectedStyle) {
  return Boolean(
    returnedStyle &&
    returnedStyle.font_id === expectedStyle.font_id &&
    returnedStyle.effect_id === expectedStyle.effect_id &&
    Array.isArray(returnedStyle.colors) &&
    returnedStyle.colors.length === expectedStyle.colors.length &&
    returnedStyle.colors.every((color, index) => color === expectedStyle.colors[index])
  );
}

export async function applyBotNameStyle(client, guild) {
  if (!client?.rest || !guild?.id) return false;

  try {
    const botNameStyle = getBotNameStyle(guild.id);
    const expectedStyle = botNameStyle.display_name_styles;
    const response = await client.rest.patch(`/guilds/${guild.id}/members/@me`, {
      body: botNameStyle
    });

    const styleName = guild.id === '1508795902037459024'
      ? 'black-only'
      : 'yellow/black';

    if (matchesStyle(response?.display_name_styles, expectedStyle)) {
      logger.info(`Verified ${styleName} display-name style in ${guild.name} (${guild.id}).`);
    } else {
      logger.info(
        `Discord accepted the ${styleName} display-name style update for ${guild.name} (${guild.id}). Its response omitted display_name_styles, so the applied appearance could not be independently verified.`
      );
    }

    // A successful PATCH means Discord accepted the update, even if its
    // response does not include the display_name_styles field.
    return true;
  } catch (error) {
    logger.warn(
      `Could not apply bot name style in ${guild.name} (${guild.id}): ${error.message}`
    );
    return false;
  }
}

export async function applyBotNameStyleToAllGuilds(client) {
  let accepted = 0;
  let failed = 0;

  for (const guild of client.guilds.cache.values()) {
    if (await applyBotNameStyle(client, guild)) accepted++;
    else failed++;
  }

  logger.info(`Bot name styling: Discord accepted updates in ${accepted} guild(s); failed in ${failed} guild(s).`);
  return { accepted, failed };
}
