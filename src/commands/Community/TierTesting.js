import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType,
  EmbedBuilder, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder,
  TextInputBuilder, TextInputStyle
} from 'discord.js';

import { isBotOwner } from '../../config/bot.js';
import { logger } from '../../utils/logger.js';
const COOLDOWN_MS = 12 * 60 * 60 * 1000;
const DEFAULT_DAILY_LIMIT = 3;
const MAX_LOGS = 5000;
const GAMEMODES = ['Sword', 'Enchant', 'Combo', 'Pot', 'Soup', 'Hole', 'UHC', 'Bedwars', 'Skywars'];
const KEY = guildId => `guild:${guildId}:ibabw:tier-testing`;
const writeQueues = new Map();

const command = (name, description, options = []) => {
  const builder = new SlashCommandBuilder().setName(name).setDescription(description);

  for (const option of options) {
    const addOption = option.type === 3 ? builder.addStringOption.bind(builder)
      : option.type === 4 ? builder.addIntegerOption.bind(builder)
      : option.type === 6 ? builder.addUserOption.bind(builder)
      : option.type === 8 ? builder.addRoleOption.bind(builder)
      : option.type === 7 ? builder.addChannelOption.bind(builder)
      : null;

    if (!addOption) throw new Error(`Unsupported Tier Testing option type: ${option.type}`);

    addOption(input => {
      input.setName(option.name).setDescription(option.description).setRequired(option.required ?? true);

      if (option.choices) input.addChoices(...option.choices);
      if (option.min_value !== undefined) input.setMinValue(option.min_value);
      if (option.max_value !== undefined) input.setMaxValue(option.max_value);
      if (option.channel_types) input.addChannelTypes(...option.channel_types);

      return input;
    });
  }

  return builder;
};
const str = (name, description, required = true, choices) => ({
  type: 3, name, description, required, ...(choices ? { choices } : {})
});
const integer = (name, description, required = true, min_value, max_value) => ({
  type: 4, name, description, required,
  ...(min_value !== undefined ? { min_value } : {}),
  ...(max_value !== undefined ? { max_value } : {})
});
const user = (name, description, required = true) => ({ type: 6, name, description, required });
const role = (name, description, required = true) => ({ type: 8, name, description, required });
const channel = (name, description, required = true, channel_types = [4]) => ({ type: 7, name, description, required, channel_types });
const textChannel = (name, description, required = true) => channel(name, description, required, [0, 5]);

const gamemodeChoices = GAMEMODES.map(value => ({ name: value, value }));
const tierChoices = ['HT1','LT1','HT2','LT2','HT3','LT3','HT4','LT4','HT5','LT5'].map(value => ({ name: value, value }));

const commands = [
  { data: command('tiertestinglogschannel', 'Set the channel where tier-testing audit logs are posted.', [textChannel('channel', 'Audit log channel')]), execute },
  { data: command('tiertesterrole', 'Configure the role allowed to manage tier testing.', [role('role', 'Tier Tester role')]), execute: execute },
  { data: command('tiertestpingrole', 'Configure the role pinged for new tier tests.', [role('role', 'Tier Test Ping role')]), execute },
  { data: command('ticketcategory', 'Set the category used for private tier-test tickets.', [channel('category', 'Ticket category')]), execute },
  { data: command('tiertestlimit', 'Set the daily tier-test announcement limit per tester.', [integer('limit', 'Announcements per day', true, 1, 100)]), execute },
  { data: command('tiertest', 'Publish a tier-test announcement with ticket slots.', [str('gamemode', 'Gamemode', true, gamemodeChoices), integer('ticket', 'Maximum number of tickets', true, 1, 100)]), execute },
  { data: command('givetier', 'Submit a tier result and assign the matching role.', [user('testee', 'Player who was tested'), str('gamemode', 'Gamemode', true, gamemodeChoices), str('tier', 'Tier (for example LT2)'), str('score', 'Test score (for example 5-3)'), str('comment', 'Short test comment')]), execute },
  { data: command('peakrolescreate', 'Create Peak tier roles for all gamemodes.'), execute },
  { data: command('peaktier', 'Assign a Peak tier role to a player.', [user('player', 'Player who receives the Peak role'), str('gamemode', 'Gamemode', true, gamemodeChoices), str('tier', 'Peak tier', true, tierChoices)]), execute },
  { data: command('blacklist', 'Manage who can open tier-test tickets.', [
    str('action', 'Blacklist action', true, ['add','remove','list'].map(value => ({ name: value, value }))),
    user('user', 'User to add or remove', false), str('reason', 'Reason for the blacklist', false),
    integer('duration_hours', 'Duration in hours; omit for permanent', false, 1, 87600)
  ]), execute },
  { data: command('tiertestinglogs', 'View detailed tier-testing audit logs.', [integer('limit', 'Number of recent entries (1–20)', false, 1, 20), str('type', 'Filter by event type', false)]), execute },
  { data: command('tierhistory', 'View a player’s tier-result history.', [user('user', 'Player to inspect', false)]), execute },
  { data: command('closetest', 'Close a tier-test announcement by message ID.', [str('message_id', 'Announcement message ID')]), execute },
  { data: command('reseteveryonetier', 'Remove tier roles from every non-bot member (bot owner only).'), execute }
];

function defaultState() {
  return {
    version: 2, tests: {}, ticketCategoryId: null, blacklistedUsers: [], blacklistEntries: {},
    cooldowns: {}, dailyLimit: DEFAULT_DAILY_LIMIT, dailyUsage: {}, testerRoleId: null,
    pingRoleId: null, logsChannelId: null, logs: []
  };
}

function assertPersistent(client) {
  const status = client.db?.getStatus?.();
  if (!client.db || !['postgresql', 'file'].includes(status?.connectionType)) {
    const error = new Error('Tier Testing requires a persistent database or persistent file storage. Configure DATA_DIR on a persistent disk or connect PostgreSQL.');
    error.code = 'TIER_TESTING_DATABASE_UNAVAILABLE';
    throw error;
  }
}

async function loadState(client, guildId) {
  assertPersistent(client);
  const stored = await client.db.get(KEY(guildId), null);
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return defaultState();
  const base = { ...defaultState(), ...stored };
  base.tests = base.tests && typeof base.tests === 'object' ? base.tests : {};
  base.blacklistedUsers = Array.isArray(base.blacklistedUsers) ? base.blacklistedUsers : [];
  base.blacklistEntries = base.blacklistEntries && typeof base.blacklistEntries === 'object' ? base.blacklistEntries : {};
  base.cooldowns = base.cooldowns && typeof base.cooldowns === 'object' ? base.cooldowns : {};
  base.dailyUsage = base.dailyUsage && typeof base.dailyUsage === 'object' ? base.dailyUsage : {};
  base.logs = Array.isArray(base.logs) ? base.logs : [];
  return base;
}

async function saveState(client, guildId, state) {
  assertPersistent(client);
  const previous = writeQueues.get(guildId) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => client.db.set(KEY(guildId), state));
  writeQueues.set(guildId, next);
  await next;
  if (writeQueues.get(guildId) === next) writeQueues.delete(guildId);
}

async function addLog(client, guildId, state, type, actorId, details = {}) {
  const entry = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(), guildId, type, actorId,
    actorTag: details.actorTag || null,
    ...details
  };
  state.logs.push(entry);
  if (state.logs.length > MAX_LOGS) state.logs.splice(0, state.logs.length - MAX_LOGS);
  await saveState(client, guildId, state);
  if (state.logsChannelId) {
    const logChannel = await client.channels.fetch(state.logsChannelId).catch(() => null);
    if (logChannel?.isTextBased() && typeof logChannel.send === 'function') {
      const detailsText = Object.entries(details).filter(([key, value]) => value !== null && value !== undefined && typeof value !== 'object').map(([key, value]) => `**${key}:** ${String(value).slice(0, 400)}`).join('\n');
      const embed = new EmbedBuilder().setColor(0x5865f2).setTitle(`Tier Testing · ${type}`).setDescription(`${actorId ? `**Actor:** <@${actorId}>\n` : ''}**Event ID:** \`${entry.id}\`\n**Time:** <t:${Math.floor(Date.now() / 1000)}:F>${detailsText ? `\n\n${detailsText}` : ''}`).setFooter({ text: `Guild ID: ${guildId}` });
      await logChannel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(error => logger.warn?.('Could not post tier-testing audit log:', error));
    }
  }
  return entry;
}

