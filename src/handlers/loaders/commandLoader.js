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
            logger.error(`Error loading command from ${filePath}:`, error);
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

function collectCommandPayloads(client) {
    const commands = [];
    let totalSubcommands = 0;
    const registeredNames = new Set();

    // Keep Tier Testing's commands ahead of the cutoff when the application
    // already has more than Discord's global command registration allowance.
    const orderedCommands = [...client.commands.values()].sort((a, b) => {
        const aTier = a.filePath?.replace(/\\/g, '/').endsWith('/Community/TierTesting.js') ? 0 : 1;
        const bTier = b.filePath?.replace(/\\/g, '/').endsWith('/Community/TierTesting.js') ? 0 : 1;
        return aTier - bTier;
    });

    for (const command of orderedCommands) {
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

    if (commands.length <= MAX_COMMANDS) {
        return commands;
    }

    const omitted = commands.slice(MAX_COMMANDS).map(command => `/${command.name}`);
    logger.warn(`Command count (${commands.length}) exceeds Discord's global command limit (${MAX_COMMANDS}). Omitting ${omitted.length} command(s): ${omitted.join(', ')}`);
    const truncated = commands.slice(0, MAX_COMMANDS);
    logger.info(`Registering ${truncated.length} commands; priority commands are kept first.`);
    return truncated;
}

async function registerTierTestingGuildCommands(client, clientId) {
    const tierCommands = [...client.commands.values()]
        .filter(command =>
            command.filePath?.replace(/\\/g, '/').endsWith('/Community/TierTesting.js')
        )
        .map(command => command.data.toJSON());

    if (tierCommands.length === 0) {
        logger.warn('No Tier Testing commands were found for guild registration.');
        return;
    }

    let guilds;
    try {
        guilds = await client.guilds.fetch();
    } catch (error) {
        logger.error('Could not fetch bot guilds for Tier Testing command registration:', error);
        return;
    }

    const tierNames = new Set(tierCommands.map(command => command.name));
    let syncedGuilds = 0;

    for (const guild of guilds.values()) {
        try {
            const route = `/applications/${clientId}/guilds/${guild.id}/commands`;
            const existing = await client.rest.get(route);
            const preserved = (Array.isArray(existing) ? existing : [])
                .filter(command => !tierNames.has(command.name));
            const merged = [...tierCommands, ...preserved];

            const payload = merged.length > MAX_COMMANDS
                ? [...tierCommands, ...preserved.slice(0, MAX_COMMANDS - tierCommands.length)]
                : merged;

            if (merged.length > MAX_COMMANDS) {
                logger.warn(`Guild ${guild.id} exceeds the command limit; Tier Testing commands were kept and ${payload.length - tierCommands.length} existing commands were retained.`);
            }

            await client.rest.put(route, { body: payload });
            syncedGuilds++;
        } catch (error) {
            logger.error(`Failed to register Tier Testing commands in guild ${guild.id}:`, error);
        }
    }

    logger.info(
        `Registered ${tierCommands.length} Tier Testing commands in ${syncedGuilds}/${guilds.size} guild(s) for immediate availability.`
    );
}

async function registerGlobalCommands(client, clientId, commands, totalSubcommands) {
    if (!clientId) {
        throw new Error('CLIENT_ID is required for slash command registration');
    }

    if (!client.rest) {
        throw new Error('Discord REST client is not available for slash command registration');
    }

    logger.info(`Preparing to register ${totalSubcommands + commands.length} commands globally`);
    logger.info('Validating commands before registration...');
    validateCommands(commands);
    logger.info('Command validation passed');

    const commandsToRegister = prepareCommandsForRegistration(commands);

    if (botConfig.commands?.deleteCommands) {
        logger.info('Clearing existing global commands before registration...');
        await client.rest.put(`/applications/${clientId}/commands`, { body: [] });
    }

    logger.info(`Registering ${commandsToRegister.length} global commands...`);
    await client.rest.put(`/applications/${clientId}/commands`, { body: commandsToRegister });
    logger.info(`Successfully registered ${commandsToRegister.length} global commands`);
    logger.info('Global commands may take up to an hour to appear in all servers on first deploy');
}

export async function registerCommands(client, options = {}) {
    const { clientId = client.application?.id || null } = options;
    const { commands, totalSubcommands } = collectCommandPayloads(client);
    const tierCommandCount = [...client.commands.values()].filter(command =>
        command.filePath?.replace(/\\/g, '/').endsWith('/Community/TierTesting.js')
    ).length;

    logger.info(`Command registration diagnostics: ${client.commands.size} loaded commands; ${tierCommandCount} Tier Testing commands; application ID ${clientId || 'MISSING'}.`);

    let globalError = null;
    let guildError = null;

    try {
        await registerGlobalCommands(client, clientId, commands, totalSubcommands);
    } catch (error) {
        globalError = error;
        logger.error('Global slash-command registration failed:', error);
    }

    // Attempt guild registration even if global registration fails. Guild commands
    // are the immediate-availability path for Tier Testing.
    try {
        if (!clientId) throw new Error('CLIENT_ID (or client.application.id) is missing.');
        await registerTierTestingGuildCommands(client, clientId);
    } catch (error) {
        guildError = error;
        logger.error('Tier Testing guild-command registration failed:', error);
    }

    if (globalError || guildError) {
        throw new Error([
            globalError ? `Global registration: ${globalError.message}` : null,
            guildError ? `Guild registration: ${guildError.message}` : null
        ].filter(Boolean).join(' | '));
    }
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