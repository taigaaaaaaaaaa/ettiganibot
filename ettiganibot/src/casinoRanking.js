import fs from "node:fs";
import { loadSettings } from "../setting.js";
import { dataPath } from "./dataPaths.js";
import { createRankingEmbed } from "./rankingEmbed.js";
import { getRankingChannel } from "./rankingChannel.js";
import { parseLosslessJson } from "./losslessJson.js";

function isFiniteCasinoValue(value) {
    return typeof value === "bigint" || Number.isFinite(value);
}

function isCasinoAccount(account) {
    return account && typeof account === "object" && isFiniteCasinoValue(account.balance);
}

function collectCasinoAccounts(casinoData) {
    const accounts = new Map();
    if (!casinoData || typeof casinoData !== "object" || Array.isArray(casinoData)) {
        return accounts;
    }

    const addAccount = (userId, account) => {
        if (!isCasinoAccount(account)) return;
        const current = accounts.get(userId);
        if (!current || account.balance > current.balance) {
            accounts.set(userId, account);
        }
    };

    for (const [key, value] of Object.entries(casinoData)) {
        if (isCasinoAccount(value)) {
            addAccount(key, value);
            continue;
        }
        if (!value || typeof value !== "object" || Array.isArray(value)) continue;
        for (const [userId, account] of Object.entries(value)) {
            addAccount(userId, account);
        }
    }
    return accounts;
}

function getTopFive(accounts, getScore) {
    return [...accounts.entries()]
        .map(([userId, account]) => ({ userId, score: getScore(account) }))
        .filter(entry => isFiniteCasinoValue(entry.score))
        .sort((left, right) => left.score === right.score
            ? (left.userId < right.userId ? -1 : left.userId > right.userId ? 1 : 0)
            : left.score > right.score ? -1 : 1)
        .slice(0, 5);
}

async function rankingLines(client, entries, valueLabel, userNames) {
    if (entries.length === 0) return ["ランキングデータはありませんでした。"];

    return Promise.all(entries.map(async ({ userId, score }, index) => {
        if (!userNames.has(userId)) {
            userNames.set(
                userId,
                Promise.resolve()
                    .then(() => client.users.fetch(userId))
                    .then(user => user?.username || "不明なユーザー")
                    .catch(() => "不明なユーザー")
            );
        }
        const name = await userNames.get(userId);
        return `${index + 1}位 ${name}（${valueLabel} ${score.toLocaleString("ja-JP")}）`;
    }));
}

export async function sendCasinoRanking(client) {
    try {
        const settings = loadSettings();
        const casinoFile = dataPath("casino.json");
        const casinoData = fs.existsSync(casinoFile)
            ? parseLosslessJson(fs.readFileSync(casinoFile, "utf8"))
            : {};
        const accounts = collectCasinoAccounts(casinoData);
        const duelRanked = getTopFive(accounts, account =>
            Number.isSafeInteger(account.duel?.rating) ? account.duel.rating : Number.NaN
        );
        const totalRanked = getTopFive(accounts, account =>
            isFiniteCasinoValue(account.periods?.total) && account.periods.total >= 0
                ? account.periods.total
                : Number.NaN
        );

        for (const guild of client.guilds.cache.values()) {
            const guildId = guild.id;
            const channel = await getRankingChannel(client, guild, settings);
            if (!channel) {
                console.log(`ettigani$ランキング：${guildId} の送信先が見つからない`);
                continue;
            }

            const userNames = new Map();
            const duelLines = await rankingLines(client, duelRanked, "RATE", userNames);
            const totalLines = await rankingLines(client, totalRanked, "ettigani$", userNames);
            const lines = [
                "⚔️ DUEL RATEランキング",
                ...duelLines,
                "",
                "💰 ettigani$ランキング（累計）",
                ...totalLines
            ];
            await channel.send({
                embeds: [createRankingEmbed("Casinoランキング", lines)]
            });
        }
    } catch (error) {
        console.error("Casinoランキングエラー:", error);
    }
}