function isTester(interaction, state) {
  const roles = interaction.member?.roles;
  return Boolean(state.testerRoleId && (
    roles?.cache?.has?.(state.testerRoleId) ||
    (Array.isArray(roles) && roles.includes(state.testerRoleId))
  ));
}
function isBlacklisted(state, userId) {
  const entry = state.blacklistEntries[userId];
  if (entry?.expiresAt && entry.expiresAt <= Date.now()) {
    delete state.blacklistEntries[userId];
    state.blacklistedUsers = state.blacklistedUsers.filter(id => id !== userId);
    return false;
  }
  return state.blacklistedUsers.includes(userId) || Boolean(entry);
}
function dayKey() { return new Date().toISOString().slice(0, 10); }
function remainingCooldown(state, userId, gamemode) {
  return Math.max(0, Number(state.cooldowns[userId]?.[gamemode] || 0) - Date.now());
}
function formatDuration(ms) {
  const totalMinutes = Math.ceil(ms / 60000);
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`;
}
function testEmbed(test, client) {
  const closed = test.closed || test.count >= test.max;
  const testerValue = `<@${test.hostId}>${test.testerTier ? ` (\`${test.testerTier}\`)` : ''}`;
  return new EmbedBuilder()
    .setColor(0xFFD400)
    .setAuthor({
      name: 'IBABW • Tier Testing',
      ...(client?.user ? { iconURL: client.user.displayAvatarURL({ size: 128 }) } : {})
    })
    .setTitle(`Tier Test ${test.gamemode}`)
    .setDescription(`🔴 **${testerValue}** is taking players for **${test.gamemode}**. Click **Get tested** and answer the questions to open a private ticket.`)
    .addFields(
      { name: '🧑‍⚖️  Tester', value: testerValue, inline: true },
      { name: '🎮  Gamemode', value: `**${test.gamemode}**`, inline: true },
      { name: '👥  Players', value: `▰`.repeat(Math.min(test.count, test.max)) + `▱`.repeat(Math.max(0, Math.min(test.max - test.count, 12))) + `\n\`${Math.min(test.count, test.max)}/${test.max}\``, inline: true },
      { name: '📊  Status', value: closed ? '**Full**' : '**Open**', inline: true }
    )
    .setThumbnail(client?.user?.displayAvatarURL({ size: 128 }) || null)
    .setFooter({ text: 'IBABW  •  Tier Testing' })
    .setTimestamp(new Date(test.createdAt));
}
function testRows(test) {
  const closed = test.closed || test.count >= test.max;
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`ibabw:open:${test.id}`)
      .setLabel(closed ? 'Test Full' : 'Get Tested')
      .setEmoji(closed ? '🔒' : '🎟️')
      .setStyle(ButtonStyle.Success)
      .setDisabled(closed),
    new ButtonBuilder()
      .setCustomId(`ibabw:close:${test.id}`)
      .setLabel('Close Test')
      .setEmoji('🛑')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(Boolean(test.closed))
  )];
}
async function refreshTest(client, test) {
  if (!test.announcementChannelId || !test.announcementMessageId) return;
  const channel = await client.channels.fetch(test.announcementChannelId).catch(() => null);
  const message = await channel?.messages.fetch(test.announcementMessageId).catch(() => null);
  if (message) await message.edit({ embeds: [testEmbed(test, client)], components: testRows(test) });
}

async function transcript(channel) {
  const messages = [];
  let before;
  while (messages.length < 1000) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    messages.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  return [
    `IBABW Tier Ticket Transcript`, `Channel: #${channel.name} (${channel.id})`,
    `Guild: ${channel.guild.name} (${channel.guild.id})`, `Exported: ${new Date().toISOString()}`,
    '-'.repeat(72),
    ...messages.map(m => `[${new Date(m.createdTimestamp).toISOString()}] ${m.author.tag} (${m.author.id}): ${m.content || ''}${m.attachments.size ? `\nAttachments: ${[...m.attachments.values()].map(a => a.url).join(' ')}` : ''}`)
  ].join('\n');
}

