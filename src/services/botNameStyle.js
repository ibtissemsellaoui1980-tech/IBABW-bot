import { logger } from '../utils/logger.js';

const DEFAULT_BOT_NAME_STYLE = {
  font_id: 14,
  effect_id: 2,
  colors: [0xFFD400, 0x171717]
};

const GUILD_NAME_STYLES = {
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

export async function applyBotNameStyle(client, guild) {
  if (!client?.rest || !guild?.id) return false;

  try {
    const botNameStyle = getBotNameStyle(guild.id);
    const expectedStyle = botNameStyle.display_name_styles;
    const response = await client.rest.patch(`/guilds/${guild.id}/members/@me`, {
      body: botNameStyle
    });

    const returnedStyle = response?.display_name_styles;
    if (
      returnedStyle &&
      returnedStyle.font_id === expectedStyle.font_id &&
      returnedStyle.effect_id === expectedStyle.effect_id &&
      Array.isArray(returnedStyle.colors) &&
      returnedStyle.colors.length === expectedStyle.colors.length &&
      returnedStyle.colors.every((color, index) => color === expectedStyle.colors[index])
    ) {
      const styleName = guild.id === '1508795902037459024' ? 'black-only' : 'yellow/black';
      logger.info(`Verified ${styleName} display-name style in ${guild.name} (${guild.id}).`);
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
