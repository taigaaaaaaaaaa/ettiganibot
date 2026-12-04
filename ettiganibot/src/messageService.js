function isTextChannel(channel) {
    return Boolean(
        channel &&
        typeof channel.isTextBased === "function" &&
        channel.isTextBased() &&
        typeof channel.send === "function" &&
        channel.guild
    );
}

async function getBotMember(guild) {
    return guild.members.me || guild.members.fetchMe();
}

function hasPermissions(channel, botMember, requiredPermissions) {
    if (typeof channel.permissionsFor !== "function") {
        return false;
    }

    const permissions = channel.permissionsFor(botMember);
    return requiredPermissions.every(permission => permissions?.has(permission));
}

function errorResult(error) {
    if (Number(error?.code) === 10003) {
        return { ok: false, error: "CHANNEL_NOT_FOUND" };
    }
    if (Number(error?.code) === 50013) {
        return { ok: false, error: "MISSING_SEND_PERMISSION" };
    }

    return {
        ok: false,
        error: "DISCORD_API_ERROR",
        detail: error?.message || "Discord APIでエラーが発生しました"
    };
}

export async function sendToChannel(client, channelId, message) {
    if (typeof message !== "string" || !message.trim()) {
        return { ok: false, error: "MESSAGE_REQUIRED" };
    }
    if (typeof channelId !== "string" || !channelId.trim()) {
        return { ok: false, error: "CHANNEL_ID_REQUIRED" };
    }

    let channel;
    try {
        channel = await client.channels.fetch(channelId);
    } catch (error) {
        return errorResult(error);
    }

    if (!channel) {
        return { ok: false, error: "CHANNEL_NOT_FOUND" };
    }
    if (!isTextChannel(channel)) {
        return { ok: false, error: "NOT_SENDABLE_TEXT_CHANNEL" };
    }

    try {
        const botMember = await getBotMember(channel.guild);
        if (!hasPermissions(channel, botMember, ["SendMessages"])) {
            return { ok: false, error: "MISSING_SEND_PERMISSION" };
        }

        await channel.send(message);
        return { ok: true, channelName: channel.name };
    } catch (error) {
        return errorResult(error);
    }
}

export async function sendToAllGuilds(client, message) {
    if (typeof message !== "string" || !message.trim()) {
        return { ok: false, error: "MESSAGE_REQUIRED", successCount: 0, failedCount: 0, results: [] };
    }

    const results = [];
    for (const guild of client.guilds.cache.values()) {
        try {
            const botMember = await getBotMember(guild);
            const channel = guild.channels.cache.find(candidate =>
                isTextChannel(candidate) &&
                hasPermissions(candidate, botMember, ["SendMessages", "EmbedLinks"])
            );

            if (!channel) {
                results.push({
                    guildId: guild.id,
                    guildName: guild.name,
                    ok: false,
                    error: "NO_SENDABLE_CHANNEL"
                });
                continue;
            }

            await channel.send({
                embeds: [{
                    color: 0xff66aa,
                    description: message,
                    timestamp: new Date().toISOString()
                }]
            });
            results.push({
                guildId: guild.id,
                guildName: guild.name,
                channelName: channel.name,
                ok: true
            });
        } catch (error) {
            results.push({
                guildId: guild.id,
                guildName: guild.name,
                ok: false,
                ...errorResult(error)
            });
        }
    }

    const successCount = results.filter(result => result.ok).length;
    const failedCount = results.length - successCount;
    return { ok: failedCount === 0, successCount, failedCount, results };
}