async function createTicket(interaction, client, state, test, ign, region = null) {
  await interaction.deferReply({ ephemeral: true });
  const previousCooldown = state.cooldowns[interaction.user.id]?.[test.gamemode];
  test.count += 1;
  test.closed = test.count >= test.max;
  await saveState(client, interaction.guildId, state);
  await refreshTest(client, test).catch(() => {});
  let ticketChannel;
  try {
    ticketChannel = await interaction.guild.channels.create({
      name: `tier-${test.gamemode.toLowerCase().replace(/[^a-z0-9-]/g, '-')}-${interaction.user.username.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`.slice(0, 90),
      type: ChannelType.GuildText, parent: state.ticketCategoryId,
      topic: `IBABW Tier ticket | Test: ${test.id} | Opener: ${interaction.user.id}`,
      permissionOverwrites: [
        { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
        { id: state.testerRoleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
        { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] }
      ]
    });
    test.ticketChannels = [...(test.ticketChannels || []), ticketChannel.id];
    if (!state.cooldowns[interaction.user.id]) state.cooldowns[interaction.user.id] = {};
    state.cooldowns[interaction.user.id][test.gamemode] = Date.now() + COOLDOWN_MS;
    await addLog(client, interaction.guildId, state, 'ticket-created', interaction.user.id, {
      testId: test.id, gamemode: test.gamemode, testeeIgn: ign, ...(region ? { region } : {}), ticketChannelId: ticketChannel.id
    });
    const ticketEmbed = new EmbedBuilder()
      .setColor(0xFFD400)
      .setAuthor({ name: 'IBABW • Tier Testing', ...(client?.user ? { iconURL: client.user.displayAvatarURL({ size: 128 }) } : {}) })
      .setTitle(`Tier Ticket · ${test.gamemode}`)
      .setDescription('Please wait for the tester.')
      .addFields(
        { name: '🎮  Gamemode', value: `**${test.gamemode}**`, inline: true },
        { name: '👤  Player', value: `**${ign}**`, inline: true },
        ...(region ? [{ name: '🌍  Region', value: `**${region}**`, inline: true }] : [])
      )
      .setThumbnail(client?.user?.displayAvatarURL({ size: 128 }) || null)
      .setFooter({ text: 'IBABW  •  Tier Testing' })
      .setTimestamp();
    await ticketChannel.send({
      content: `<@${test.hostId}> <@${interaction.user.id}>`,
      embeds: [ticketEmbed],
      allowedMentions: { users: [test.hostId, interaction.user.id] },
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ticket:close:${ticketChannel.id}`).setLabel('Lock Ticket').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`ticket:delete:${ticketChannel.id}`).setLabel('Delete + Transcript').setStyle(ButtonStyle.Danger)
      )]
    });
    return interaction.editReply({ content: `Your private ticket is ready: ${ticketChannel}` });
  } catch (error) {
    if (ticketChannel) await ticketChannel.delete('Ticket setup failed').catch(() => {});
    test.count = Math.max(0, test.count - 1);
    test.closed = test.count >= test.max;
    test.ticketChannels = (test.ticketChannels || []).filter(id => id !== ticketChannel?.id);
    if (state.cooldowns[interaction.user.id]) {
      if (previousCooldown === undefined) delete state.cooldowns[interaction.user.id][test.gamemode];
      else state.cooldowns[interaction.user.id][test.gamemode] = previousCooldown;
      if (Object.keys(state.cooldowns[interaction.user.id]).length === 0) delete state.cooldowns[interaction.user.id];
    }
    await saveState(client, interaction.guildId, state);
    await refreshTest(client, test).catch(() => {});
    throw error;
  }
}

async function execute(interaction, _guildConfig, client) {
  if (!interaction.inGuild()) return interaction.reply({ content: 'Tier Testing commands can only be used in a server.', ephemeral: true });
  let state;
  try { state = await loadState(client, interaction.guildId); }
  catch (error) {
    return interaction.reply({ content: error.code === 'TIER_TESTING_DATABASE_UNAVAILABLE' ? error.message : 'Could not load persistent tier-testing data. Please check the database connection.', ephemeral: true });
  }
  const name = interaction.commandName;
  const admin = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
  const tester = isTester(interaction, state);

  if (name === 'peakrolescreate') {
    if (!admin) return interaction.reply({ content: 'Administrator permission required.', ephemeral: true });
    if (!interaction.guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
      return interaction.reply({ content: 'I need Manage Roles permission.', ephemeral: true });
    }
    await interaction.deferReply({ ephemeral: true });
    const tiers = ['HT1', 'LT1', 'HT2', 'LT2', 'HT3', 'LT3', 'HT4', 'LT4', 'HT5', 'LT5'];
    const names = GAMEMODES.flatMap(mode => tiers.map(tier => `Peak ${tier} ${mode}`));
    let created = 0, skipped = 0, failed = 0;
    for (const roleName of names) {
      if (interaction.guild.roles.cache.some(role => role.name.toLowerCase() === roleName.toLowerCase())) {
        skipped++;
        continue;
      }
      try {
        await interaction.guild.roles.create({ name: roleName, reason: 'Create Peak tier roles' });
        created++;
      } catch (error) {
        failed++;
        logger.error(`Peak role creation failed for ${roleName}:`, error);
      }
    }
    return interaction.editReply({ content: `Peak roles finished. Created: **${created}** · Existing: **${skipped}** · Failed: **${failed}** · Total: **${names.length}**` });
  }

  if (name === 'peaktier') {
    if (!admin) return interaction.reply({ content: 'Administrator permission required.', ephemeral: true });
    if (!interaction.guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
      return interaction.reply({ content: 'I need Manage Roles permission.', ephemeral: true });
    }
    const target = interaction.options.getUser('player', true);
    const gamemode = interaction.options.getString('gamemode', true);
    const tier = interaction.options.getString('tier', true);
    const roleName = `Peak ${tier} ${gamemode}`;
    const peakRole = interaction.guild.roles.cache.find(role => role.name.toLowerCase() === roleName.toLowerCase());
    if (!peakRole) return interaction.reply({ content: `The role **${roleName}** does not exist. Run /peakrolescreate first.`, ephemeral: true });
    if (peakRole.position >= interaction.guild.members.me.roles.highest.position) {
      return interaction.reply({ content: `I cannot assign **${roleName}** because it is above or equal to my highest role.`, ephemeral: true });
    }
    const member = await interaction.guild.members.fetch(target.id).catch(() => null);
    if (!member) return interaction.reply({ content: 'That player is not a member of this server.', ephemeral: true });
    if (!member.manageable) return interaction.reply({ content: 'I cannot manage that player. Check the bot role hierarchy.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    try {
      const oldPeakRoles = member.roles.cache.filter(role =>
        role.name.toLowerCase().startsWith('peak ')
        && role.name.toLowerCase().endsWith(` ${gamemode.toLowerCase()}`)
        && role.id !== peakRole.id
      );
      if (oldPeakRoles.size) await member.roles.remove([...oldPeakRoles.keys()], 'Peak tier manually updated by an administrator');
      if (!member.roles.cache.has(peakRole.id)) await member.roles.add(peakRole, 'Peak tier manually assigned by an administrator');
      await addLog(client, interaction.guildId, state, 'peak-tier-assigned', interaction.user.id, {
        targetId: target.id, targetTag: target.tag, gamemode, tier, roleId: peakRole.id, roleName: peakRole.name
      });
      return interaction.editReply({ content: `Assigned **${roleName}** to <@${target.id}>.` });
    } catch (error) {
      logger.error('Manual Peak tier assignment failed:', error);
      return interaction.editReply({ content: 'I could not assign that Peak role. Check the bot role hierarchy and Manage Roles permission.' });
    }
  }

  if (name === 'tiertestinglogschannel') {
    if (!admin) return interaction.reply({ content: 'Only server administrators can configure the tier-testing log channel.', ephemeral: true });
    const selected = interaction.options.getChannel('channel', true);
    if (!selected.isTextBased() || typeof selected.send !== 'function') return interaction.reply({ content: 'Choose a text channel.', ephemeral: true });
    state.logsChannelId = selected.id;
    await saveState(client, interaction.guildId, state);
    await addLog(client, interaction.guildId, state, 'logs-channel-updated', interaction.user.id, { channelId: selected.id, channelName: selected.name });
    return interaction.reply({ content: `Tier-testing audit logs will now be posted in ${selected}.`, ephemeral: true });
  }

  if (name === 'tiertesterrole' || name === 'tiertestpingrole') {
    if (!admin) return interaction.reply({ content: 'Only server administrators can configure this role.', ephemeral: true });
    const selected = interaction.options.getRole('role', true);
    if (name === 'tiertesterrole') state.testerRoleId = selected.id;
    else state.pingRoleId = selected.id;
    await addLog(client, interaction.guildId, state, name, interaction.user.id, { roleId: selected.id, roleName: selected.name });
    return interaction.reply({ content: `${name === 'tiertesterrole' ? 'Tier Tester' : 'Tier Test Ping'} role set to ${selected}.`, ephemeral: true });
  }

  if (name === 'ticketcategory') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can change the ticket category.', ephemeral: true });
    const selected = interaction.options.getChannel('category', true);
    if (selected.type !== ChannelType.GuildCategory) return interaction.reply({ content: 'Choose a category channel.', ephemeral: true });
    state.ticketCategoryId = selected.id;
    await addLog(client, interaction.guildId, state, 'ticket-category-updated', interaction.user.id, { categoryId: selected.id });
    return interaction.reply({ content: `Tier-test tickets will be created in ${selected}.`, ephemeral: true });
  }

  if (name === 'tiertestlimit') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can change the daily limit.', ephemeral: true });
    state.dailyLimit = interaction.options.getInteger('limit', true);
    await addLog(client, interaction.guildId, state, 'daily-limit-updated', interaction.user.id, { dailyLimit: state.dailyLimit });
    return interaction.reply({ content: `Daily announcement limit set to **${state.dailyLimit}** per tester.`, ephemeral: true });
  }

  if (name === 'tiertest') {
    if (!tester) return interaction.reply({ content: 'Only configured Tier Testers can publish tier tests.', ephemeral: true });
    if (!state.pingRoleId) return interaction.reply({ content: 'Configure the ping role first with /tiertestpingrole.', ephemeral: true });
    if (!state.ticketCategoryId || !state.testerRoleId) return interaction.reply({ content: 'Configure the ticket category and tester role first.', ephemeral: true });
    const gamemode = interaction.options.getString('gamemode', true);
    const max = interaction.options.getInteger('ticket', true);
    const today = dayKey();
    state.dailyUsage[today] ||= {};
    const used = state.dailyUsage[today][interaction.user.id] || 0;
    if (used >= state.dailyLimit) return interaction.reply({ content: `You have reached today's limit of ${state.dailyLimit} announcements.`, ephemeral: true });
    const testerMember = await interaction.guild.members.fetch(interaction.user.id);
    const testerTierRole = testerMember.roles.cache
      .filter(role => tierChoices.includes(role.name.trim().toUpperCase()))
      .sort((a, b) => b.position - a.position)
      .first();
    const test = {
      id: `${Date.now()}-${interaction.id}`, guildId: interaction.guildId, hostId: interaction.user.id,
      gamemode, max, count: 0, closed: false, createdAt: new Date().toISOString(),
      testerTier: testerTierRole?.name.trim().toUpperCase() || null,
      announcementChannelId: interaction.channelId, announcementMessageId: null, ticketChannels: []
    };
    const message = await interaction.reply({ content: `<@&${state.pingRoleId}>`, embeds: [testEmbed(test, client)], components: testRows(test), allowedMentions: { roles: [state.pingRoleId] }, fetchReply: true });
    test.announcementMessageId = message.id;
    state.tests[test.id] = test;
    state.dailyUsage[today][interaction.user.id] = used + 1;
    for (const date of Object.keys(state.dailyUsage)) if (date !== today) delete state.dailyUsage[date];
    await addLog(client, interaction.guildId, state, 'tier-test-created', interaction.user.id, { testId: test.id, gamemode, ticketLimit: max, announcementMessageId: message.id, announcementChannelId: interaction.channelId });
    return;
  }

  if (name === 'givetier') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can submit results.', ephemeral: true });
    const testee = interaction.options.getUser('testee', true);
    const gamemode = interaction.options.getString('gamemode', true);
    const tier = interaction.options.getString('tier', true).trim().toUpperCase();
    const score = interaction.options.getString('score', true).trim();
    const comment = interaction.options.getString('comment', true).trim();
    if (!/^\d{1,2}\s*-\s*\d{1,2}$/.test(score)) return interaction.reply({ content: 'Score must use the format **5-3** (two numbers separated by a hyphen).', ephemeral: true });
    if (!comment || comment.length > 800) return interaction.reply({ content: 'Comment must be between 1 and 800 characters.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    const roleName = `${gamemode} ${tier}`;
    const targetRole = interaction.guild.roles.cache.find(r => r.name.toLowerCase() === roleName.toLowerCase());
    if (!targetRole) return interaction.editReply({ content: `Role **${roleName}** was not found.` });
    if (targetRole.position >= interaction.guild.members.me.roles.highest.position) return interaction.editReply({ content: 'Move the tier role below the bot’s highest role first.' });
    const member = await interaction.guild.members.fetch(testee.id);
    const tierOrder = ['HT1', 'LT1', 'HT2', 'LT2', 'HT3', 'LT3', 'HT4', 'LT4', 'HT5', 'LT5'];
    const previousResults = state.logs.filter(entry =>
      entry?.type === 'tier-result'
      && String(entry.testeeId) === String(testee.id)
      && String(entry.gamemode).toLowerCase() === gamemode.toLowerCase()
      && tierOrder.includes(String(entry.tier).toUpperCase())
    );
    const previousBestTier = previousResults.reduce((best, entry) => {
      const candidate = String(entry.tier).toUpperCase();
      return !best || tierOrder.indexOf(candidate) < tierOrder.indexOf(best) ? candidate : best;
    }, null);
    let peakRoleMessage = '';
    if (previousBestTier && tierOrder.indexOf(tier) > tierOrder.indexOf(previousBestTier)) {
      const peakRoleName = `Peak ${previousBestTier} ${gamemode}`;
      const peakRole = interaction.guild.roles.cache.find(role => role.name.toLowerCase() === peakRoleName.toLowerCase());
      if (!peakRole) {
        peakRoleMessage = ` Peak role **${peakRoleName}** is missing; run /peakrolescreate first.`;
      } else if (peakRole.position >= interaction.guild.members.me.roles.highest.position) {
        peakRoleMessage = ` Peak role **${peakRoleName}** is above the bot's highest role, so it could not be assigned.`;
      } else {
        const oldPeakRoles = interaction.guild.roles.cache.filter(role =>
          role.name.toLowerCase().startsWith('peak ')
          && role.name.toLowerCase().endsWith(` ${gamemode.toLowerCase()}`)
          && role.id !== peakRole.id
          && member.roles.cache.has(role.id)
        );
        if (oldPeakRoles.size) await member.roles.remove([...oldPeakRoles.keys()], 'Updating peak tier');
        if (!member.roles.cache.has(peakRole.id)) await member.roles.add(peakRole, 'Player dropped below their previous best tier');
        peakRoleMessage = ` Peak achieved: **${peakRoleName}**.`;
      }
    }
    const oldRoles = interaction.guild.roles.cache.filter(r => r.name.startsWith(`${gamemode} `) && r.id !== targetRole.id && member.roles.cache.has(r.id));
    if (oldRoles.size) await member.roles.remove([...oldRoles.keys()], 'Updated tier-test result');
    if (!member.roles.cache.has(targetRole.id)) await member.roles.add(targetRole, 'Tier-test result');
    const resultEmbed = new EmbedBuilder()
      .setColor(0xFFD400)
      .setAuthor({
        name: 'IBABW • Tier Testing',
        ...(client?.user ? { iconURL: client.user.displayAvatarURL({ size: 128 }) } : {})
      })
      .setTitle(`⚔️  Tier Result · ${gamemode}`)
      .setDescription(`🏆 **${testee.tag}** has received a new tier result.`)
      .addFields(
        { name: '🧑‍⚖️  Tester', value: `<@${interaction.user.id}>`, inline: true },
        { name: '🎮  Gamemode', value: `**${gamemode}**`, inline: true },
        { name: '🏅  Tier', value: `**${tier}**`, inline: true },
        { name: '📊  Score', value: `**${score.replace(/\s+/g, '')}**`, inline: true },
        { name: '👤  Testee', value: `<@${testee.id}>`, inline: true },
        { name: '💬  Comment', value: comment.slice(0, 1024) }
      )
      .setThumbnail(client?.user?.displayAvatarURL({ size: 128 }) || null)
      .setFooter({ text: 'IBABW  •  Tier Testing' })
      .setTimestamp();
    await interaction.channel.send({ embeds: [resultEmbed], allowedMentions: { users: [...new Set([testee.id, interaction.user.id])] } });
    const resultLog = await addLog(client, interaction.guildId, state, 'tier-result', interaction.user.id, {
      testeeId: testee.id, testeeTag: testee.tag, gamemode, tier, score: score.replace(/\s+/g, ''),
      ticketChannelId: interaction.channelId, roleId: targetRole.id,
      roleName: targetRole.name, previousTierRoles: oldRoles.map(r => r.id), comment
    });
    try {
      const modeMap = { Sword: 'Sword', Enchant: 'Enchant', Pot: 'Pot', Soup: 'Soup', UHC: 'UHC', Hole: 'Hole', Skywars: 'SWS', Bedwars: 'BWS', SWS: 'SWS', BWS: 'BWS', Combo: 'Combo' };
      const normalizedGamemode = modeMap[gamemode];
      const resultTime = Date.parse(resultLog.timestamp || new Date().toISOString());
      const matchingTickets = state.logs.filter(entry =>
        entry?.type === 'ticket-created'
        && modeMap[entry.gamemode] === normalizedGamemode
        && entry.region
        && Date.parse(entry.timestamp || 0) <= resultTime
      );
      // Match by the exact ticket channel first; older tickets fall back to their opener.
      const newestFirst = (a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0);
      const regionEntry = matchingTickets.filter(entry => String(entry.ticketChannelId || '') === String(interaction.channelId)).sort(newestFirst)[0]
        || matchingTickets.filter(entry => String(entry.actorId) === String(testee.id)).sort(newestFirst)[0];
      if (regionEntry && regionEntry.ticketChannelId) {
        resultLog.ticketChannelId = regionEntry.ticketChannelId;
        await saveState(client, interaction.guildId, state);
      }
      const recordsKey = 'guild:' + interaction.guildId + ':ibabw:tier-records:v1';
      const stored = await client.db.get(recordsKey, { version: 1, records: [] });
      const records = Array.isArray(stored?.records) ? stored.records : [];
      records.push({
        id: String(resultLog.id),
        sourceLogId: String(resultLog.id),
        guildId: String(interaction.guildId),
        playerId: String(testee.id),
        player: String(testee.tag),
        gamemode: normalizedGamemode || gamemode,
        tier,
        score: score.replace(/\s+/g, ''),
        region: String(testee.id) === '1480595747366768790' ? 'AF' : String(regionEntry?.region || '').trim().toUpperCase(),
        testerId: String(interaction.user.id),
        updatedAt: resultLog.timestamp || new Date().toISOString(),
        comment
      });
      await client.db.set(recordsKey, { version: 1, records });
    } catch (storageError) {
      console.error('Tier result was logged but could not be copied into permanent tier storage; startup migration will retry:', storageError);
    }
    return interaction.editReply({ content: `Assigned **${roleName}** to ${testee} and posted the result.${peakRoleMessage}` });
  }

  if (name === 'blacklist') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can manage the blacklist.', ephemeral: true });
    const action = interaction.options.getString('action', true);
    const target = interaction.options.getUser('user');
    if (action === 'list') {
      const ids = [...new Set([...state.blacklistedUsers, ...Object.keys(state.blacklistEntries)])].filter(id => isBlacklisted(state, id));
      const lines = ids.slice(0, 25).map(id => { const e = state.blacklistEntries[id] || {}; return `• <@${id}> — ${e.reason || 'No reason'} — ${e.expiresAt ? `<t:${Math.floor(e.expiresAt / 1000)}:R>` : 'Permanent'}`; });
      return interaction.reply({ content: lines.length ? `**Blacklisted users**\n${lines.join('\n')}` : 'The blacklist is empty.', ephemeral: true, allowedMentions: { users: [] } });
    }
    if (!target) return interaction.reply({ content: 'Select a user for this action.', ephemeral: true });
    if (action === 'add') {
      if (isBlacklisted(state, target.id)) return interaction.reply({ content: 'That user is already blacklisted.', ephemeral: true });
      const reason = (interaction.options.getString('reason') || 'No reason provided').slice(0, 500);
      const hours = interaction.options.getInteger('duration_hours');
      const expiresAt = hours ? Date.now() + hours * 3600000 : null;
      state.blacklistedUsers = [...new Set([...state.blacklistedUsers, target.id])];
      state.blacklistEntries[target.id] = { reason, addedBy: interaction.user.id, addedAt: Date.now(), expiresAt };
      await addLog(client, interaction.guildId, state, 'blacklist-add', interaction.user.id, { userId: target.id, reason, expiresAt });
      return interaction.reply({ content: `Blacklisted ${target}. ${expiresAt ? `Expires <t:${Math.floor(expiresAt / 1000)}:R>.` : 'Permanent.'}`, ephemeral: true });
    }
    if (action === 'remove') {
      if (!isBlacklisted(state, target.id)) return interaction.reply({ content: 'That user is not blacklisted.', ephemeral: true });
      state.blacklistedUsers = state.blacklistedUsers.filter(id => id !== target.id);
      delete state.blacklistEntries[target.id];
      await addLog(client, interaction.guildId, state, 'blacklist-remove', interaction.user.id, { userId: target.id });
      return interaction.reply({ content: `Removed ${target} from the blacklist.`, ephemeral: true });
    }
  }

  if (name === 'tiertestinglogs' || name === 'tierhistory') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can view these logs.', ephemeral: true });
    const target = name === 'tierhistory' ? (interaction.options.getUser('user') || interaction.user) : null;
    let entries = state.logs.slice();
    if (name === 'tierhistory') entries = entries.filter(e => e.type === 'tier-result' && e.testeeId === target.id);
    else {
      const filter = interaction.options.getString('type');
      if (filter) entries = entries.filter(e => e.type.toLowerCase().includes(filter.toLowerCase()));
    }
    const limit = name === 'tierhistory' ? 20 : (interaction.options.getInteger('limit') || 10);
    entries = entries.slice(-limit).reverse();
    if (!entries.length) return interaction.reply({ content: 'No matching tier-testing records were found.', ephemeral: true });
    const embed = new EmbedBuilder().setColor(0x5865f2)
      .setTitle(name === 'tierhistory' ? `Tier history — ${target.tag}` : 'Tier Testing Audit Log')
      .setDescription(entries.map(e => {
        const stamp = Math.floor(new Date(e.timestamp).getTime() / 1000);
        const actor = e.actorId ? `<@${e.actorId}>` : 'Unknown actor';
        if (e.type === 'tier-result') return `**${e.gamemode} ${e.tier}** · <@${e.testeeId}>\nScore: **${e.score || 'Not recorded'}**\nTester: ${actor} · <t:${stamp}:R>\n${e.comment || 'No comment'}\nID: \`${e.id}\``;
        const details = [e.gamemode, e.tier, e.reason, e.dailyLimit ? `Limit: ${e.dailyLimit}` : null, e.ticketChannelId ? `Ticket: <#${e.ticketChannelId}>` : null].filter(Boolean).join(' · ');
        return `**${e.type}** · ${actor} · <t:${stamp}:R>${details ? `\n${details}` : ''}\nID: \`${e.id}\``;
      }).join('\n\n').slice(0, 4000))
      .setFooter({ text: `${entries.length} entries shown · Newest first · Stored in PostgreSQL` });
    return interaction.reply({ embeds: [embed], ephemeral: true, allowedMentions: { users: [] } });
  }

  if (name === 'closetest') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can close tests.', ephemeral: true });
    const messageId = interaction.options.getString('message_id', true).trim();
    const test = Object.values(state.tests).find(t => t.guildId === interaction.guildId && t.announcementMessageId === messageId);
    if (!test) return interaction.reply({ content: 'No matching test announcement was found.', ephemeral: true });
    test.closed = true;
    await addLog(client, interaction.guildId, state, 'tier-test-closed', interaction.user.id, { testId: test.id, gamemode: test.gamemode, announcementMessageId: messageId });
    await refreshTest(client, test).catch(() => {});
    return interaction.reply({ content: 'Tier test closed.', ephemeral: true });
  }

  if (name === 'reseteveryonetier') {
    if (!isBotOwner(interaction.user.id)) return interaction.reply({ content: 'Only the bot owner can use this command.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    const tierRoles = interaction.guild.roles.cache.filter(r => GAMEMODES.some(mode => r.name.startsWith(`${mode} `)));
    if (!tierRoles.size) return interaction.editReply('No tier roles were found.');
    const members = await interaction.guild.members.fetch();
    const targets = [...members.values()].filter(m => !m.user.bot && m.roles.cache.some(r => tierRoles.has(r.id)));
    let updated = 0, removed = 0, failed = 0;
    for (let i = 0; i < targets.length; i += 5) {
      const results = await Promise.all(targets.slice(i, i + 5).map(async member => {
        const roles = member.roles.cache.filter(r => tierRoles.has(r.id));
        try { await member.roles.remove(roles, 'Server-wide tier reset'); return roles.size; }
        catch { failed++; return 0; }
      }));
      for (const count of results) if (count) { updated++; removed += count; }
    }
    await addLog(client, interaction.guildId, state, 'server-tier-reset', interaction.user.id, { membersUpdated: updated, rolesRemoved: removed, failures: failed });
    return interaction.editReply(`Reset complete.\nMembers updated: **${updated}**\nRoles removed: **${removed}**\nFailures: **${failed}**`);
  }
}

async function handleButton(interaction, client, args) {
  const [action, testId] = args;
  const guildId = interaction.guildId;
  if (!guildId) return;
  const state = await loadState(client, guildId);

  if (interaction.customId.startsWith('ticket:')) {
    const [ticketAction, channelId] = args;
    const ticketChannel = interaction.channel;
    if (!ticketChannel || ticketChannel.id !== channelId || !ticketChannel.topic?.startsWith('IBABW Tier ticket |')) return interaction.reply({ content: 'Invalid tier ticket.', ephemeral: true });
    if (!isTester(interaction, state)) return interaction.reply({ content: 'Only Tier Testers can manage tickets.', ephemeral: true });
    if (ticketAction === 'close') {
      const openerId = ticketChannel.topic.match(/Opener: (\d+)/)?.[1];
      if (openerId) await ticketChannel.permissionOverwrites.edit(openerId, { SendMessages: false });
      await addLog(client, guildId, state, 'ticket-locked', interaction.user.id, { ticketChannelId: ticketChannel.id });
      return interaction.reply({ content: 'Ticket locked. Messages are preserved.' });
    }
    if (ticketAction === 'delete') {
      await interaction.deferReply({ ephemeral: true });
      const content = await transcript(ticketChannel);
      const fileName = `${ticketChannel.name}-${ticketChannel.id}.txt`;
      const attachment = new AttachmentBuilder(Buffer.from(content, 'utf8'), { name: fileName });
      const logChannelId = state.logsChannelId;
      if (!logChannelId) {
        return interaction.editReply({
          content: 'Transcript archive is not configured. The ticket was left open; run /tiertestinglogschannel and select a channel before deleting tickets.',
          files: [attachment]
        });
      }

      const logChannel = await client.channels.fetch(logChannelId).catch(() => null);
      if (!logChannel?.isTextBased() || typeof logChannel.send !== 'function') {
        return interaction.editReply({
          content: 'The configured transcript channel is unavailable. The ticket was left open; here is the transcript so it is not lost.',
          files: [new AttachmentBuilder(Buffer.from(content, 'utf8'), { name: fileName })]
        });
      }

      try {
        await logChannel.send({
          content: `Tier ticket transcript: **#${ticketChannel.name}** · closed by <@${interaction.user.id}>`,
          files: [attachment],
          allowedMentions: { users: [interaction.user.id] }
        });
      } catch (archiveError) {
        logger.error('Failed to archive tier ticket transcript; leaving ticket intact.', {
          guildId, channelId: ticketChannel.id, error: archiveError
        });
        return interaction.editReply({
          content: 'Transcript upload failed. The ticket was left open; here is the transcript so it is not lost.',
          files: [new AttachmentBuilder(Buffer.from(content, 'utf8'), { name: fileName })]
        });
      }

      await addLog(client, guildId, state, 'ticket-transcript-created', interaction.user.id, { ticketChannelId: ticketChannel.id, transcriptFile: fileName });
      await ticketChannel.delete(`Tier ticket closed by ${interaction.user.tag}`);
      return interaction.editReply({ content: 'Ticket deleted and transcript successfully archived.' });
    }
    return;
  }

  const test = state.tests[testId];
  if (!test || test.guildId !== guildId) return interaction.reply({ content: 'This tier test is no longer available.', ephemeral: true });
  if (action === 'close') {
    if (!isTester(interaction, state)) return interaction.reply({ content: 'Only Tier Testers can close a test.', ephemeral: true });
    test.closed = true;
    await addLog(client, guildId, state, 'tier-test-closed', interaction.user.id, { testId, gamemode: test.gamemode });
    await refreshTest(client, test).catch(() => {});
    return interaction.reply({ content: 'Tier test closed.', ephemeral: true });
  }
  if (action !== 'open') return;
  if (isBlacklisted(state, interaction.user.id)) return interaction.reply({ content: 'You are blacklisted from opening tier-test tickets.', ephemeral: true });
  const cooldown = remainingCooldown(state, interaction.user.id, test.gamemode);
  if (cooldown) return interaction.reply({ content: `Wait **${formatDuration(cooldown)}** before opening another ${test.gamemode} ticket.`, ephemeral: true });
  if (!state.ticketCategoryId || !state.testerRoleId) return interaction.reply({ content: 'Tier ticket setup is incomplete. Ask an administrator or Tier Tester to configure it.', ephemeral: true });
  const category = interaction.guild.channels.cache.get(state.ticketCategoryId);
  if (!category || category.type !== ChannelType.GuildCategory) return interaction.reply({ content: 'The configured ticket category no longer exists.', ephemeral: true });
  if (test.closed || test.count >= test.max) return interaction.reply({ content: 'This test is closed or full.', ephemeral: true });
  const modal = new ModalBuilder().setCustomId(`ibabw:ign:${test.id}`).setTitle('Open Tier Test Ticket');
  const modalRows = [
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('ign').setLabel('Full in-game name').setPlaceholder('Enter your Bloxd.io username').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(50)
    )
  ];
  if (process.env.GUILD_ID && interaction.guildId === process.env.GUILD_ID) {
    modalRows.push(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('region').setLabel('Region').setPlaceholder('EU, NA, AS, etc.').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30)
    ));
  }
  modal.addComponents(...modalRows);
  return interaction.showModal(modal);
}

