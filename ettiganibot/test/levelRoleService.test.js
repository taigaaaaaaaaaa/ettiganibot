import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Collection, PermissionFlagsBits } from "discord.js";
import { execute as syncLevelRolesCommand } from "../commands/levelroles.js";
import {
  ensureLevelRoles,
  LEVEL_ROLES,
  syncGuildLevelRoles,
  syncLevelRoles,
} from "../src/levelRoleService.js";

let guildNumber = 0;
const originalWarn = console.warn;
const originalError = console.error;
const warnings = [];

beforeEach(() => {
  warnings.length = 0;
  console.warn = (message) => warnings.push(String(message));
  console.error = () => {};
});
afterEach(() => {
  console.warn = originalWarn;
  console.error = originalError;
});

function makeMember(id, { bot = false, failAdd = false } = {}) {
  const member = {
    id,
    user: { id, bot },
    addedRoleIds: [],
    roles: {
      cache: new Collection(),
      add: async (roleIds) => {
        if (failAdd) throw new Error("role assignment failed");
        member.addedRoleIds.push(...roleIds);
        for (const roleId of roleIds) {
          member.roles.cache.set(roleId, { id: roleId });
        }
      },
    },
  };
  return member;
}

function makeGuild({
  existingLevels = LEVEL_ROLES.map(({ level }) => level),
  roleOptions = {},
  hasManageRoles = true,
  members = [],
} = {}) {
  const guildId = `level-test-${++guildNumber}`;
  const counters = {
    setPosition: 0,
    setPositions: 0,
    roleSetPosition: 0,
    positionReads: 0,
    rawPositionReads: 0,
    hierarchyChecks: 0,
    createOptions: [],
    editedRoles: [],
  };
  const roleCache = new Collection();

  const makeRole = (id, name, options = {}) => {
    let positionValue = options.position ?? 10;
    const role = {
      id,
      name,
      managed: options.managed ?? false,
      colors: { primaryColor: options.primaryColor ?? 0x808080 },
      comparePositionTo: () => {
        counters.hierarchyChecks += 1;
        return options.manageable === false ? 0 : -1;
      },
      edit: async (editOptions) => {
        counters.editedRoles.push({ id, name, options: editOptions });
        if (editOptions.colors?.primaryColor !== undefined) {
          role.colors.primaryColor = editOptions.colors.primaryColor;
        }
        return role;
      },
      setPosition: async () => {
        counters.roleSetPosition += 1;
      },
    };
    Object.defineProperty(role, "position", {
      get() {
        counters.positionReads += 1;
        return positionValue;
      },
    });
    Object.defineProperty(role, "rawPosition", {
      get() {
        counters.rawPositionReads += 1;
        return positionValue;
      },
    });
    return role;
  };

  const everyone = makeRole(guildId, "@everyone");
  roleCache.set(everyone.id, everyone);
  const normalRole = makeRole(`${guildId}-normal`, "normal");
  roleCache.set(normalRole.id, normalRole);

  const botRole = makeRole(`${guildId}-bot-role`, "Bot");
  const botMember = {
    id: `${guildId}-bot`,
    permissions: {
      has: (permission) =>
        permission === PermissionFlagsBits.ManageRoles && hasManageRoles,
    },
    roles: { highest: botRole },
  };

  const guildMembers = new Collection(
    members.map((member) => [member.id, member]),
  );
  const guild = {
    id: guildId,
    name: guildId,
    members: {
      me: botMember,
      fetchMe: async () => botMember,
      fetch: async () => guildMembers,
    },
    roles: {
      cache: roleCache,
      create: async (options) => {
        counters.createOptions.push(options);
        const definition = LEVEL_ROLES.find(
          (levelRole) => levelRole.name === options.name,
        );
        const role = makeRole(
          `${guildId}-level-${definition.level}`,
          options.name,
          { primaryColor: options.colors.primaryColor },
        );
        roleCache.set(role.id, role);
        return role;
      },
      setPosition: async () => {
        counters.setPosition += 1;
      },
      setPositions: async () => {
        counters.setPositions += 1;
      },
    },
    counters,
    normalRole,
    botMember,
    memberCache: guildMembers,
  };
  for (const member of members) {
    member.guild = guild;
  }

  for (const level of existingLevels) {
    const definition = LEVEL_ROLES.find(
      (levelRole) => levelRole.level === level,
    );
    const options = roleOptions[level] || {};
    const role = makeRole(
      `${guildId}-level-${level}`,
      definition.name,
      options,
    );
    roleCache.set(role.id, role);
  }

  return guild;
}

