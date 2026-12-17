import { parseEmoji } from 'discord.js';

const CONFIG_KEY = guildId => `guild:${guildId}:autoReactions`;

export async function getAutoReactionConfig(client, guildId) {
  if (!client?.db?.get) throw new Error('Database is unavailable.');
  const config = await client.db.get(CONFIG_KEY(guildId), {});
  return config && typeof config === 'object' ? config : {};
}

export async function saveAutoReactionConfig(client, guildId, config) {
  if (!client?.db?.set) throw new Error('Database is unavailable.');
  await client.db.set(CONFIG_KEY(guildId), config);
  return config;
}

export function normalizeReactionEmoji(value) {
  const input = String(value || '').trim();
  if (!input) return null;
  const parsed = parseEmoji(input);
  if (parsed?.id && parsed?.name) return `${parsed.name}:${parsed.id}`;
  if (parsed?.name && input.startsWith('<')) return null;
  return input;
}

export async function applyConfiguredReaction(message, emoji) {
  if (!message || !emoji || message.author?.bot || !message.guild) return false;
  try {
    await message.react(emoji);
    return true;
  } catch {
    return false;
  }
}