async function handleModal(interaction, client, args) {
  const [action, testId] = args;
  if (action !== 'ign') return;
  const state = await loadState(client, interaction.guildId);
  const test = state.tests[testId];
  if (!test || test.guildId !== interaction.guildId) return interaction.reply({ content: 'This tier test is no longer available.', ephemeral: true });
  if (isBlacklisted(state, interaction.user.id)) return interaction.reply({ content: 'You are blacklisted from opening tier-test tickets.', ephemeral: true });
  const cooldown = remainingCooldown(state, interaction.user.id, test.gamemode);
  if (cooldown) return interaction.reply({ content: `Wait **${formatDuration(cooldown)}** before opening another ${test.gamemode} ticket.`, ephemeral: true });
  if (test.closed || test.count >= test.max) return interaction.reply({ content: 'This test is closed or full.', ephemeral: true });
  const ign = interaction.fields.getTextInputValue('ign').trim();
  const region = process.env.GUILD_ID && interaction.guildId === process.env.GUILD_ID
    ? (interaction.user.id === '1480595747366768790'
      ? 'AF'
      : interaction.fields.getTextInputValue('region').trim())
    : null;
  if (!ign) return interaction.reply({ content: 'Enter your in-game name.', ephemeral: true });
  if (process.env.GUILD_ID && interaction.guildId === process.env.GUILD_ID && !region) {
    return interaction.reply({ content: 'Enter your region.', ephemeral: true });
  }
  try { await createTicket(interaction, client, state, test, ign, region); }
  catch (error) {
    return interaction.editReply({ content: 'Ticket creation failed. The slot was released; please try again or contact a Tier Tester.' }).catch(() => {});
  }
}

