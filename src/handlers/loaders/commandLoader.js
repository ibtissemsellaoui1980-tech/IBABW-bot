import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { Collection } from 'discord.js';
import { logger } from '../../utils/logger.js';
import botConfig from '../../config/bot.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MAX_COMMANDS = 100;
const COMMAND_COUNT_WARN_THRESHOLD = 90;

function getSubcommandInfo(commandData) {
    const subcommands = [];
    
    if (commandData.options) {
        for (const option of commandData.options) {
if (option.type === 1) {
                subcommands.push(option.name);
} else if (option.type === 2) {
                if (option.options) {
                    for (const subOption of option.options) {
if (subOption.type === 1) {
                            subcommands.push(`${option.name}/${subOption.name}`);
                        }
                    }
                }
            }
        }
    }
    
    return subcommands;
}

async function getAllFiles(directory, fileList = []) {
    const files = await fs.readdir(directory, { withFileTypes: true });
    
    for (const file of files) {
        const filePath = path.join(directory, file.name);
        
        if (file.isDirectory()) {
            if (file.name === 'modules') {
                continue;
            }
            await getAllFiles(filePath, fileList);
        } else if (file.name.endsWith('.js')) {
            fileList.push(filePath);
        }
    }
    
    return fileList;
}

export async function loadCommands(client) {
    client.commands = new Collection();
    const commandsPath = path.join(__dirname, '../../commands');
    const commandFiles = await getAllFiles(commandsPath);
    
    logger.info(`Found ${commandFiles.length} command files to load`);
    
    const uniqueCommandNames = new Set();
    
    for (const filePath of commandFiles) {
        try {
            const normalizedPath = filePath.replace(/\\/g, '/');
            
            const commandName = path.basename(filePath, '.js');
            const commandDir = path.dirname(filePath);
            const category = path.basename(commandDir);
            
            const commandModule = await import(pathToFileURL(filePath).href);

            if (typeof commandModule.registerTierTestingInteractions === 'function') {
                await commandModule.registerTierTestingInteractions(client);
            }

            const commandList = Array.isArray(commandModule.default)
                ? commandModule.default
                : [commandModule.default || commandModule];

            for (const command of commandList) {
                if (!command?.data || !command?.execute) {
                    logger.warn(`Command at ${filePath} is missing required "data" or "execute" properties.`);
                    continue;
                }

                command.category = category;
                command.filePath = normalizedPath;

                const primaryCommandName = command.data.name;
                if (uniqueCommandNames.has(primaryCommandName)) {
                    logger.warn(`Skipping duplicate command: ${primaryCommandName} from ${normalizedPath}`);
                    continue;
                }

                uniqueCommandNames.add(primaryCommandName);
                client.commands.set(primaryCommandName, command);

                const subcommands = getSubcommandInfo(command.data.toJSON());
                logger.info(`Loaded command: ${primaryCommandName} from ${normalizedPath} (category: ${category})`);

                if (subcommands.length > 0) {
                    logger.info(`  - Subcommands: ${subcommands.join(', ')}`);
                }
            }
            
        } catch (error) {
            // Include the module stack so Node's "Invalid or unexpected token"
            // errors identify the exact source file and line in host logs.
            logger.error(
                `Error loading command from ${filePath}: ${error?.stack || error?.message || String(error)}`
            );
        }
    }
    
    const commandsWithSubcommands = Array.from(client.commands.values()).filter(cmd => {
        const subcommands = getSubcommandInfo(cmd.data.toJSON());
        return subcommands.length > 0;
    });
    
    const totalSubcommands = commandsWithSubcommands.reduce((total, cmd) => {
        return total + getSubcommandInfo(cmd.data.toJSON()).length;
    }, 0);
    
    const uniqueCommands = new Set();
    for (const [name, command] of client.commands.entries()) {
        if (command.data && command.data.name) {
            uniqueCommands.add(command.data.name);
        }
    }
    
    logger.info(`Loaded ${uniqueCommands.size} commands`);
    return client.commands;
}

