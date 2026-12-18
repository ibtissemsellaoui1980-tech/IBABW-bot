import { PermissionFlagsBits, EmbedBuilder } from 'discord.js';

export default {
    name: 'honeypot_kicks',
    async execute(interaction, client, args) {
        if (!interaction.inGuild() || interaction.guildId !== args[0]) {
            return interaction.reply({ content: 'This honeypot button is not for this server.', ephemeral: true });
        }

        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return interaction.reply({ content: 'You need the Manage Server permission to view honeypot kick history.', ephemeral: true });
        }

        const config = await client.db.get(`guild:${interaction.guildId}:honeypot`);
        const history = Array.isArray(config?.kickHistory) ? config.kickHistory : [];
        const lines = history.slice(0, 10).map((entry, index) => {
            const timestamp = Math.floor(Number(entry.timestamp) / 1000);
            const user = entry.userId ? `<@${entry.userId}> (${entry.username || entry.userId})` : (entry.username || 'Unknown user');
            return `**${index + 1}.** ${user} — <t:${timestamp}:R>`;
        });

        const embed = new EmbedBuilder()
            .setColor(0x111111)
            .setTitle('🍯 Honeypot Kick History')
            .setDescription(lines.length ? lines.join('\\n') : 'No honeypot kicks have been recorded yet.')
            .addFields({ name: 'Total kicks', value: String(Number(config?.kicks) || 0), inline: true })
            .setFooter({ text: 'Showing the 10 most recent kicks (history is retained up to 50).' });

        return interaction.reply({ embeds: [embed], ephemeral: true });
    }
};