export async function registerTierTestingInteractions(client) {
  client.buttons.set('ibabw', { name: 'ibabw', execute: handleButton });
  client.buttons.set('ticket', { name: 'ticket', execute: handleButton });
  client.modals.set('ibabw', { name: 'ibabw', execute: handleModal });
}

export default commands;, '<@') });
    } catch (error) {
      logger.error('Manual Peak tier assignment failed:', error);
      return interaction.editReply({ content: 'I could not assign that Peak role. Check the bot role hierarchy and Manage Roles permission.' });
    }
  }

  if (name === 'tiertestinglogschannel') {
    if (!admin) return interaction.reply({ content: 'Only server administrators can configure the tier-testing log channel.', ephemeral: true });
    const selected = interaction.options.getChannel('channel', true);
    if (!selected.isTextBased() || typeof selected.send !== 'function') return interaction.reply({ content: 'Choose a text channel.', ephemeral: true });
    state.logsChannelId = selected.id;
    await saveState(client, interaction.guildId, state);
    await addLog(client, interaction.guildId, state, 'logs-channel-updated', interaction.user.id, { channelId: selected.id, channelName: selected.name });
    return interaction.reply({ content: `Tier-testing audit logs will now be posted in ${selected}.`, ephemeral: true });
  }

  if (name === 'tiertesterrole' || name === 'tiertestpingrole') {
    if (!admin) return interaction.reply({ content: 'Only server administrators can configure this role.', ephemeral: true });
    const selected = interaction.options.getRole('role', true);
    if (name === 'tiertesterrole') state.testerRoleId = selected.id;
    else state.pingRoleId = selected.id;
    await addLog(client, interaction.guildId, state, name, interaction.user.id, { roleId: selected.id, roleName: selected.name });
    return interaction.reply({ content: `${name === 'tiertesterrole' ? 'Tier Tester' : 'Tier Test Ping'} role set to ${selected}.`, ephemeral: true });
  }

  if (name === 'ticketcategory') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can change the ticket category.', ephemeral: true });
    const selected = interaction.options.getChannel('category', true);
    if (selected.type !== ChannelType.GuildCategory) return interaction.reply({ content: 'Choose a category channel.', ephemeral: true });
    state.ticketCategoryId = selected.id;
    await addLog(client, interaction.guildId, state, 'ticket-category-updated', interaction.user.id, { categoryId: selected.id });
    return interaction.reply({ content: `Tier-test tickets will be created in ${selected}.`, ephemeral: true });
  }

  if (name === 'tiertestlimit') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can change the daily limit.', ephemeral: true });
    state.dailyLimit = interaction.options.getInteger('limit', true);
    await addLog(client, interaction.guildId, state, 'daily-limit-updated', interaction.user.id, { dailyLimit: state.dailyLimit });
    return interaction.reply({ content: `Daily announcement limit set to **${state.dailyLimit}** per tester.`, ephemeral: true });
  }

  if (name === 'tiertest') {
    if (!tester) return interaction.reply({ content: 'Only configured Tier Testers can publish tier tests.', ephemeral: true });
    if (!state.pingRoleId) return interaction.reply({ content: 'Configure the ping role first with /tiertestpingrole.', ephemeral: true });
    if (!state.ticketCategoryId || !state.testerRoleId) return interaction.reply({ content: 'Configure the ticket category and tester role first.', ephemeral: true });
    const gamemode = interaction.options.getString('gamemode', true);
    const max = interaction.options.getInteger('ticket', true);
    const today = dayKey();
    state.dailyUsage[today] ||= {};
    const used = state.dailyUsage[today][interaction.user.id] || 0;
    if (used >= state.dailyLimit) return interaction.reply({ content: `You have reached today's limit of ${state.dailyLimit} announcements.`, ephemeral: true });
    const testerMember = await interaction.guild.members.fetch(interaction.user.id);
    const testerTierRole = testerMember.roles.cache
      .filter(role => tierChoices.includes(role.name.trim().toUpperCase()))
      .sort((a, b) => b.position - a.position)
      .first();
    const test = {
      id: `${Date.now()}-${interaction.id}`, guildId: interaction.guildId, hostId: interaction.user.id,
      gamemode, max, count: 0, closed: false, createdAt: new Date().toISOString(),
      testerTier: testerTierRole?.name.trim().toUpperCase() || null,
      announcementChannelId: interaction.channelId, announcementMessageId: null, ticketChannels: []
    };
    const message = await interaction.reply({ content: `<@&${state.pingRoleId}>`, embeds: [testEmbed(test, client)], components: testRows(test), allowedMentions: { roles: [state.pingRoleId] }, fetchReply: true });
    test.announcementMessageId = message.id;
    state.tests[test.id] = test;
    state.dailyUsage[today][interaction.user.id] = used + 1;
    for (const date of Object.keys(state.dailyUsage)) if (date !== today) delete state.dailyUsage[date];
    await addLog(client, interaction.guildId, state, 'tier-test-created', interaction.user.id, { testId: test.id, gamemode, ticketLimit: max, announcementMessageId: message.id, announcementChannelId: interaction.channelId });
    return;
  }

  if (name === 'givetier') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can submit results.', ephemeral: true });
    const testee = interaction.options.getUser('testee', true);
    const gamemode = interaction.options.getString('gamemode', true);
    const tier = interaction.options.getString('tier', true).trim().toUpperCase();
    const score = interaction.options.getString('score', true).trim();
    const comment = interaction.options.getString('comment', true).trim();
    if (!/^\d{1,2}\s*-\s*\d{1,2}$/.test(score)) return interaction.reply({ content: 'Score must use the format **5-3** (two numbers separated by a hyphen).', ephemeral: true });
    if (!comment || comment.length > 800) return interaction.reply({ content: 'Comment must be between 1 and 800 characters.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    const roleName = `${gamemode} ${tier}`;
    const targetRole = interaction.guild.roles.cache.find(r => r.name.toLowerCase() === roleName.toLowerCase());
    if (!targetRole) return interaction.editReply({ content: `Role **${roleName}** was not found.` });
    if (targetRole.position >= interaction.guild.members.me.roles.highest.position) return interaction.editReply({ content: 'Move the tier role below the bot’s highest role first.' });
    const member = await interaction.guild.members.fetch(testee.id);
    const tierOrder = ['HT1', 'LT1', 'HT2', 'LT2', 'HT3', 'LT3', 'HT4', 'LT4', 'HT5', 'LT5'];
    const previousResults = state.logs.filter(entry =>
      entry?.type === 'tier-result'
      && String(entry.testeeId) === String(testee.id)
      && String(entry.gamemode).toLowerCase() === gamemode.toLowerCase()
      && tierOrder.includes(String(entry.tier).toUpperCase())
    );
    const previousBestTier = previousResults.reduce((best, entry) => {
      const candidate = String(entry.tier).toUpperCase();
      return !best || tierOrder.indexOf(candidate) < tierOrder.indexOf(best) ? candidate : best;
    }, null);
    let peakRoleMessage = '';
    if (previousBestTier && tierOrder.indexOf(tier) > tierOrder.indexOf(previousBestTier)) {
      const peakRoleName = `Peak ${previousBestTier} ${gamemode}`;
      const peakRole = interaction.guild.roles.cache.find(role => role.name.toLowerCase() === peakRoleName.toLowerCase());
      if (!peakRole) {
        peakRoleMessage = ` Peak role **${peakRoleName}** is missing; run /peakrolescreate first.`;
      } else if (peakRole.position >= interaction.guild.members.me.roles.highest.position) {
        peakRoleMessage = ` Peak role **${peakRoleName}** is above the bot's highest role, so it could not be assigned.`;
      } else {
        const oldPeakRoles = interaction.guild.roles.cache.filter(role =>
          role.name.toLowerCase().startsWith('peak ')
          && role.name.toLowerCase().endsWith(` ${gamemode.toLowerCase()}`)
          && role.id !== peakRole.id
          && member.roles.cache.has(role.id)
        );
        if (oldPeakRoles.size) await member.roles.remove([...oldPeakRoles.keys()], 'Updating peak tier');
        if (!member.roles.cache.has(peakRole.id)) await member.roles.add(peakRole, 'Player dropped below their previous best tier');
        peakRoleMessage = ` Peak achieved: **${peakRoleName}**.`;
      }
    }
    const oldRoles = interaction.guild.roles.cache.filter(r => r.name.startsWith(`${gamemode} `) && r.id !== targetRole.id && member.roles.cache.has(r.id));
    if (oldRoles.size) await member.roles.remove([...oldRoles.keys()], 'Updated tier-test result');
    if (!member.roles.cache.has(targetRole.id)) await member.roles.add(targetRole, 'Tier-test result');
    const resultEmbed = new EmbedBuilder()
      .setColor(0xFFD400)
      .setAuthor({
        name: 'IBABW • Tier Testing',
        ...(client?.user ? { iconURL: client.user.displayAvatarURL({ size: 128 }) } : {})
      })
      .setTitle(`⚔️  Tier Result · ${gamemode}`)
      .setDescription(`🏆 **${testee.tag}** has received a new tier result.`)
      .addFields(
        { name: '🧑‍⚖️  Tester', value: `<@${interaction.user.id}>`, inline: true },
        { name: '🎮  Gamemode', value: `**${gamemode}**`, inline: true },
        { name: '🏅  Tier', value: `**${tier}**`, inline: true },
        { name: '📊  Score', value: `**${score.replace(/\s+/g, '')}**`, inline: true },
        { name: '👤  Testee', value: `<@${testee.id}>`, inline: true },
        { name: '💬  Comment', value: comment.slice(0, 1024) }
      )
      .setThumbnail(client?.user?.displayAvatarURL({ size: 128 }) || null)
      .setFooter({ text: 'IBABW  •  Tier Testing' })
      .setTimestamp();
    await interaction.channel.send({ embeds: [resultEmbed], allowedMentions: { users: [...new Set([testee.id, interaction.user.id])] } });
    const resultLog = await addLog(client, interaction.guildId, state, 'tier-result', interaction.user.id, {
      testeeId: testee.id, testeeTag: testee.tag, gamemode, tier, score: score.replace(/\s+/g, ''),
      ticketChannelId: interaction.channelId, roleId: targetRole.id,
      roleName: targetRole.name, previousTierRoles: oldRoles.map(r => r.id), comment
    });
    try {
      const modeMap = { Sword: 'Sword', Enchant: 'Enchant', Pot: 'Pot', Soup: 'Soup', UHC: 'UHC', Hole: 'Hole', Skywars: 'SWS', Bedwars: 'BWS', SWS: 'SWS', BWS: 'BWS', Combo: 'Combo' };
      const normalizedGamemode = modeMap[gamemode];
      const resultTime = Date.parse(resultLog.timestamp || new Date().toISOString());
      const matchingTickets = state.logs.filter(entry =>
        entry?.type === 'ticket-created'
        && modeMap[entry.gamemode] === normalizedGamemode
        && entry.region
        && Date.parse(entry.timestamp || 0) <= resultTime
      );
      // Match by the exact ticket channel first; older tickets fall back to their opener.
      const newestFirst = (a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0);
      const regionEntry = matchingTickets.filter(entry => String(entry.ticketChannelId || '') === String(interaction.channelId)).sort(newestFirst)[0]
        || matchingTickets.filter(entry => String(entry.actorId) === String(testee.id)).sort(newestFirst)[0];
      if (regionEntry && regionEntry.ticketChannelId) {
        resultLog.ticketChannelId = regionEntry.ticketChannelId;
        await saveState(client, interaction.guildId, state);
      }
      const recordsKey = 'guild:' + interaction.guildId + ':ibabw:tier-records:v1';
      const stored = await client.db.get(recordsKey, { version: 1, records: [] });
      const records = Array.isArray(stored?.records) ? stored.records : [];
      records.push({
        id: String(resultLog.id),
        sourceLogId: String(resultLog.id),
        guildId: String(interaction.guildId),
        playerId: String(testee.id),
        player: String(testee.tag),
        gamemode: normalizedGamemode || gamemode,
        tier,
        score: score.replace(/\s+/g, ''),
        region: String(testee.id) === '1480595747366768790' ? 'AF' : String(regionEntry?.region || '').trim().toUpperCase(),
        testerId: String(interaction.user.id),
        updatedAt: resultLog.timestamp || new Date().toISOString(),
        comment
      });
      await client.db.set(recordsKey, { version: 1, records });
    } catch (storageError) {
      console.error('Tier result was logged but could not be copied into permanent tier storage; startup migration will retry:', storageError);
    }
    return interaction.editReply({ content: `Assigned **${roleName}** to ${testee} and posted the result.${peakRoleMessage}` });
  }

  if (name === 'blacklist') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can manage the blacklist.', ephemeral: true });
    const action = interaction.options.getString('action', true);
    const target = interaction.options.getUser('user');
    if (action === 'list') {
      const ids = [...new Set([...state.blacklistedUsers, ...Object.keys(state.blacklistEntries)])].filter(id => isBlacklisted(state, id));
      const lines = ids.slice(0, 25).map(id => { const e = state.blacklistEntries[id] || {}; return `• <@${id}> — ${e.reason || 'No reason'} — ${e.expiresAt ? `<t:${Math.floor(e.expiresAt / 1000)}:R>` : 'Permanent'}`; });
      return interaction.reply({ content: lines.length ? `**Blacklisted users**\n${lines.join('\n')}` : 'The blacklist is empty.', ephemeral: true, allowedMentions: { users: [] } });
    }
    if (!target) return interaction.reply({ content: 'Select a user for this action.', ephemeral: true });
    if (action === 'add') {
      if (isBlacklisted(state, target.id)) return interaction.reply({ content: 'That user is already blacklisted.', ephemeral: true });
      const reason = (interaction.options.getString('reason') || 'No reason provided').slice(0, 500);
      const hours = interaction.options.getInteger('duration_hours');
      const expiresAt = hours ? Date.now() + hours * 3600000 : null;
      state.blacklistedUsers = [...new Set([...state.blacklistedUsers, target.id])];
      state.blacklistEntries[target.id] = { reason, addedBy: interaction.user.id, addedAt: Date.now(), expiresAt };
      await addLog(client, interaction.guildId, state, 'blacklist-add', interaction.user.id, { userId: target.id, reason, expiresAt });
      return interaction.reply({ content: `Blacklisted ${target}. ${expiresAt ? `Expires <t:${Math.floor(expiresAt / 1000)}:R>.` : 'Permanent.'}`, ephemeral: true });
    }
    if (action === 'remove') {
      if (!isBlacklisted(state, target.id)) return interaction.reply({ content: 'That user is not blacklisted.', ephemeral: true });
      state.blacklistedUsers = state.blacklistedUsers.filter(id => id !== target.id);
      delete state.blacklistEntries[target.id];
      await addLog(client, interaction.guildId, state, 'blacklist-remove', interaction.user.id, { userId: target.id });
      return interaction.reply({ content: `Removed ${target} from the blacklist.`, ephemeral: true });
    }
  }

  if (name === 'tiertestinglogs' || name === 'tierhistory') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can view these logs.', ephemeral: true });
    const target = name === 'tierhistory' ? (interaction.options.getUser('user') || interaction.user) : null;
    let entries = state.logs.slice();
    if (name === 'tierhistory') entries = entries.filter(e => e.type === 'tier-result' && e.testeeId === target.id);
    else {
      const filter = interaction.options.getString('type');
      if (filter) entries = entries.filter(e => e.type.toLowerCase().includes(filter.toLowerCase()));
    }
    const limit = name === 'tierhistory' ? 20 : (interaction.options.getInteger('limit') || 10);
    entries = entries.slice(-limit).reverse();
    if (!entries.length) return interaction.reply({ content: 'No matching tier-testing records were found.', ephemeral: true });
    const embed = new EmbedBuilder().setColor(0x5865f2)
      .setTitle(name === 'tierhistory' ? `Tier history — ${target.tag}` : 'Tier Testing Audit Log')
      .setDescription(entries.map(e => {
        const stamp = Math.floor(new Date(e.timestamp).getTime() / 1000);
        const actor = e.actorId ? `<@${e.actorId}>` : 'Unknown actor';
        if (e.type === 'tier-result') return `**${e.gamemode} ${e.tier}** · <@${e.testeeId}>\nScore: **${e.score || 'Not recorded'}**\nTester: ${actor} · <t:${stamp}:R>\n${e.comment || 'No comment'}\nID: \`${e.id}\``;
        const details = [e.gamemode, e.tier, e.reason, e.dailyLimit ? `Limit: ${e.dailyLimit}` : null, e.ticketChannelId ? `Ticket: <#${e.ticketChannelId}>` : null].filter(Boolean).join(' · ');
        return `**${e.type}** · ${actor} · <t:${stamp}:R>${details ? `\n${details}` : ''}\nID: \`${e.id}\``;
      }).join('\n\n').slice(0, 4000))
      .setFooter({ text: `${entries.length} entries shown · Newest first · Stored in PostgreSQL` });
    return interaction.reply({ embeds: [embed], ephemeral: true, allowedMentions: { users: [] } });
  }

  if (name === 'closetest') {
    if (!tester) return interaction.reply({ content: 'Only Tier Testers can close tests.', ephemeral: true });
    const messageId = interaction.options.getString('message_id', true).trim();
    const test = Object.values(state.tests).find(t => t.guildId === interaction.guildId && t.announcementMessageId === messageId);
    if (!test) return interaction.reply({ content: 'No matching test announcement was found.', ephemeral: true });
    test.closed = true;
    await addLog(client, interaction.guildId, state, 'tier-test-closed', interaction.user.id, { testId: test.id, gamemode: test.gamemode, announcementMessageId: messageId });
    await refreshTest(client, test).catch(() => {});
    return interaction.reply({ content: 'Tier test closed.', ephemeral: true });
  }

  if (name === 'reseteveryonetier') {
    if (!isBotOwner(interaction.user.id)) return interaction.reply({ content: 'Only the bot owner can use this command.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    const tierRoles = interaction.guild.roles.cache.filter(r => GAMEMODES.some(mode => r.name.startsWith(`${mode} `)));
    if (!tierRoles.size) return interaction.editReply('No tier roles were found.');
    const members = await interaction.guild.members.fetch();
    const targets = [...members.values()].filter(m => !m.user.bot && m.roles.cache.some(r => tierRoles.has(r.id)));
    let updated = 0, removed = 0, failed = 0;
    for (let i = 0; i < targets.length; i += 5) {
      const results = await Promise.all(targets.slice(i, i + 5).map(async member => {
        const roles = member.roles.cache.filter(r => tierRoles.has(r.id));
        try { await member.roles.remove(roles, 'Server-wide tier reset'); return roles.size; }
        catch { failed++; return 0; }
      }));
      for (const count of results) if (count) { updated++; removed += count; }
    }
    await addLog(client, interaction.guildId, state, 'server-tier-reset', interaction.user.id, { membersUpdated: updated, rolesRemoved: removed, failures: failed });
    return interaction.editReply(`Reset complete.\nMembers updated: **${updated}**\nRoles removed: **${removed}**\nFailures: **${failed}**`);
  }
}

async function handleButton(interaction, client, args) {
  const [action, testId] = args;
  const guildId = interaction.guildId;
  if (!guildId) return;
  const state = await loadState(client, guildId);

  if (interaction.customId.startsWith('ticket:')) {
    const [ticketAction, channelId] = args;
    const ticketChannel = interaction.channel;
    if (!ticketChannel || ticketChannel.id !== channelId || !ticketChannel.topic?.startsWith('IBABW Tier ticket |')) return interaction.reply({ content: 'Invalid tier ticket.', ephemeral: true });
    if (!isTester(interaction, state)) return interaction.reply({ content: 'Only Tier Testers can manage tickets.', ephemeral: true });
    if (ticketAction === 'close') {
      const openerId = ticketChannel.topic.match(/Opener: (\d+)/)?.[1];
      if (openerId) await ticketChannel.permissionOverwrites.edit(openerId, { SendMessages: false });
      await addLog(client, guildId, state, 'ticket-locked', interaction.user.id, { ticketChannelId: ticketChannel.id });
      return interaction.reply({ content: 'Ticket locked. Messages are preserved.' });
    }
    if (ticketAction === 'delete') {
      await interaction.deferReply({ ephemeral: true });
      const content = await transcript(ticketChannel);
      const fileName = `${ticketChannel.name}-${ticketChannel.id}.txt`;
      const attachment = new AttachmentBuilder(Buffer.from(content, 'utf8'), { name: fileName });
      const logChannelId = state.logsChannelId;
      if (!logChannelId) {
        return interaction.editReply({
          content: 'Transcript archive is not configured. The ticket was left open; run /tiertestinglogschannel and select a channel before deleting tickets.',
          files: [attachment]
        });
      }

      const logChannel = await client.channels.fetch(logChannelId).catch(() => null);
      if (!logChannel?.isTextBased() || typeof logChannel.send !== 'function') {
        return interaction.editReply({
          content: 'The configured transcript channel is unavailable. The ticket was left open; here is the transcript so it is not lost.',
          files: [new AttachmentBuilder(Buffer.from(content, 'utf8'), { name: fileName })]
        });
      }

      try {
        await logChannel.send({
          content: `Tier ticket transcript: **#${ticketChannel.name}** · closed by <@${interaction.user.id}>`,
          files: [attachment],
          allowedMentions: { users: [interaction.user.id] }
        });
      } catch (archiveError) {
        logger.error('Failed to archive tier ticket transcript; leaving ticket intact.', {
          guildId, channelId: ticketChannel.id, error: archiveError
        });
        return interaction.editReply({
          content: 'Transcript upload failed. The ticket was left open; here is the transcript so it is not lost.',
          files: [new AttachmentBuilder(Buffer.from(content, 'utf8'), { name: fileName })]
        });
      }

      await addLog(client, guildId, state, 'ticket-transcript-created', interaction.user.id, { ticketChannelId: ticketChannel.id, transcriptFile: fileName });
      await ticketChannel.delete(`Tier ticket closed by ${interaction.user.tag}`);
      return interaction.editReply({ content: 'Ticket deleted and transcript successfully archived.' });
    }
    return;
  }

  const test = state.tests[testId];
  if (!test || test.guildId !== guildId) return interaction.reply({ content: 'This tier test is no longer available.', ephemeral: true });
  if (action === 'close') {
    if (!isTester(interaction, state)) return interaction.reply({ content: 'Only Tier Testers can close a test.', ephemeral: true });
    test.closed = true;
    await addLog(client, guildId, state, 'tier-test-closed', interaction.user.id, { testId, gamemode: test.gamemode });
    await refreshTest(client, test).catch(() => {});
    return interaction.reply({ content: 'Tier test closed.', ephemeral: true });
  }
  if (action !== 'open') return;
  if (isBlacklisted(state, interaction.user.id)) return interaction.reply({ content: 'You are blacklisted from opening tier-test tickets.', ephemeral: true });
  const cooldown = remainingCooldown(state, interaction.user.id, test.gamemode);
  if (cooldown) return interaction.reply({ content: `Wait **${formatDuration(cooldown)}** before opening another ${test.gamemode} ticket.`, ephemeral: true });
  if (!state.ticketCategoryId || !state.testerRoleId) return interaction.reply({ content: 'Tier ticket setup is incomplete. Ask an administrator or Tier Tester to configure it.', ephemeral: true });
  const category = interaction.guild.channels.cache.get(state.ticketCategoryId);
  if (!category || category.type !== ChannelType.GuildCategory) return interaction.reply({ content: 'The configured ticket category no longer exists.', ephemeral: true });
  if (test.closed || test.count >= test.max) return interaction.reply({ content: 'This test is closed or full.', ephemeral: true });
  const modal = new ModalBuilder().setCustomId(`ibabw:ign:${test.id}`).setTitle('Open Tier Test Ticket');
  const modalRows = [
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('ign').setLabel('Full in-game name').setPlaceholder('Enter your Bloxd.io username').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(50)
    )
  ];
  if (process.env.GUILD_ID && interaction.guildId === process.env.GUILD_ID) {
    modalRows.push(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('region').setLabel('Region').setPlaceholder('EU, NA, AS, etc.').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30)
    ));
  }
  modal.addComponents(...modalRows);
  return interaction.showModal(modal);
}