const TIER_TESTING_COMMAND_NAMES = new Set([
    'tiertestinglogschannel',
    'tiertesterrole',
    'tiertestpingrole',
    'ticketcategory',
    'tiertestlimit',
    'tiertest',
    'givetier',
    'peakrolescreate',
    'peaktier',
    'blacklist',
    'tiertestinglogs',
    'tierhistory',
    'closetest',
    'reseteveryonetier'
]);

function isTierTestingCommand(command) {
    return TIER_TESTING_COMMAND_NAMES.has(String(command?.data?.name || '').toLowerCase());
}

function isGuildScopedCommand(command) {
    const commandName = String(command?.data?.name || '').toLowerCase();
    return isTierTestingCommand(command) || commandName === 'ticket';
}

function collectCommandPayloads(client) {
    const commands = [];
    let totalSubcommands = 0;
    const registeredNames = new Set();

    // Keep Tier Testing's commands ahead of the cutoff when the application
    // already has more than Discord's global command registration allowance.
    const commandPriority = command => {
        const filePath = String(command.filePath || '').split(/[\\/]/).join('/');
        if (isTierTestingCommand(command)) return 0;
        if (filePath.endsWith('/Community/BotProfile.js')) return 1;
        return 2;
    };
    const orderedCommands = [...client.commands.values()].sort(
        (a, b) => commandPriority(a) - commandPriority(b)
    );

    for (const command of orderedCommands) {
        if (isGuildScopedCommand(command)) continue;

        if (!command.data || typeof command.data.toJSON !== 'function') {
            logger.warn(`Command missing data or toJSON method: ${command}`);
            continue;
        }

        const commandName = command.data.name;
        logger.debug(`Processing command for registration: ${commandName}`);

        if (registeredNames.has(commandName)) {
            logger.debug(`Skipping duplicate command: ${commandName}`);
            continue;
        }

        registeredNames.add(commandName);
        const commandJson = command.data.toJSON();
        commands.push(commandJson);
        totalSubcommands += getSubcommandInfo(commandJson).length;

        if (process.env.NODE_ENV !== 'production') {
            logger.debug(`Registering command: ${commandName}`);
        }
    }

    return { commands, totalSubcommands };
}

function validateCommands(commands) {
    const validationErrors = [];

    for (const cmd of commands) {
        if (cmd.name && cmd.name.length > 32) {
            validationErrors.push(`Command ${cmd.name} has name longer than 32 chars: "${cmd.name}" (${cmd.name.length} chars)`);
        }
        if (cmd.description && cmd.description.length > 110) {
            validationErrors.push(`Command ${cmd.name} has description longer than 110 chars: "${cmd.description}" (${cmd.description.length} chars)`);
        }

        if (!cmd.options) {
            continue;
        }

        for (const option of cmd.options) {
            if (option.name && option.name.length > 32) {
                validationErrors.push(`Command ${cmd.name} option ${option.name} has name longer than 32 chars: "${option.name}" (${option.name.length} chars)`);
            }
            if (option.description && option.description.length > 110) {
                validationErrors.push(`Command ${cmd.name} option ${option.name} has description longer than 110 chars: "${option.description}" (${option.description.length} chars)`);
            }

            if (option.choices) {
                for (const choice of option.choices) {
                    if (choice.name && choice.name.length > 110) {
                        validationErrors.push(`Command ${cmd.name} option ${option.name} choice ${choice.name} has name longer than 110 chars: "${choice.name}" (${choice.name.length} chars)`);
                    }
                    if (choice.value && choice.value.length > 100) {
                        validationErrors.push(`Command ${cmd.name} option ${option.name} choice ${choice.name} has value longer than 100 chars: "${choice.value}" (${choice.value.length} chars)`);
                    }
                }
            }

            if (!option.options) {
                continue;
            }

            for (const subOption of option.options) {
                if (subOption.name && subOption.name.length > 32) {
                    validationErrors.push(`Command ${cmd.name} subcommand ${option.name} option ${subOption.name} has name longer than 32 chars: "${subOption.name}" (${subOption.name.length} chars)`);
                }
                if (subOption.description && subOption.description.length > 110) {
                    validationErrors.push(`Command ${cmd.name} subcommand ${option.name} option ${subOption.name} has description longer than 110 chars: "${subOption.description}" (${subOption.description.length} chars)`);
                }

                if (!subOption.choices) {
                    continue;
                }

                for (const choice of subOption.choices) {
                    if (choice.name && choice.name.length > 110) {
                        validationErrors.push(`Command ${cmd.name} subcommand ${option.name} option ${subOption.name} choice ${choice.name} has name longer than 110 chars: "${choice.name}" (${choice.name.length} chars)`);
                    }
                    if (choice.value && choice.value.length > 100) {
                        validationErrors.push(`Command ${cmd.name} subcommand ${option.name} option ${subOption.name} choice ${choice.name} has value longer than 100 chars: "${choice.value}" (${choice.value.length} chars)`);
                    }
                }
            }
        }
    }

    if (validationErrors.length > 0) {
        logger.error('Command validation failed. Errors:');
        validationErrors.forEach((error) => logger.error(`  - ${error}`));
        throw new Error(`Command validation failed with ${validationErrors.length} errors`);
    }
}

