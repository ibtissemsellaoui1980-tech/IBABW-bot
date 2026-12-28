import {
  PermissionFlagsBits,
  SlashCommandBuilder
} from 'discord.js';

const MAX_AVATAR_SIZE = 10 * 1024 * 1024;
const IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
]);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);

async function execute(interaction) {
  if (!interaction.inGuild()) {
    return interaction.reply({
      content: 'These commands can only be used inside a server.',
      ephemeral: true
    });
  }

  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    return interaction.reply({
      content: 'Only server administrators can change the bot profile.',
      ephemeral: true
    });
  }

  await interaction.deferReply({ ephemeral: true });

  try {
    if (interaction.commandName === 'changebotnick') {
      const nickname = interaction.options.getString('nickname');
      const value = nickname?.trim() || null;

      if (value && value.length > 32) {
        return interaction.editReply('The nickname cannot be longer than 32 characters.');
      }

      await interaction.guild.members.editMe({
        nick: value,
        reason: `Server bot nickname changed by ${interaction.user.tag}`
      });

      return interaction.editReply(
        value
          ? `Updated my nickname in **${interaction.guild.name}** to **${value}**.`
          : `Reset my nickname in **${interaction.guild.name}** to the default bot username.`
      );
    }


    if (interaction.commandName === 'changebotbanner') {
      const attachment = interaction.options.getAttachment('image');

      if (!attachment) {
        await interaction.client.rest.patch(
          `/guilds/${interaction.guild.id}/members/@me`,
          {
            body: { banner: null },
            reason: `Server bot banner reset by ${interaction.user.tag}`
          }
        );

        return interaction.editReply(
          `Reset my server profile banner in **${interaction.guild.name}** to the global bot banner.`
        );
      }

      if (attachment.size > MAX_AVATAR_SIZE) {
        return interaction.editReply('That image is too large. The maximum file size is 10 MB.');
      }

      const extension = attachment.name?.split('.').pop()?.toLowerCase();
      const declaredType = attachment.contentType?.split(';')[0].toLowerCase();
      if (
        (declaredType && !IMAGE_TYPES.has(declaredType)) ||
        (!declaredType && !IMAGE_EXTENSIONS.has(extension))
      ) {
        return interaction.editReply('Please upload a PNG, JPG, WEBP, or GIF image.');
      }

      const response = await fetch(attachment.url);
      if (!response.ok) {
        return interaction.editReply('I could not download that attachment. Please upload it again.');
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length || buffer.length > MAX_AVATAR_SIZE) {
        return interaction.editReply('The image is empty or exceeds the 10 MB size limit.');
      }

      const responseType = response.headers.get('content-type')?.split(';')[0].toLowerCase();
      if (responseType && !IMAGE_TYPES.has(responseType)) {
        return interaction.editReply('The attachment does not appear to be a supported image.');
      }

      const mimeType = responseType || declaredType || ({
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        webp: 'image/webp',
        gif: 'image/gif'
      })[extension];

      await interaction.client.rest.patch(
        `/guilds/${interaction.guild.id}/members/@me`,
        {
          body: {
            banner: `data:${mimeType};base64,${buffer.toString('base64')}`
          },
          reason: `Server bot banner changed by ${interaction.user.tag}`
        }
      );

      return interaction.editReply(
        `Updated my server-specific profile banner in **${interaction.guild.name}**. My global banner is unchanged.`
      );
    }

    if (interaction.commandName === 'changebotpfp') {
      const attachment = interaction.options.getAttachment('image');

      if (!attachment) {
        await interaction.guild.members.editMe({
          avatar: null,
          reason: `Server bot avatar reset by ${interaction.user.tag}`
        });

        return interaction.editReply(
          `Reset my server profile picture in **${interaction.guild.name}** to the global bot avatar.`
        );
      }

      if (attachment.size > MAX_AVATAR_SIZE) {
        return interaction.editReply('That image is too large. The maximum file size is 10 MB.');
      }

      const extension = attachment.name?.split('.').pop()?.toLowerCase();
      const declaredType = attachment.contentType?.split(';')[0].toLowerCase();
      if (
        (declaredType && !IMAGE_TYPES.has(declaredType)) ||
        (!declaredType && !IMAGE_EXTENSIONS.has(extension))
      ) {
        return interaction.editReply('Please upload a PNG, JPG, WEBP, or GIF image.');
      }

      const response = await fetch(attachment.url);
      if (!response.ok) {
        return interaction.editReply('I could not download that attachment. Please upload it again.');
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length || buffer.length > MAX_AVATAR_SIZE) {
        return interaction.editReply('The image is empty or exceeds the 10 MB size limit.');
      }

      const responseType = response.headers.get('content-type')?.split(';')[0].toLowerCase();
      if (responseType && !IMAGE_TYPES.has(responseType)) {
        return interaction.editReply('The attachment does not appear to be a supported image.');
      }

      await interaction.guild.members.editMe({
        avatar: buffer,
        reason: `Server bot avatar changed by ${interaction.user.tag}`
      });

      return interaction.editReply(
        `Updated my server-specific profile picture in **${interaction.guild.name}**. My global avatar is unchanged.`
      );
    }
  } catch (error) {
    const message = error?.code === 50013
      ? 'I do not have permission to make that change. Check my server permissions.'
      : error?.code === 50035
        ? 'Discord rejected that image. Try a different PNG, JPG, WEBP, or GIF.'
        : 'Something went wrong while updating the server-specific bot profile.';

    return interaction.editReply(message).catch(() => {});
  }
}

const changeBotNick = {
  data: new SlashCommandBuilder()
    .setName('changebotnick')
    .setDescription('Change or reset the bot nickname in this server.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption(option =>
      option
        .setName('nickname')
        .setDescription('New nickname; leave empty to reset it.')
        .setRequired(false)
        .setMaxLength(32)
    ),
  execute
};

const changeBotPfp = {
  data: new SlashCommandBuilder()
    .setName('changebotpfp')
    .setDescription('Change or reset the bot profile picture in this server.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addAttachmentOption(option =>
      option
        .setName('image')
        .setDescription('New server profile picture; leave empty to reset it.')
        .setRequired(false)
    ),
  execute
};


const changeBotBanner = {
  data: new SlashCommandBuilder()
    .setName('changebotbanner')
    .setDescription('Change or reset the bot profile banner in this server.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addAttachmentOption(option =>
      option
        .setName('image')
        .setDescription('New server profile banner; leave empty to reset it.')
        .setRequired(false)
    ),
  execute
};

export default [changeBotNick, changeBotPfp, changeBotBanner];
