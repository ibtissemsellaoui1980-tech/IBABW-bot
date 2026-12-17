import {
    SlashCommandBuilder,
    PermissionFlagsBits,
} from 'discord.js';
import {
    getLevelingConfig,
    saveLevelingConfig,
} from '../../services/leveling/leveling.js';

export default {
    data: new SlashCommandBuilder()
        .setName('levelrole')
        .setDescription('Add or remove a level-up role reward for this server')
        .setDMPermission(false)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addStringOption(option =>
            option
                .setName('action')
                .setDescription('Whether to add or remove the reward')
                .setRequired(true)
                .addChoices(
                    { name: 'Add', value: 'add' },
                    { name: 'Remove', value: 'remove' },
                ),
        )
        .addIntegerOption(option =>
            option
                .setName('level')
                .setDescription('The level required for this role reward')
                .setMinValue(1)
                .setMaxValue(1000)
                .setRequired(true),
        )
        .addRoleOption(option =>
            option
                .setName('role')
                .setDescription('The role to award or remove from this level')
                .setRequired(true),
        ),

    category: 'Leveling',

    async execute(interaction, _config, client) {
        if (!interaction.inGuild()) {
            return interaction.reply({
                content: 'This command can only be used inside a server.',
                ephemeral: true,
            });
        }

        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return interaction.reply({
                content: 'You need the **Manage Server** permission to manage level roles.',
                ephemeral: true,
            });
        }

        await interaction.deferReply({ ephemeral: true });

        const action = interaction.options.getString('action', true);
        const level = interaction.options.getInteger('level', true);
        const role = interaction.options.getRole('role', true);
        const guild = interaction.guild;
        const me = guild.members.me ?? await guild.members.fetchMe();

        if (role.id === guild.id || role.managed) {
            return interaction.editReply('That role cannot be used as a level reward.');
        }

        if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
            return interaction.editReply('I need the **Manage Roles** permission to manage level rewards.');
        }

        if (role.position >= me.roles.highest.position) {
            return interaction.editReply('That role is at or above my highest role. Move it below my highest role first.');
        }

        let levelingConfig;
        try {
            levelingConfig = await getLevelingConfig(client, guild.id);
        } catch (error) {
            return interaction.editReply('I could not load this server’s leveling settings. Check the database and try again.');
        }

        levelingConfig.roleRewards ??= {};

        if (action === 'add') {
            const previousRoleId = levelingConfig.roleRewards[level];

            levelingConfig.roleRewards[level] = role.id;

            try {
                await saveLevelingConfig(client, guild.id, levelingConfig);
            } catch (error) {
                return interaction.editReply('Could not save the level reward. Please check the database and try again.');
            }

            const replaced = previousRoleId && previousRoleId !== role.id
                ? ` Replaced the previous reward <@&${previousRoleId}>.`
                : '';

            return interaction.editReply({
                content: `<@&${role.id}> will now be awarded when a member reaches **level ${level}** in this server.${replaced}`,
                allowedMentions: { roles: [] },
            });
        }

        const configuredRoleId = levelingConfig.roleRewards[level];

        if (!configuredRoleId) {
            return interaction.editReply(`There is no role reward configured for **level ${level}**.`);
        }

        if (configuredRoleId !== role.id) {
            return interaction.editReply(
                `Level **${level}** currently rewards <@&${configuredRoleId}>, not <@&${role.id}>. Choose the configured role to remove it.`,
            );
        }

        delete levelingConfig.roleRewards[level];

        try {
            await saveLevelingConfig(client, guild.id, levelingConfig);
        } catch (error) {
            return interaction.editReply('Could not save the level reward change. Please check the database and try again.');
        }

        return interaction.editReply({
            content: `Removed <@&${role.id}> as the reward for **level ${level}** in this server.`,
            allowedMentions: { roles: [] },
        });
    },
};
