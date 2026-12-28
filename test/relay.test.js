const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseMessage, readConfig } = require('../relay');

const author = { displayName: 'Alice', displayAvatarURL: () => 'https://example.com/avatar.png' };
const media = 'https://example.com/a.mp4';

function parse(content, overrides = {}, config = {}) {
    return parseMessage({
        id: '1234567890123456789', guildId: '1', channelId: '2', channel: { name: 'livechat' },
        content, author, attachments: new Map(), ...overrides,
    }, config);
}

test('requires a separate command for plain text and preserves its first word', () => {
    assert.deepEqual(parse('!livechat   Info: salut'), {
        command: true,
        payload: {
            type: 'play_media', messageId: '1234567890123456789', url: null, text: 'Info: salut',
            author: 'Alice', avatar: 'https://example.com/avatar.png',
        },
    });
    assert.equal(parse('!livechat\nBonjour les amis').payload.text, 'Bonjour les amis');
    assert.equal(parse('!livechat \t').payload, null);
    for (const text of ['Bonjour', '!livechatting salut', 'Bonjour !livechat', '']) {
        assert.equal(parse(text), null);
    }
});

test('automatic links stay in #livechat, explicit commands still work elsewhere', () => {
    const general = { channel: { name: 'general' } };
    assert.equal(parse(media).command, false);
    assert.equal(parse(media, general), null);
    assert.equal(parse('||' + media + '||'), null);
    assert.equal(parse(media + ' ||secret||', general, { channelId: '2' }), null);
    assert.equal(parse(media, { channel: { name: 'livechat', isThread: () => true } }), null);
    assert.equal(parse('!livechat salut', general).payload.text, 'salut');
    assert.equal(parse(media, general, { channelId: '2' }).payload.url, media);
    for (const text of [media, '!livechat salut']) {
        assert.equal(parse(text, {}, { channelId: '3' }), null);
        for (const overrides of [
            { author: { bot: true } }, { webhookId: '123' }, { guildId: null }, { author: null }, { system: true },
        ]) assert.equal(parse(text, overrides), null);
    }
});

test('extracts one link without breaking a caption, timestamps or signed URLs', () => {
    for (const [content, caption] of [
        [media, ''], ['**' + media + '**', ''], ['Regarde\n' + media, 'Regarde'], ['Regarde <' + media + '> ici', 'Regarde ici'],
        ['[Vidéo](' + media + ')', 'Vidéo'], ['Regarde (' + media + ').', 'Regarde'],
        ['!livechat\t ' + media + ' salut', 'salut'], [media + ' https://x.com', 'https://x.com'],
    ]) {
        const { payload } = parse(content);
        assert.equal(payload.url, media, content);
        assert.equal(payload.text, caption, content);
    }
    for (const url of [
        'https://example.com/a_(b)', 'https://youtu.be/M7lc1UVf-VE?t=1m30s',
        'https://x.com/name/status/123?s=20', 'https://cdn.discordapp.com/attachments/1/2/a.mp4?ex=ab&hm=ab%2Fcd',
    ]) assert.equal(parse('Regarde ' + url).payload.url, url);
});

test('relays media silently in the selected channel and skips spoilers', () => {
    const image = { name: 'photo.PNG', url: 'https://example.com/photo.PNG' };
    const attachments = new Map([['1', image]]);
    const general = { channel: { name: 'general' }, attachments };
    assert.equal(parse('', general), null);
    assert.equal(parse('Photo', general), null);
    assert.equal(parse('', { attachments }, { channelId: '3' }), null);
    const result = parse('', general, { channelId: '2' });
    assert.equal(result.command, false);
    assert.equal(result.payload.url, image.url);
    assert.equal(result.payload.text, '');
    assert.equal(parse('  ', { attachments }).payload.url, image.url);
    assert.equal(parse('Photo', general, { channelId: '2' }).payload.text, 'Photo');
    assert.equal(parse('Photo ||secret||', { attachments }), null);
    assert.equal(parse(null, { attachments }), null);
    attachments.set('1', { ...image, spoiler: true });
    assert.equal(parse('', { attachments }), null);
    assert.equal(parse('Photo', { attachments }), null);
    assert.equal(parse('!livechat', { attachments }).payload.url, image.url);
    attachments.set('1', { ...image, name: 'SPOILER_photo.PNG' });
    assert.equal(parse('', { attachments }), null);
});

test('keeps the first compatible attachment and its full caption with or without a command', () => {
    const attachments = new Map([
        ['1', { url: 'https://example.com/a.pdf', contentType: 'application/pdf' }],
        ['2', { url: 'https://example.com/stream?hm=ab%2Fcd', contentType: 'video/mp4; codecs=avc1' }],
    ]);
    const { payload } = parse('!livechat Regarde', { attachments });
    assert.equal(payload.url, attachments.get('2').url);
    assert.equal(payload.contentType, 'video/mp4');
    assert.equal(payload.text, 'Regarde');
    assert.deepEqual(parse('Regarde', { attachments }), { command: false, payload });
    const caption = 'Source ' + media;
    assert.deepEqual(parse(caption, { attachments }).payload, { ...payload, text: caption });
    assert.deepEqual(parse('', { attachments }).payload, { ...payload, text: '' });
    attachments.delete('2');
    assert.equal(parse('', { attachments }), null);
    assert.equal(parse('Regarde', { attachments }), null);
    assert.equal(parse(media, { attachments }).payload.url, media);
    assert.equal(parse('!livechat', { attachments }).payload, null);
    assert.equal(parse('!livechat ' + media, { attachments }).payload.url, media);
    attachments.set('3', { name: 'photo.PNG', url: 'https://example.com/photo.PNG' });
    assert.equal(parse('!livechat', { attachments }).payload.url, attachments.get('3').url);
});

