import { Client, GatewayIntentBits, Partials, ActivityType } from "discord.js";
import dotenv from "dotenv";
import fs from "fs";
import cron from "node-cron";
import express from "express";
import api from "./api.js";
import { fileURLToPath } from "url";
import { commands, loadCommands, registerGuildCommands } from "./src/commandLoader.js";
import { handleGuildCreate } from "./src/guildSetup.js";
import { syncGuildRegistry } from "./src/guildRegistry.js";
import { syncGuildLevelRoles } from "./src/levelRoleService.js";
import { readJson } from "./src/dataPaths.js";
import { registerBotEvents } from "./src/botEvents.js";
import {
    sendDailyRanking,
    rolloverDailyRanking,
    sendWeeklyRanking,
    sendMonthlyRanking
} from "./src/ranking.js";
import { sendCasinoRanking } from "./src/casinoRanking.js";
import { rolloverCasinoDaily } from "./src/casinoStore.js";
import { recoverBlackjackGames } from "./commands/blackjack.js";
import { recoverDuelMatches, sweepDuelMatches } from "./src/duelInteraction.js";
import { sendLogToAPI } from "./src/externalApi.js";

// .env を読み込んで、起動前に環境変数を準備する
dotenv.config({ path: fileURLToPath(new URL("./.env", import.meta.url)) });

// Discord クライアントを作成
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildVoiceStates
    ],
    partials: [Partials.Message, Partials.Reaction, Partials.User]
});

// 新しいサーバーに入ったときは、welcome メッセージと guild コマンド登録を行う
client.on("guildCreate", async (guild) => {
    await handleGuildCreate(guild);
    syncGuildRegistry(client.guilds.cache.values());
});

client.on("guildDelete", () => {
    syncGuildRegistry(client.guilds.cache.values());
});

// Bot が ready になったら、コマンドを読み込みして既存 guild にも登録する
client.once("ready", async () => {
    console.log("✔ Bot 起動完了！");
    await loadCommands();
    console.log("✔ コマンド読み込み完了（commands フォルダ）");
    try {
        await recoverBlackjackGames(client);
    } catch (error) {
        console.error("ブラックジャックの起動時復旧に失敗しました:", error);
    }
    try {
        await recoverDuelMatches(client);
    } catch (error) {
        console.error("DUELの起動時復旧に失敗しました:", error);
    }
    const duelSweepTimer = setInterval(() => {
        sweepDuelMatches(client).catch(error => {
            console.error("DUEL期限切れ処理に失敗しました:", error);
        });
    }, 15_000);
    duelSweepTimer.unref();

    for (const guild of client.guilds.cache.values()) {
        await registerGuildCommands(guild);
    }
    const levels = readJson("levels.json", {});
    for (const guild of client.guilds.cache.values()) {
        try {
            const result = await syncGuildLevelRoles(guild, levels);
            console.info(
                `Levelロール起動時同期完了: guild=${guild.id}, 対象=${result.targetUsers}, 変更=${result.changedUsers}, 付与=${result.rolesGranted}, 変更なし=${result.unchangedUsers}, ユーザー同期エラー=${result.userSyncErrors}, 設定警告=${result.configurationWarnings}`,
            );
        } catch (error) {
            console.error(
                `Levelロール起動時同期に失敗しました (guild=${guild.id}):`,
                error,
            );
        }
    }
    syncGuildRegistry(client.guilds.cache.values());
    // status画面に総えっちがに数、導入サーバー数、Ping値を表示する
    const totalJsonPath = fileURLToPath(new URL("./data/total.json", import.meta.url));

    function getTotalCount() {
        try {
            const raw = fs.readFileSync(totalJsonPath, "utf8");
            if (!raw.trim()) {
                return 0;
            }

            const parsed = JSON.parse(raw);
            if (typeof parsed === "number") {
                return parsed;
            }
            if (typeof parsed === "string") {
                return Number(parsed) || 0;
            }
            if (Array.isArray(parsed)) {
                return parsed.reduce((sum, value) => sum + (Number(value) || 0), 0);
            }
            if (parsed && typeof parsed === "object") {
                return Object.values(parsed).reduce((sum, value) => sum + (Number(value) || 0), 0);
            }
            return 0;
        } catch (error) {
            console.error("総えっちがに数の取得に失敗しました:", error.message);
            return 0;
        }
    }

    async function updatePresence() {
        try {
            await client.user.setPresence({
                activities: [{
                    name: `🦀総えっちがに数 ${getTotalCount().toLocaleString()}！ | 🐟${client.guilds.cache.size.toLocaleString()}サーバーに導入中 | 📈Ping ${client.ws.ping}ms | 👀/help`,
                    type: ActivityType.Watching
                }],
                status: "online"
            });
        } catch (error) {
            console.error("Presence 更新に失敗しました:", error.message);
        }
    }

    updatePresence();

    setInterval(() => {
        updatePresence();
    }, 1000);
});


// API サーバーを起動して、外部 CLI から bot を制御できるようにする
const app = express();
app.use(express.json());
app.use('/api', api(client));

app.listen(3000, () => {
    console.log('CLI API Server 起動: http://localhost:3000');
});

// 毎日 / 毎週 / 毎月のランキングを自動投稿
const cronOptions = { timezone: "Asia/Tokyo" };

cron.schedule("0 0 * * *", async () => {
    rolloverDailyRanking();
    await sendCasinoRanking(client);
    await rolloverCasinoDaily();
}, cronOptions);

cron.schedule("59 59 23 * * *", async () => {
    await sendDailyRanking(client);
}, cronOptions);

cron.schedule("0 0 * * 1", async () => {
    await sendWeeklyRanking(client);
}, cronOptions);

cron.schedule("0 0 1 * *", async () => {
    await sendMonthlyRanking(client);
}, cronOptions);

registerBotEvents(client, { sendLogToAPI, commands });

client.login(process.env.TOKEN);