function assertNoPositionMutation(guild) {
  assert.equal(guild.counters.setPosition, 0);
  assert.equal(guild.counters.setPositions, 0);
  assert.equal(guild.counters.roleSetPosition, 0);
  assert.equal(guild.counters.positionReads, 0);
  assert.equal(guild.counters.rawPositionReads, 0);
}

test("creates missing Level roles without a position or deprecated color option", async () => {
  const guild = makeGuild({ existingLevels: [] });
  const { roles } = await ensureLevelRoles(guild);

  assert.equal(roles.size, LEVEL_ROLES.length);
  assert.equal(guild.counters.createOptions.length, LEVEL_ROLES.length);
  for (const options of guild.counters.createOptions) {
    assert.equal(Object.hasOwn(options, "position"), false);
    assert.equal(Object.hasOwn(options, "color"), false);
    assert.equal(options.colors.primaryColor, 0x808080);
  }
  assertNoPositionMutation(guild);
});

test("reuses existing Level roles without reading or changing their positions", async () => {
  const guild = makeGuild();
  const { roles } = await ensureLevelRoles(guild);

  assert.equal(roles.size, LEVEL_ROLES.length);
  assert.equal(guild.counters.createOptions.length, 0);
  assert.equal(guild.counters.hierarchyChecks, 0);
  assertNoPositionMutation(guild);
});

test("does not move existing Level roles even when they are above the Bot role", async () => {
  const guild = makeGuild({
    roleOptions: Object.fromEntries(
      LEVEL_ROLES.map(({ level }) => [level, { manageable: false, position: 100 }]),
    ),
  });
  const { roles } = await ensureLevelRoles(guild);

  assert.equal(roles.size, LEVEL_ROLES.length);
  assert.equal(guild.counters.hierarchyChecks, 0);
  assertNoPositionMutation(guild);
});

test("startup-style Guild sync never calls any role position API", async () => {
  const member = makeMember("member");
  const guild = makeGuild({ members: [member] });

  const result = await syncGuildLevelRoles(guild, { member: 100 });

  assert.equal(result.rolesGranted, LEVEL_ROLES.length);
  assert.equal(result.userSyncErrors, 0);
  assertNoPositionMutation(guild);
});

test("repeated startup-style syncs never move roles", async () => {
  const member = makeMember("member");
  const guild = makeGuild({ members: [member] });

  await syncGuildLevelRoles(guild, { member: 100 });
  await syncGuildLevelRoles(guild, { member: 100 });

  assertNoPositionMutation(guild);
});

test("repeated /levelroles sync calls never move roles", async () => {
  const guild = makeGuild();
  const interaction = {
    guild,
    guildId: guild.id,
    memberPermissions: {
      has: (permission) => permission === PermissionFlagsBits.Administrator,
    },
    inGuild: () => true,
    deferReply: async () => {},
    editReply: async () => {},
  };

  await syncLevelRolesCommand(interaction);
  await syncLevelRolesCommand(interaction);

  assertNoPositionMutation(guild);
});

test("Level-up ensure and role grant never move roles", async () => {
  const member = makeMember("member");
  const guild = makeGuild();
  member.guild = guild;
  const { roles, botMember } = await ensureLevelRoles(guild);

  const result = await syncLevelRoles(member, 100, roles, botMember);

  assert.equal(result.added, LEVEL_ROLES.length);
  assertNoPositionMutation(guild);
});

test("skips a managed Level role and continues granting other manageable roles", async () => {
  const managedLevel = 20;
  const guild = makeGuild({
    roleOptions: { [managedLevel]: { managed: true } },
  });
  const member = makeMember("member");
  member.guild = guild;
  const { roles, botMember } = await ensureLevelRoles(guild);

  const result = await syncLevelRoles(member, 100, roles, botMember);

  assert.equal(result.added, LEVEL_ROLES.length - 1);
  assert.equal(result.warningKeys.length, 1);
  assert.ok(
    member.addedRoleIds.every(
      (id) => id !== `${guild.id}-level-${managedLevel}`,
    ),
  );
  assert.ok(warnings.some((message) => message.includes("managedロール")));
  assertNoPositionMutation(guild);
});

