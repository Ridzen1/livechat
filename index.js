const { Client, Events, GatewayIntentBits, Partials, Status } = require('discord.js');
const { createRelayServer } = require('./server');
const { readConfig, parseMessage } = require('./relay');

function createRelay(client, config) {
    const relay = createRelayServer({ token: config.token });
    const updateStatus = () => relay.setOnline(
        client.ws.shards.every(shard => shard.status === Status.Ready)
    );
    client.on(Events.ClientReady, () => relay.setOnline(true));
    client.on(Events.ShardReady, updateStatus);
    client.on(Events.ShardResume, updateStatus);
    client.on(Events.ShardDisconnect, () => relay.setOnline(false));
    client.on(Events.ShardReconnecting, () => relay.setOnline(false));

    let activeId;
    client.on(Events.MessageCreate, async message => {
        try {
            const result = parseMessage(message, config);
            if (!result) return;
            const { command, payload } = result;
            if (!payload) {
                await message.reply('Ajoute du texte, un lien, une image, une vidéo ou un son à `!livechat`.');
                return;
            }
            const count = relay.broadcast(payload);
            if (count) activeId = payload.messageId;
            if (command) {
                await message.reply(count ? 'Message transmis à l’overlay.' : 'Aucun overlay connecté.');
            }
        } catch (error) {
            console.error('Échec du relais ou de la réponse Discord', error.code ?? error.name);
        }
    });

    function removeActive() {
        relay.broadcast({ type: 'delete_media', messageId: activeId });
        activeId = undefined;
    }
    client.on(Events.MessageDelete, message => {
        if (activeId && message.id === activeId) removeActive();
    });
    client.on(Events.MessageBulkDelete, messages => {
        if (activeId && messages.has(activeId)) removeActive();
    });
    return relay;
}

async function main() {
    require('dotenv').config({ quiet: true });
    const config = readConfig(process.env);
    const client = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
        partials: [Partials.Message],
        allowedMentions: { parse: [], repliedUser: false },
    });
    const relay = createRelay(client, config);
    let stopping = false;
    let shutdownPromise;
    const shutdown = () => {
        if (!shutdownPromise) {
            stopping = true;
            shutdownPromise = (async () => {
                try { await client.destroy(); }
                finally { await relay.close(); }
            })();
        }
        return shutdownPromise;
    };
    const stop = () => { shutdown().catch(error => {
        console.error('Erreur pendant l’arrêt :', error.message);
        process.exitCode = 1;
    }); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    client.once(Events.ShardDisconnect, event => {
        if (stopping) return;
        console.error('Déconnexion Discord définitive, code', event.code);
        process.exitCode = 1;
        stop();
    });
    client.once(Events.ClientReady, () => {
        console.log(`Bot Discord connecté en tant que ${client.user.tag}`);
    });
    client.on(Events.Error, error => console.error('Erreur Discord :', error.message));
    client.on(Events.ShardError, error => console.error('Erreur de connexion Discord :', error.message));

    try {
        await relay.listen(config.port);
        if (stopping) return;
        if (!config.token) console.warn('Accès WebSocket public. Configurez LIVECHAT_TOKEN pour le restreindre.');
        console.log(`Serveur HTTP et WebSocket en écoute sur le port ${config.port}`);
        await client.login(config.discordToken);
        if (stopping) await client.destroy();
    } catch (error) {
        await shutdown();
        throw error;
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error('Démarrage impossible :', error.message);
        process.exitCode = 1;
    });
}

module.exports = { main, createRelay };