test('relays audio attachments and voice messages with their media type, without requiring the command', () => {
    for (const [name, contentType, expected] of [
        ['a.mp3', 'audio/mpeg', 'audio/mpeg'],
        ['voice-message.ogg', 'audio/ogg', 'audio/ogg'],
        ['voice-message.ogg', 'Audio/Ogg; codecs=opus', 'audio/ogg'],
        ['a.MP3', 'application/octet-stream', undefined],
        ...['wav', 'm4a', 'aac', 'flac', 'opus', 'oga'].map(ext => ['a.' + ext]),
    ]) {
        const url = 'https://example.com/' + name;
        const attachments = new Map([['1', { url, name, contentType }]]);
        const { command, payload } = parse('', { attachments });
        assert.equal(command, false);
        assert.equal(payload.url, url);
        assert.equal(payload.contentType, expected);
    }
    assert.equal('contentType' in parse('https://example.com/a.mp3').payload, false);
});

test('voice messages follow the same channel, spoiler and caption rules as other media', () => {
    const voice = { url: 'https://example.com/voice-message.ogg', contentType: 'audio/ogg' };
    const attachments = new Map([['1', voice]]);
    assert.equal(parse('Écoute', { attachments }).payload.text, 'Écoute');
    assert.equal(parse('', { attachments, channel: { name: 'general' } }), null);
    assert.equal(parse('!livechat', { attachments }, { channelId: '3' }), null);
    assert.equal(parse('||secret||', { attachments }), null);
    attachments.set('1', { ...voice, spoiler: true });
    assert.equal(parse('', { attachments }), null);
    attachments.set('1', { ...voice, name: 'SPOILER_voice-message.ogg' });
    assert.equal(parse('', { attachments }), null);
    attachments.set('2', { url: media, contentType: 'video/mp4' });
    assert.equal(parse('Écoute', { attachments }).payload.url, media);
    assert.equal(parse('!livechat Écoute', { attachments }).payload.url, voice.url);
});

test('uses server display name and avatar, resolves people without exposing private channel names', () => {
    const id = '123456789012345678';
    const channel = { guild: { members: { cache: new Map([[id, { displayName: 'Bob' }]]) } } };
    const member = { displayName: 'Al', displayAvatarURL: () => 'https://example.org/al.png' };
    const { payload } = parse('!livechat <@' + id + '> <#' + id + '> <@&' + id + '> <:wow:' + id + '>', { channel, member });
    assert.equal(payload.author, 'Al');
    assert.equal(payload.avatar, member.displayAvatarURL());
    assert.equal(payload.text, '@Bob #salon @rôle :wow:');
});

test('limits expanded captions to 4000 Unicode code points without splitting an emoji', () => {
    const id = '123456789012345678';
    const name = 'u'.repeat(32);
    const channel = { name: 'livechat', guild: { members: { cache: new Map([[id, { displayName: name }]]) } } };
    const attachments = new Map([['1', { url: media, contentType: 'video/mp4' }]]);
    const filler = 'x'.repeat(3966);
    const { payload } = parse(`<@${id}>${filler}😃!`, { channel, attachments });
    assert.equal(payload.text, `@${name}${filler}😃`);
    assert.equal(payload.url, media);
});

test('ignores non-web, credentialed and local links, including alternate IP spellings', () => {
    for (const text of [
        'javascript:alert(1)', 'file:///private', 'https://user:pass@example.com/a', 'http://127.1',
        'http://host.localhost.', 'http://localhost', 'http://[::1]', 'http://[::ffff:7f00:1]', 'http://intranet',
        'http://10.1.2.3', 'http://169.254.1.1', 'http://192.168.0.1', 'http://[fc00::1]',
    ]) assert.equal(parse(text), null, text);
    assert.equal(parse('!livechat https://user:pass@example.com/a').payload, null);
});

test('validates configuration before opening a port, never substitutes the Discord token', () => {
    const env = { DISCORD_TOKEN: 'test' };
    assert.throws(() => readConfig({}), /DISCORD_TOKEN/);
    for (const PORT of ['', '0', '-1', '65536', 'abc', '8.5']) {
        assert.throws(() => readConfig({ ...env, PORT }), /PORT/);
    }
    assert.throws(() => readConfig({ ...env, LIVECHAT_CHANNEL_ID: '#livechat' }), /CHANNEL_ID/);
    for (const LIVECHAT_TOKEN of ['test', '  ', 'a b', 'é', 'x'.repeat(257)]) {
        assert.throws(() => readConfig({ ...env, LIVECHAT_TOKEN }), /LIVECHAT_TOKEN/);
    }
    for (const prefix of ['Bot ', 'Bearer ', 'bOT\t', 'BEARER']) {
        const DISCORD_TOKEN = prefix + 'test';
        assert.throws(() => readConfig({ DISCORD_TOKEN, LIVECHAT_TOKEN: 'test' }), /LIVECHAT_TOKEN/);
        assert.equal(readConfig({ DISCORD_TOKEN, LIVECHAT_TOKEN: 'private' }).token, 'private');
    }
    assert.throws(() => readConfig({ DISCORD_TOKEN: 'Bottest', LIVECHAT_TOKEN: 'Bottest' }), /LIVECHAT_TOKEN/);
    assert.deepEqual(readConfig(env), { discordToken: 'test', port: 8080, channelId: null, token: null });
    assert.equal(readConfig({ ...env, LIVECHAT_TOKEN: 'private' }).token, 'private');
});
