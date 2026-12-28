import { logger } from '../utils/logger.js';

const DEFAULT_BOT_NAME_STYLE = {
  font_id: 14,
  effect_id: 2,
  colors: [0xFFD400, 0x171717]
};

const GUILD_NAME_STYLES = {
  // Original guild: yellow-to-black gradient with Mainframe font.
  '1548259040524505088': {
    font_id: 14,
    effect_id: 2,
    colors: [0xFFD400, 0x171717]
  },
  // Second guild: black gradient with the same Mainframe font.
  '1508795902037459024': {
    font_id: 14,
    effect_id: 2,
    colors: [0x000000, 0x000000]
  }
};

function getBotNameStyle(guildId) {
  return GUILD_NAME_STYLES[guildId] || DEFAULT_BOT_NAME_STYLE;
}

function toDiscordPayload(style) {
  return {
    display_name_font_id: style.font_id,
    display_name_effect_id: style.effect_id,
    display_name_colors: style.colors
  };
}

function matchesStyle(member, expectedStyle) {
  const colors = member?.display_name_colors;

  return (
    member?.display_name_font_id === expectedStyle.font_id &&
    member?.display_name_effect_id === expectedStyle.effect_id &&
    Array.isArray(colors) &&
    colors.length === expectedStyle.colors.length &&
    colors.every((color, index) => color === expectedStyle.colors[index])
  );
}

export async function applyBotNameStyle(client, guild) {
  if (!client?.rest || !guild?.id) return false;

  const style = getBotNameStyle(guild.id);
  const styleName = guild.id === '1508795902037459024'
    ? 'black-only'
    : 'yellow/black';

  try {
    await client.rest.patch('/guilds/' + guild.id + '/members/@me', {
      body: toDiscordPayload(style)
    });

    const member = await client.rest.get('/guilds/' + guild.id + '/members/' + client.user.id);

    if (matchesStyle(member, style)) {
      logger.info(
        'Verified ' + styleName + ' display-name style in ' + guild.name + ' (' + guild.id + '); font_id=' + member.display_name_font_id + ', effect_id=' + member.display_name_effect_id + '.'
      );
      return true;
    }

    logger.warn(
      'Discord accepted the ' + styleName + ' style update in ' + guild.name + ' (' + guild.id + '), but read-back did not match. Returned font_id=' + (member?.display_name_font_id ?? 'missing') + ', effect_id=' + (member?.display_name_effect_id ?? 'missing') + ', colors=' + JSON.stringify(member?.display_name_colors ?? null) + '.'
    );
    return false;
  } catch (error) {
    logger.warn(
      'Could not apply or verify bot name style in ' + guild.name + ' (' + guild.id + '): ' + error.message
    );
    return false;
  }
}

export async function applyBotNameStyleToAllGuilds(client) {
  let verified = 0;
  let failed = 0;

  for (const guild of client.guilds.cache.values()) {
    if (await applyBotNameStyle(client, guild)) verified++;
    else failed++;
  }

  logger.info(
    'Bot name styling: verified in ' + verified + ' guild(s); failed or unverified in ' + failed + ' guild(s).'
  );
  return { verified, failed };
}