function prepareCommandsForRegistration(commands) {
    if (commands.length >= COMMAND_COUNT_WARN_THRESHOLD) {
        logger.warn(`Command count (${commands.length}) is near Discord's ${MAX_COMMANDS} global command limit`);
    }

    const registered = commands.slice(0, MAX_COMMANDS);
    const overflow = commands.slice(MAX_COMMANDS);

    if (overflow.length > 0) {
        logger.warn(
            `Command count (${commands.length}) exceeds Discord's global command limit (${MAX_COMMANDS}). ` +
            `Registering ${overflow.length} overflow command(s) as guild commands instead: ${overflow.map(command => `/${command.name}`).join(', ')}`
        );
    }

    return { registered, overflow };
}

async function registerTierTestingGuildCommands(client, clientId, overflowCommands = []) {
    const tierCommands = [...client.commands.values()]
        .filter(isGuildScopedCommand)
        .map(command => command.data.toJSON());
    const guildOnlyCommands = [...tierCommands, ...overflowCommands];

    if (!guildOnlyCommands.length) {
        logger.info('No guild-scoped commands need registration.');
        return;
    }

    let guilds;
    try {
        guilds = await client.guilds.fetch();
    } catch (error) {
        logger.error('Could not fetch guilds for Tier Testing command registration:', error);
        return;
    }

    const guildOnlyNames = new Set(guildOnlyCommands.map(command => command.name));

    for (const guild of guilds.values()) {
        try {
            const route = `/applications/${clientId}/guilds/${guild.id}/commands`;
            const existing = await client.rest.get(route);
            const retained = (Array.isArray(existing) ? existing : [])
                .filter(command => !guildOnlyNames.has(command.name) && command.name !== 'verify');

            await client.rest.put(route, { body: [...retained, ...guildOnlyCommands] });
            logger.info(`Registered ${tierCommands.length} guild-scoped command(s) and ${overflowCommands.length} overflow command(s) in guild ${guild.id}.`);
        } catch (error) {
            logger.error(`Failed to register Tier Testing commands in guild ${guild.id}:`, error);
        }
    }
}

