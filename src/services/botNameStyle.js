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

/**
 * Attempts to apply a profile effect through Discord's undocumented profile endpoint.
 * Set BOT_PROFILE_EFFECT_ID in the host environment to an effect ID the account is allowed to use.
 * Discord may reject this for bot accounts or effects the account does not own.
 */
export async function applyBotProfileEffect(client) {
  const effectId = process.env.BOT_PROFILE_EFFECT_ID?.trim();

  if (!effectId) {
    logger.info('Profile effect skipped: BOT_PROFILE_EFFECT_ID is not configured.');
    return false;
  }

  if (!/^\d{17,20}$/.test(effectId)) {
    logger.warn('Profile effect skipped: BOT_PROFILE_EFFECT_ID must be a valid Discord snowflake.');
    return false;
  }

  try {
    const response = await client.rest.patch('/users/@me/profile', {
      body: { profile_effect_id: effectId }
    });

    logger.info(`Profile effect request completed. Response: ${JSON.stringify(response?.profile_effect ?? null)}`);
    return true;
  } catch (error) {
    logger.warn(`Could not apply bot profile effect: ${error.message}`);
    return false;
  }
}
