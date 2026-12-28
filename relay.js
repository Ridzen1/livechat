const { BlockList, isIP } = require('node:net');
const { cleanContent } = require('discord.js');

function readConfig(env) {
    const discordToken = env.DISCORD_TOKEN?.trim();
    if (!discordToken) throw new Error('DISCORD_TOKEN est requis.');
    const rawPort = env.PORT ?? '8080';
    if (!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535) {
        throw new Error('PORT doit être un entier entre 1 et 65535.');
    }
    const channelId = env.LIVECHAT_CHANNEL_ID || null;
    if (channelId && !/^[1-9]\d{0,19}$/.test(channelId)) {
        throw new Error('LIVECHAT_CHANNEL_ID doit être un identifiant Discord numérique.');
    }
    const token = env.LIVECHAT_TOKEN || null;
    // Client.login de discord.js enlève ce préfixe avant de se connecter.
    const loginToken = discordToken.replace(/^(Bot|Bearer)\s*/i, '');
    if (token && (!/^[\x21-\x7e]{1,256}$/.test(token) || token === discordToken || token === loginToken)) {
        throw new Error('LIVECHAT_TOKEN doit être un secret distinct, sans espaces, de 1 à 256 caractères ASCII.');
    }
    return { discordToken, port: Number(rawPort), channelId, token };
}

// shortcut: adresses littérales uniquement, filtrer aussi DNS et redirections si le bot télécharge les médias.
const local = new BlockList();
for (const [ip, bits] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.168.0.0', 16], ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10],
]) local.addSubnet(ip, bits, ip.includes(':') ? 'ipv6' : 'ipv4');

function safeUrl(value) {
    const url = URL.parse(value);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (url.href.length > 8192) return null;
    const host = url.hostname.replace(/^\[|\]$|\.+$/g, '');
    if (/(^|\.)(localhost|local)$/.test(host)) return null;
    const version = isIP(host);
    if (!version && !host.includes('.')) return null;
    if (version && local.check(host, version === 6 ? 'ipv6' : 'ipv4')) return null;
    return url.href;
}

function extractLink(text) {
    const pattern = /\[([^\]\n]*)\]\((https?:\/\/[^\s<>]+)\)|<(https?:\/\/[^\s<>]+)>|\bhttps?:\/\/[^\s<>]+/gi;
    for (const match of text.matchAll(pattern)) {
        let value = match[2] || match[3] || match[0];
        let before = text.slice(0, match.index);
        if (!match[2] && !match[3]) {
            value = value.replace(/[.,!?;:'"»]+$/, '');
            for (const style of ['**', '*', '~~']) {
                if (before.endsWith(style) && value.endsWith(style)) {
                    before = before.slice(0, -style.length);
                    value = value.slice(0, -style.length);
                }
            }
            let extra = value.split(')').length - value.split('(').length;
            while (extra > 0 && value.endsWith(')')) {
                value = value.slice(0, -1);
                if (before.endsWith('(')) before = before.slice(0, -1);
                extra--;
            }
        }
        const url = safeUrl(value);
        if (!url) continue;
        const after = text.slice(match.index + match[0].length).trimStart();
        return { url, text: [before.trimEnd(), match[1], after].filter(Boolean).join(' ') };
    }
    return null;
}

function firstMedia(attachments, automatic) {
    for (const file of attachments.values()) {
        if (automatic && (file.spoiler || file.name?.startsWith('SPOILER_'))) continue;
        const type = file.contentType?.split(';')[0].trim().toLowerCase();
        const url = safeUrl(file.url);
        if (!url) continue;
        if (/^(image|video|audio)\/[\w.+-]+$/.test(type)) return { url, contentType: type };
        if ((!type || type === 'application/octet-stream') &&
            /\.(a?png|jpe?g|gif|webp|avif|bmp|mp4|webm|mov|ogg|m4v|mp3|wav|m4a|aac|flac|opus|oga)$/i.test(file.name)) {
            return { url };
        }
    }
    return null;
}

function parseMessage(message, { channelId }) {
    if (!message.guildId || !message.author || message.author.bot || message.webhookId || message.system) return null;
    if (message.content == null) return null;
    const content = message.content.trim();
    const command = /^!livechat(?:\s+|$)/.exec(content);
    if (channelId && message.channelId !== channelId) return null;
    if (!command) {
        if (!channelId && (message.channel?.name !== 'livechat' || message.channel.isThread?.())) return null;
        if (content.includes('||')) return null;
    }
    if (/\bhttps?:\/\/[^\s/?#<>]*@/i.test(content)) return command ? { command: true, payload: null } : null;
    let text = content.slice(command?.[0].length ?? 0);
    let media = firstMedia(message.attachments, !command);
    if (!media) {
        const link = extractLink(text);
        if (link) {
            media = { url: link.url };
            text = link.text;
        } else if (!command) return null;
    }
    if (!media && !text) return { command: true, payload: null };
    // Ne pas résoudre les noms de salons privés via le cache Discord.
    text = cleanContent(text.replace(/<#\d+>/g, '#salon').replace(/<@&\d+>/g, '@rôle'), message.channel);
    text = text.replace(/<@!?\d+>/g, '@utilisateur');
    if (text.length > 4000) text = Array.from(text).slice(0, 4000).join('');
    const sender = message.member ?? message.author;
    return {
        command: Boolean(command),
        payload: {
            type: 'play_media', messageId: message.id, ...(media ?? { url: null }),
            text, author: sender.displayName,
            avatar: sender.displayAvatarURL({ extension: 'png', size: 128 }),
        },
    };
}

module.exports = { readConfig, parseMessage };
