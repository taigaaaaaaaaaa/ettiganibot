import dotenv from "dotenv";
dotenv.config();

const command = process.argv[2];
const args = process.argv.slice(3);

async function api(path, body) {
  const res = await fetch(`http://localhost:3000/api/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-cli-key": process.env.CLI_KEY
    },
    body: JSON.stringify(body)
  });

  return await res.json();
}

async function main() {
  switch (command) {
    case "servers": {
      const result = await api("guilds", {});
      if (!result.ok) {
        console.error(`サーバー一覧の取得に失敗しました: ${result.error}`);
        process.exitCode = 1;
        break;
      }

      console.log(`Bot導入サーバー一覧 (${result.guilds.length}件)`);
      if (result.guilds.length === 0) {
        console.log("Botが参加しているサーバーはありません。");
        break;
      }

      for (const guild of result.guilds) {
        console.log(`- ${guild.name} (${guild.id})`);
      }
      break;
    }

    case "ban":
      console.log(await api("ban", { userId: args[0], guildId: args[1] }));
      break;

    case "kick":
      console.log(await api("kick", { userId: args[0], guildId: args[1] }));
      break;

    case "send": {
      const [channelId, ...messageParts] = args;
      const message = messageParts.join(" ").replace(/\\n/g, "\n");
      if (!channelId || !message.trim()) {
        console.error("使い方: node cli.js send <チャンネルID> <メッセージ>");
        process.exitCode = 1;
        break;
      }

      const result = await api("send", { channelId, message });
      if (result.ok) {
        console.log(`チャンネルへ送信しました: ${result.channelName || channelId}`);
      } else {
        console.error(`送信に失敗しました: ${describeError(result.error, result.detail)}`);
        process.exitCode = 1;
      }
      break;
    }

    case "broadcast": {
      if (args[0] !== "--confirm") {
        console.log("⚠ broadcastは全サーバーへメッセージを送信します。\n実行するには --confirm を指定してください。");
        process.exitCode = 1;
        break;
      }

      const message = args.slice(1).join(" ").replace(/\\n/g, "\n");
      if (!message.trim()) {
        console.error("使い方: node cli.js broadcast --confirm <メッセージ>");
        process.exitCode = 1;
        break;
      }

      const result = await api("broadcast", { message });
      if (!Array.isArray(result.results)) {
        console.error(`一斉送信に失敗しました: ${describeError(result.error, result.detail)}`);
        process.exitCode = 1;
        break;
      }

      console.log(`全サーバー送信結果: 成功 ${result.successCount || 0} / 失敗 ${result.failedCount || 0}`);
      for (const failed of result.results || []) {
        if (!failed.ok) {
          console.error(`- ${failed.guildName} (${failed.guildId}): ${describeError(failed.error, failed.detail)}`);
        }
      }
      if (!result.ok) {
        process.exitCode = 1;
      }
      break;
    }

    case "channel-create": {
      if (args[0] !== "--confirm") {
        console.log("⚠ この操作はDiscordサーバーにチャンネルを作成します。\n実行するには --confirm を指定してください。");
        process.exitCode = 1;
        break;
      }

      const [guildId, channelName, ...roleIds] = args.slice(1);
      if (!guildId || !channelName || roleIds.length === 0) {
        console.error("使い方: node cli.js channel-create --confirm <guildId> <channelName> <roleId...>");
        process.exitCode = 1;
        break;
      }

      const result = await api("channel-create", { guildId, channelName, roleIds });
      if (!result.ok) {
        console.error(`チャンネル作成に失敗しました: ${describeError(result.error, result.detail)}`);
        process.exitCode = 1;
        break;
      }

      console.log("チャンネルを作成しました。");
      console.log(`サーバー: ${result.guildName}`);
      console.log(`チャンネル: #${result.channelName}`);
      console.log(`チャンネルID: ${result.channelId}`);
      console.log("閲覧可能ロール:");
      for (const role of result.roles) {
        console.log(`- ${role.name}`);
      }
      break;
    }

    default:
      console.log([
        "使えるコマンド:",
        "  node cli.js servers",
        "  node cli.js ban <ユーザーID> <サーバーID>",
        "  node cli.js kick <ユーザーID> <サーバーID>",
        "  node cli.js send <チャンネルID> <メッセージ>",
        "  node cli.js broadcast --confirm <メッセージ>",
        "  node cli.js channel-create --confirm <guildId> <channelName> <roleId...>"
      ].join("\n"));
  }
}

function describeError(error, detail) {
  const messages = {
    "APIキーが不正": "CLI_KEYが一致しません。",
    CHANNEL_ID_REQUIRED: "チャンネルIDが指定されていません。",
    GUILD_ID_REQUIRED: "サーバーIDが指定されていません。",
    GUILD_NOT_FOUND_OR_NOT_JOINED: "サーバーが見つからないか、Botが参加していません。",
    BOT_NOT_IN_GUILD: "Botがそのサーバーに参加していません。",
    CHANNEL_NAME_REQUIRED: "チャンネル名が指定されていません。",
    ROLE_IDS_REQUIRED: "閲覧を許可するロールIDを1つ以上指定してください。",
    ROLE_NOT_IN_GUILD: "指定ロールがこのサーバーに存在しません。別サーバーのロールや@everyoneは指定できません。",
    MISSING_MANAGE_CHANNELS_PERMISSION: "Botにチャンネルの作成・管理権限（Manage Channels）がありません。",
    CHANNEL_NOT_FOUND: "チャンネルが見つかりません。",
    NOT_SENDABLE_TEXT_CHANNEL: "テキスト送信できるチャンネルではありません。",
    MISSING_SEND_PERMISSION: "Botにメッセージ送信権限がありません。",
    NO_SENDABLE_CHANNEL: "送信可能なチャンネルがありません。",
    MESSAGE_REQUIRED: "メッセージが空です。",
    DISCORD_API_ERROR: `Discord APIエラー: ${detail || "詳細不明"}`
  };
  return messages[error] || error || "不明なエラー";
}

main().catch(error => {
  console.error(`CLI APIへの接続に失敗しました: ${error.message}`);
  process.exitCode = 1;
});