async function registerGlobalCommands(client, clientId, commands, totalSubcommands) {
    if (!clientId) {
        throw new Error('CLIENT_ID is required for slash command registration');
    }

    if (!client.rest) {
        throw new Error('Discord REST client is not available for slash command registration');
    }

    logger.info(`Preparing to register ${commands.length} top-level commands globally (${totalSubcommands} subcommands)`);
    logger.info('Validating commands before registration...');
    validateCommands(commands);
    logger.info('Command validation passed');

    const { registered: commandsToRegister, overflow } = prepareCommandsForRegistration(commands);

    if (botConfig.commands?.deleteCommands) {
        logger.info('Clearing existing global commands before registration...');
        await client.rest.put(`/applications/${clientId}/commands`, { body: [] });
    }

    logger.info(`Registering ${commandsToRegister.length} global commands...`);
    await client.rest.put(`/applications/${clientId}/commands`, { body: commandsToRegister });
    logger.info(`Successfully registered ${commandsToRegister.length} global commands`);
    logger.info('Global commands may take up to an hour to appear in all servers on first deploy');
    return overflow;
}

export async function registerCommands(client, options = {}) {
    const { clientId = client.application?.id || null } = options;
    const { commands, totalSubcommands } = collectCommandPayloads(client);
    const tierCommandCount = [...client.commands.values()].filter(isTierTestingCommand).length;
    const guildScopedCommandCount = [...client.commands.values()].filter(isGuildScopedCommand).length;

    logger.info(`Command registration diagnostics: ${client.commands.size} loaded commands; ${tierCommandCount} Tier Testing commands; ${guildScopedCommandCount} guild-scoped commands; application ID ${clientId || 'MISSING'}.`);

    const overflowCommands = await registerGlobalCommands(client, clientId, commands, totalSubcommands);

    // Tier Testing commands are guild-scoped for immediate availability. Any
    // commands beyond Discord's global limit are also registered per guild so
    // they remain available instead of silently disappearing.
    await registerTierTestingGuildCommands(client, clientId, overflowCommands);
}

export async function reloadCommand(client, commandName) {
    const currentCommand = client.commands.get(commandName);

    if (!currentCommand?.filePath) {
        return { success: false, message: `Command "${commandName}" not found or has no source file` };
    }

    try {
        const commandPath = path.resolve(currentCommand.filePath);
        const normalizedPath = commandPath.replace(/\\/g, '/');
        const moduleUrl = pathToFileURL(commandPath);
        moduleUrl.searchParams.set('t', Date.now().toString());

        const commandModule = await import(moduleUrl.href);
        if (typeof commandModule.registerTierTestingInteractions === 'function') {
            await commandModule.registerTierTestingInteractions(client);
        }

        const exported = commandModule.default || commandModule;
        const replacementCommands = Array.isArray(exported) ? exported : [exported];
        if (!replacementCommands.length || replacementCommands.some(command =>
            !command?.data || typeof command.execute !== 'function'
        )) {
            throw new Error('Reloaded module must export one command or an array of valid commands.');
        }

        const occupiedNames = new Set(
            [...client.commands.entries()]
                .filter(([, command]) => command.filePath !== normalizedPath)
                .map(([name]) => name)
        );
        const duplicate = replacementCommands.find(command => occupiedNames.has(command.data.name));
        if (duplicate) {
            throw new Error(`Command "${duplicate.data.name}" is already registered by another file.`);
        }

        for (const [name, command] of client.commands.entries()) {
            if (command.filePath === normalizedPath) client.commands.delete(name);
        }

        const category = path.basename(path.dirname(commandPath));
        for (const command of replacementCommands) {
            command.category = category;
            command.filePath = normalizedPath;
            client.commands.set(command.data.name, command);
        }

        logger.info(`Reloaded ${replacementCommands.length} command(s) from ${normalizedPath}`);
        return {
            success: true,
            message: `Successfully reloaded ${replacementCommands.length} command(s) from ${path.basename(commandPath)}`
        };
    } catch (error) {
        logger.error(`Error reloading command module for "${commandName}":`, error);
        return { success: false, message: `Error reloading command: ${error.message}` };
    }
}