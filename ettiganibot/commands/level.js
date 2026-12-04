import fs from "fs";
import { readJson, dataPath } from "../src/dataPaths.js";
import { LEVEL_ROLES } from "../src/levelRoleService.js";

function getLevel(total) {
    return Math.floor(Math.sqrt(total));
}

function getTotalCount() {
    let total = 0;
    const today = readJson("counts.json", {});
    total += Object.values(today).reduce((a, b) => a + b, 0);
    return total;
}

export const data = {
    name: "level",
    description: "あなたのレベルを表示します"
};

export async function execute(interaction) {

    const userId = interaction.user.id;

    const levels = readJson("levels.json", {});

    // 累計えっちがに数
    const total = getTotalCount();

    // レベル計算
    const level = getLevel(total);

    // levels.json に保存されているレベル（なければ0）
    const savedLevel = levels[userId] || 0;

    const earnedRoles = LEVEL_ROLES.filter(
        (role) => savedLevel >= role.level,
    );
    const nextRole = LEVEL_ROLES.find((role) => savedLevel < role.level);
    const roleProgress = nextRole
        ? `次のロール：\n🔒 ${nextRole.name}\nあと${nextRole.level - savedLevel}Level`
        : "🎉 すべてのえっちがにLevelロールを獲得済み";
    const earnedRoleList = earnedRoles.length
        ? earnedRoles.map((role) => `✨ Lv.${role.level}`).join("\n")
        : "まだありません";

    await interaction.reply(
        `👤 <@${userId}> の現在のレベルは **Lv.${savedLevel}** です！\n（累計えっちがに数：${total} 回）\n\n獲得済み：\n${earnedRoleList}\n\n${roleProgress}`,
    );
};