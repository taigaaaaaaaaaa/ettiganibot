import { PermissionFlagsBits } from "discord.js";

export const LEVEL_ROLES = [
  { level: 10, name: "えっちがにLv.10✨" },
  { level: 20, name: "えっちがにLv.20✨" },
  { level: 30, name: "えっちがにLv.30✨" },
  { level: 40, name: "えっちがにLv.40✨" },
  { level: 50, name: "えっちがにLv.50✨" },
  { level: 100, name: "えっちがにLv.100✨" },
];

const LEVEL_ROLE_COLOR = 0x808080;
const loggedWarnings = new Set();

function logWarningOnce(guildId, key, message) {
  const warningKey = `${guildId}:${key}`;
  if (loggedWarnings.has(warningKey)) {
    return;
  }

  loggedWarnings.add(warningKey);
  console.warn(message);
}

function formatDiscordError(error) {
  const code = error?.code ? ` (code=${error.code})` : "";
  return `Discord APIエラー${code}: ${error?.message || "詳細不明"}`;
}

function addSetupWarning(guild, warnings, key, message) {
  warnings.push({ key, message });
  logWarningOnce(
    guild.id,
    key,
    `Levelロール設定警告:\nguild=${guild.id}\nreason=${message}`,
  );
}

export async function ensureLevelRoles(guild) {
  const roles = new Map();
  const warnings = [];
  let botMember = guild.members.me;

  if (!botMember) {
    try {
      botMember = await guild.members.fetchMe();
    } catch (error) {
      addSetupWarning(
        guild,
        warnings,
        `bot-member:${error?.code || error?.message}`,
        `Botメンバー情報を取得できません: ${formatDiscordError(error)}`,
      );
    }
  }

  const hasManageRoles = Boolean(
    botMember?.permissions?.has(PermissionFlagsBits.ManageRoles),
  );
  if (!hasManageRoles) {
    addSetupWarning(
      guild,
      warnings,
      "manage-roles",
      "BotにManage Roles権限がありません。",
    );
  }

  for (const levelRole of LEVEL_ROLES) {
    try {
      const matchingRoles = guild.roles.cache.filter(
        (role) => role.name === levelRole.name,
      );
      let role =
        matchingRoles.find((candidate) => !candidate.managed) ??
        matchingRoles.first();

      if (!role) {
        if (!hasManageRoles) {
          continue;
        }

        role = await guild.roles.create({
          name: levelRole.name,
          colors: { primaryColor: LEVEL_ROLE_COLOR },
          permissions: [],
          hoist: false,
          mentionable: false,
          reason: "Level報酬ロールの設定",
        });
      }

      roles.set(levelRole.level, role);

      if (role.managed) {
        continue;
      }

      if (!hasManageRoles || role.colors?.primaryColor === LEVEL_ROLE_COLOR) {
        continue;
      }

      try {
        await role.edit({
          colors: { primaryColor: LEVEL_ROLE_COLOR },
          reason: "Level報酬ロールの色を統一",
        });
      } catch (error) {
        addSetupWarning(
          guild,
          warnings,
          `color:${role.id}:${error?.code || error?.message}`,
          `ロール「${levelRole.name}」の色を更新できません: ${formatDiscordError(error)}`,
        );
      }
    } catch (error) {
      addSetupWarning(
        guild,
        warnings,
        `prepare:${levelRole.level}:${error?.code || error?.message}`,
        `ロール「${levelRole.name}」を準備できません: ${formatDiscordError(error)}`,
      );
    }
  }

  return { roles, warnings, botMember };
}

function getGrantBlock(role, botMember) {
  if (!botMember?.permissions?.has(PermissionFlagsBits.ManageRoles)) {
    return {
      key: "manage-roles",
      reason: "BotにManage Roles権限がありません",
    };
  }
  if (role.managed) {
    return {
      key: "managed",
      reason: "managedロールのため管理できません",
    };
  }
  if (!botMember.roles?.highest) {
    return {
      key: "highest-role-unavailable",
      reason: "Botの最高ロールを確認できません",
    };
  }

  try {
    if (role.comparePositionTo(botMember.roles.highest) >= 0) {
      return {
        key: "hierarchy",
        reason: "Botの最高ロール以上にあるため管理できません",
      };
    }
  } catch (error) {
    return {
      key: `hierarchy-check:${error?.code || error?.message}`,
      reason: `ロール階層を確認できません: ${formatDiscordError(error)}`,
    };
  }

  return null;
}

export async function syncLevelRoles(member, level, roles, botMember) {
  if (!member || member.user.bot) {
    return { added: 0, changed: false, warningKeys: [] };
  }

  const guildId = member.guild?.id || "unknown";
  const eligibleRoles = LEVEL_ROLES.filter(
    (levelRole) => level >= levelRole.level,
  )
    .map((levelRole) => roles.get(levelRole.level))
    .filter(Boolean);
  const missingRoles = eligibleRoles.filter(
    (role) => !member.roles.cache.has(role.id),
  );
  const manageableRoles = [];
  const warningKeys = [];

  for (const role of missingRoles) {
    const block = getGrantBlock(role, botMember);
    if (!block) {
      manageableRoles.push(role);
      continue;
    }

    warningKeys.push(`${role.id}:${block.key}`);
    logWarningOnce(
      guildId,
      block.key,
      [
        "Levelロール付与スキップ:",
        `guild=${guildId}`,
        `role=${role.name}`,
        `reason=${block.reason}`,
      ].join("\n"),
    );
  }

  if (manageableRoles.length === 0) {
    return { added: 0, changed: false, warningKeys };
  }

  await member.roles.add(
    manageableRoles.map((role) => role.id),
    `Level ${level}報酬ロールの同期`,
  );
  return {
    added: manageableRoles.length,
    changed: true,
    warningKeys,
  };
}

export async function syncGuildLevelRoles(guild, levels) {
  const result = {
    targetUsers: 0,
    changedUsers: 0,
    rolesGranted: 0,
    unchangedUsers: 0,
    userSyncErrors: 0,
    configurationWarnings: 0,
  };
  const { roles, warnings, botMember } = await ensureLevelRoles(guild);
  const warningKeys = new Set(warnings.map((warning) => warning.key));

  const members = await guild.members.fetch();
  for (const [userId, level] of Object.entries(levels)) {
    const member = members.get(userId);
    if (!member || member.user.bot) continue;

    result.targetUsers += 1;
    try {
      const syncResult = await syncLevelRoles(
        member,
        level,
        roles,
        botMember,
      );
      syncResult.warningKeys.forEach((key) => warningKeys.add(`grant:${key}`));
      result.rolesGranted += syncResult.added;
      if (syncResult.changed) {
        result.changedUsers += 1;
      } else {
        result.unchangedUsers += 1;
      }
    } catch (error) {
      result.userSyncErrors += 1;
      console.error(
        `Levelロール同期エラー (guild=${guild.id}, user=${userId}):`,
        error,
      );
    }
  }

  result.configurationWarnings = warningKeys.size;
  return result;
}
