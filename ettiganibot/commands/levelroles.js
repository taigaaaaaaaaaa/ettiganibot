import { MessageFlags } from "discord.js";
import { readJson } from "../src/dataPaths.js";
import { syncGuildLevelRoles } from "../src/levelRoleService.js";
import { denyNonAdministrator } from "./verification/common.js";

export const data = {
  name: "levelroles",
  description: "Levelロールを管理します",
  options: [
    {
      type: 1,
      name: "sync",
      description: "このサーバーのLevelロールを再同期します",
    },
  ],
};

export async function execute(interaction) {
  if (await denyNonAdministrator(interaction)) return;
  if (!interaction.inGuild() || !interaction.guild) {
    return interaction.reply({
      content: "❌ このコマンドはサーバー内で実行してください。",
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const levels = readJson("levels.json", {});
    const result = await syncGuildLevelRoles(interaction.guild, levels);
    await interaction.editReply(
      [
        "✅ Levelロールの同期が完了しました。",
        `対象ユーザー：${result.targetUsers}人`,
        `変更ユーザー：${result.changedUsers}人`,
        `ロール付与：${result.rolesGranted}件`,
        `変更なし：${result.unchangedUsers}人`,
        `ユーザー同期エラー：${result.userSyncErrors}件`,
        `設定警告：${result.configurationWarnings}件`,
      ].join("\n"),
    );
  } catch (error) {
    console.error(
      `Levelロール手動同期に失敗しました (guild=${interaction.guildId}):`,
      error,
    );
    await interaction.editReply(
      `❌ Levelロール同期に失敗しました: ${error.message}`,
    );
  }
}