test("skips all grants without Manage Roles and records a configuration warning", async () => {
  const member = makeMember("member");
  const guild = makeGuild({ hasManageRoles: false, members: [member] });

  const result = await syncGuildLevelRoles(guild, { member: 100 });

  assert.equal(result.rolesGranted, 0);
  assert.equal(result.userSyncErrors, 0);
  assert.ok(result.configurationWarnings > 0);
  assert.ok(warnings.some((message) => message.includes("Manage Roles")));
  assertNoPositionMutation(guild);
});

test("skips a Level role at the Bot hierarchy and still grants other roles", async () => {
  const blockedLevel = 30;
  const guild = makeGuild({
    roleOptions: { [blockedLevel]: { manageable: false } },
  });
  const member = makeMember("member");
  member.guild = guild;
  const { roles, botMember } = await ensureLevelRoles(guild);

  const result = await syncLevelRoles(member, 100, roles, botMember);

  assert.equal(result.added, LEVEL_ROLES.length - 1);
  assert.ok(
    member.addedRoleIds.every(
      (id) => id !== `${guild.id}-level-${blockedLevel}`,
    ),
  );
  assert.ok(
    warnings.some(
      (message) =>
        message.includes("Levelロール付与スキップ:") &&
        message.includes(`guild=${guild.id}`) &&
        message.includes("reason=Botの最高ロール以上にあるため管理できません"),
    ),
  );
  assertNoPositionMutation(guild);
});

test("continues syncing other users when one user's role assignment fails", async () => {
  const failedMember = makeMember("failed", { failAdd: true });
  const successfulMember = makeMember("successful");
  const guild = makeGuild({ members: [failedMember, successfulMember] });

  const result = await syncGuildLevelRoles(guild, {
    failed: 100,
    successful: 10,
  });

  assert.equal(result.userSyncErrors, 1);
  assert.equal(result.rolesGranted, 1);
  assert.deepEqual(successfulMember.addedRoleIds, [
    `${guild.id}-level-10`,
  ]);
  assertNoPositionMutation(guild);
});

test("excludes bots and departed users while preserving sync counts", async () => {
  const bot = makeMember("bot-user", { bot: true });
  const present = makeMember("present");
  const guild = makeGuild({ members: [bot, present] });

  const result = await syncGuildLevelRoles(guild, {
    "bot-user": 100,
    present: 10,
    departed: 100,
  });

  assert.equal(result.targetUsers, 1);
  assert.equal(result.rolesGranted, 1);
  assert.deepEqual(present.addedRoleIds, [`${guild.id}-level-10`]);
  assertNoPositionMutation(guild);
});

test("never edits non-Level roles and uses colors.primaryColor for gray updates", async () => {
  const guild = makeGuild({
    roleOptions: Object.fromEntries(
      LEVEL_ROLES.map(({ level }) => [level, { primaryColor: 0x123456 }]),
    ),
  });

  await ensureLevelRoles(guild);

  assert.equal(guild.counters.editedRoles.length, LEVEL_ROLES.length);
  assert.ok(
    guild.counters.editedRoles.every(
      ({ id, options }) =>
        id.includes("-level-") &&
        options.colors.primaryColor === 0x808080 &&
        !Object.hasOwn(options, "color"),
    ),
  );
  assert.equal(guild.normalRole.colors.primaryColor, 0x808080);
  assertNoPositionMutation(guild);
});

test("deduplicates repeated hierarchy warnings for the same Guild and role", async () => {
  const member = makeMember("member");
  const guild = makeGuild({
    roleOptions: { 10: { manageable: false } },
    members: [member],
  });

  await syncGuildLevelRoles(guild, { member: 10 });
  const firstWarningCount = warnings.length;
  await syncGuildLevelRoles(guild, { member: 10 });

  assert.equal(firstWarningCount, 1);
  assert.equal(warnings.length, firstWarningCount);
  assertNoPositionMutation(guild);
});