async function handleModal(interaction, client, args) {
  const [action, testId] = args;
  if (action !== 'ign') return;
  const state = await loadState(client, interaction.guildId);
  const test = state.tests[testId];
  if (!test || test.guildId !== interaction.guildId) return interaction.reply({ content: 'This tier test is no longer available.', ephemeral: true });
  if (isBlacklisted(state, interaction.user.id)) return interaction.reply({ content: 'You are blacklisted from opening tier-test tickets.', ephemeral: true });
  const cooldown = remainingCooldown(state, interaction.user.id, test.gamemode);
  if (cooldown) return interaction.reply({ content: `Wait **${formatDuration(cooldown)}** before opening another ${test.gamemode} ticket.`, ephemeral: true });
  if (test.closed || test.count >= test.max) return interaction.reply({ content: 'This test is closed or full.', ephemeral: true });
  const ign = interaction.fields.getTextInputValue('ign').trim();
  const region = process.env.GUILD_ID && interaction.guildId === process.env.GUILD_ID
    ? (interaction.user.id === '1480595747366768790'
      ? 'AF'
      : interaction.fields.getTextInputValue('region').trim())
    : null;
  if (!ign) return interaction.reply({ content: 'Enter your in-game name.', ephemeral: true });
  if (process.env.GUILD_ID && interaction.guildId === process.env.GUILD_ID && !region) {
    return interaction.reply({ content: 'Enter your region.', ephemeral: true });
  }
  try { await createTicket(interaction, client, state, test, ign, region); }
  catch (error) {
    return interaction.editReply({ content: 'Ticket creation failed. The slot was released; please try again or contact a Tier Tester.' }).catch(() => {});
  }
}

export async function registerTierTestingInteractions(client) {
  client.buttons.set('ibabw', { name: 'ibabw', execute: handleButton });
  client.buttons.set('ticket', { name: 'ticket', execute: handleButton });
  client.modals.set('ibabw', { name: 'ibabw', execute: handleModal });
}

export default commands;