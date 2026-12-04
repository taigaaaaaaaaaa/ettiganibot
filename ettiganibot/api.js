import express from "express";
import { createPrivateTextChannel } from "./src/channelService.js";
import { sendToAllGuilds, sendToChannel } from "./src/messageService.js";
import { createTerminalRouter } from "./src/terminalApi.js";

const router = express.Router();

export default (client) => {
  router.use("/terminal", createTerminalRouter());

  // APIキーチェック
  router.use((req, res, next) => {
    if (!process.env.CLI_KEY || req.headers["x-cli-key"] !== process.env.CLI_KEY) {
      return res.status(403).json({ ok: false, error: "APIキーが不正" });
    }
    next();
  });

  // Bot が参加しているサーバー一覧
  router.post("/guilds", (req, res) => {
    const guilds = [...client.guilds.cache.values()].map(guild => ({
      id: guild.id,
      name: guild.name
    }));

    res.json({ ok: true, guilds });
  });

  // BAN
  router.post("/ban", async (req, res) => {
    const { guildId, userId } = req.body;

    try {
      const guild = await client.guilds.fetch(guildId);
      const member = await guild.members.fetch(userId);

      await member.ban({ reason: "CLIからBAN実行" });
      res.json({ ok: true, message: `${userId} をBANしました` });
    } catch (err) {
      res.json({ ok: false, error: err.message });
    }
  });

  // KICK
  router.post("/kick", async (req, res) => {
    const { guildId, userId } = req.body;

    try {
      const guild = await client.guilds.fetch(guildId);
      const member = await guild.members.fetch(userId);

      await member.kick("CLIからKICK実行");
      res.json({ ok: true, message: `${userId} をKICKしました` });
    } catch (err) {
      res.json({ ok: false, error: err.message });
    }
  });

  // 指定チャンネルへのメッセージ送信
  router.post("/send", async (req, res) => {
    const { channelId, message } = req.body || {};
    const result = await sendToChannel(client, channelId, message);
    res.json(result);
  });

  // 全 Guild への一斉送信
  router.post("/broadcast", async (req, res) => {
    const { message } = req.body || {};
    const result = await sendToAllGuilds(client, message);
    res.json(result);
  });

  // 閲覧制限付きテキストチャンネル作成
  router.post("/channel-create", async (req, res) => {
    const { guildId, channelName, roleIds } = req.body || {};
    try {
      const result = await createPrivateTextChannel(client, guildId, channelName, roleIds);
      res.json(result);
    } catch (error) {
      res.json({
        ok: false,
        error: "DISCORD_API_ERROR",
        detail: error.message || "Discord APIでエラーが発生しました"
      });
    }
  });

  return router;
};
