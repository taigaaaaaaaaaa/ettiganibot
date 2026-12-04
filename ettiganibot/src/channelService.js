import { ChannelType, PermissionFlagsBits } from "discord.js";

function apiError(error) {
    if (Number(error?.code) === 10004) {
        return { ok: false, error: "GUILD_NOT_FOUND_OR_NOT_JOINED" };
    }
    if (Number(error?.code) === 10007) {
        return { ok: false, error: "BOT_NOT_IN_GUILD" };
    }
    if (Number(error?.code) === 50013) {
        return { ok: false, error: "MISSING_MANAGE_CHANNELS_PERMISSION" };
    }

    return {
        ok: false,
        error: "DISCORD_API_ERROR",
        detail: error?.message || "Discord APIでエラーが発生しました"
    };
}

export async function createPrivateTextChannel(client, guildId, channelName, roleIds) {
    if (typeof guildId !== "string" || !guildId.trim()) {
        return { ok: false, error: "GUILD_ID_REQUIRED" };
    }
    if (typeof channelName !== "string" || !channelName.trim()) {
        return { ok: false, error: "CHANNEL_NAME_REQUIRED" };
    }
    if (!Array.isArray(roleIds) || roleIds.length === 0) {
        return { ok: false, error: "ROLE_IDS_REQUIRED" };
    }

    let guild;
    try {
        guild = await client.guilds.fetch(guildId);
    } catch (error) {
        return apiError(error);
    }
    if (!guild || !guild.members) {
        return { ok: false, error: "GUILD_NOT_FOUND_OR_NOT_JOINED" };
    }

    let botMember;
    try {
        botMember = guild.members.me || await guild.members.fetchMe();
    } catch (error) {
        if (Number(error?.code) === 10007) {
            return { ok: false, error: "BOT_NOT_IN_GUILD" };
        }
        return apiError(error);
    }

    if (!botMember) {
        return { ok: false, error: "BOT_NOT_IN_GUILD" };
    }
    if (!botMember.permissions?.has(PermissionFlagsBits.ManageChannels)) {
        return { ok: false, error: "MISSING_MANAGE_CHANNELS_PERMISSION" };
    }

    const roles = [];
    for (const roleId of [...new Set(roleIds)]) {
        if (typeof roleId !== "string" || !roleId.trim() || roleId === guild.id) {
            return { ok: false, error: "ROLE_NOT_IN_GUILD" };
        }

        let role;
        try {
            role = await guild.roles.fetch(roleId);
        } catch (error) {
            if (Number(error?.code) === 10011 || Number(error?.code) === 50035) {
                return { ok: false, error: "ROLE_NOT_IN_GUILD" };
            }
            return apiError(error);
        }
        if (!role || role.guild?.id !== guild.id) {
            return { ok: false, error: "ROLE_NOT_IN_GUILD" };
        }
        roles.push(role);
    }

    const permissionOverwrites = [
        {
            id: guild.roles.everyone.id,
            deny: [PermissionFlagsBits.ViewChannel]
        },
        ...roles.map(role => ({
            id: role.id,
            allow: [PermissionFlagsBits.ViewChannel]
        })),
        {
            id: botMember.id,
            allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ManageChannels
            ]
        }
    ];

    let channel;
    try {
        channel = await guild.channels.create({
            name: channelName,
            type: ChannelType.GuildText,
            permissionOverwrites
        });
    } catch (error) {
        return apiError(error);
    }

    return {
        ok: true,
        guildName: guild.name,
        channelName: channel.name,
        channelId: channel.id,
        roles: roles.map(role => ({ id: role.id, name: role.name }))
    };
}
