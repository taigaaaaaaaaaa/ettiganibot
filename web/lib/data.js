import fs from "node:fs";
import path from "node:path";
import { parseLosslessJson } from "./lossless-json.js";

const DATA_FILES = new Set([
  "counts.json",
  "weekly.json",
  "monthly.json",
  "total.json",
  "levels.json",
  "setting.json",
  "guilds.json",
  "guild-rankings.json",
  "casino.json",
]);

const dataCache = new Map();

export function readData(fileName, fallback = {}) {
  if (!DATA_FILES.has(fileName)) return fallback;

  const dataDirectory =
    process.env.BOT_DATA_DIR || path.resolve(process.cwd(), "../ettiganibot/data");
  const filePath = path.join(dataDirectory, fileName);

  try {
    const stats = fs.statSync(filePath, { bigint: true });
    const cached = dataCache.get(filePath);
    if (
      cached &&
      cached.modifiedAt === stats.mtimeNs &&
      cached.changedAt === stats.ctimeNs &&
      cached.size === stats.size
    ) {
      return cached.value;
    }

    const content = fs.readFileSync(filePath, "utf8");
    const value =
      fileName === "casino.json" ? parseLosslessJson(content) : JSON.parse(content);
    dataCache.set(filePath, {
      modifiedAt: stats.mtimeNs,
      changedAt: stats.ctimeNs,
      size: stats.size,
      value,
    });
    return value;
  } catch {
    return fallback;
  }
}

export function getGuilds() {
  const registry = readData("guilds.json", {});
  if (Object.keys(registry).length) return registry;

  return Object.fromEntries(
    Object.entries(readData("setting.json", {})).map(([id, settings]) => [
      id,
      { name: null, rankChannelConfigured: Boolean(settings?.rank_channel) },
    ]),
  );
}

export function getGuildScoreData(guildId, period) {
  const guildData = readData("guild-rankings.json", {})[guildId];
  const scores = guildData?.[period];
  return scores && typeof scores === "object" && !Array.isArray(scores) ? scores : {};
}

export function hasGuildRegistry() {
  return Object.keys(readData("guilds.json", {})).length > 0;
}

export function getScoreData(period) {
  const sourceFile = {
    today: "counts.json",
    weekly: "weekly.json",
    monthly: "monthly.json",
    total: "total.json",
  }[period];

  if (!sourceFile) return {};
  return readData(sourceFile, {});
}

export function getCasinoScores(period = "total") {
  const storedData = readData("casino.json", {});
  const scores = {};

  const isAmount = (value) => typeof value === "bigint" || Number.isFinite(value);
  const updateScore = (userId, score) => {
    if (scores[userId] === undefined || score > scores[userId]) scores[userId] = score;
  };

  function getScore(account) {
    if (isAmount(account?.periods?.[period])) return account.periods[period];
    return period === "total" && isAmount(account?.balance) ? account.balance : 0;
  }

  for (const [key, value] of Object.entries(storedData)) {
    if (isAmount(value?.balance)) {
      updateScore(key, getScore(value));
      continue;
    }

    if (!value || typeof value !== "object") continue;
    for (const [userId, account] of Object.entries(value)) {
      if (!isAmount(account?.balance)) continue;
      updateScore(userId, getScore(account));
    }
  }

  return scores;
}

export function getCasinoMetrics(userId) {
  const storedData = readData("casino.json", {});
  const metrics = { today: 0, weekly: 0, monthly: 0, total: 0 };

  const isAmount = (value) => typeof value === "bigint" || Number.isFinite(value);

  function mergeAccount(account) {
    if (!isAmount(account?.balance)) return;
    for (const period of Object.keys(metrics)) {
      const score = isAmount(account.periods?.[period])
        ? account.periods[period]
        : period === "total"
          ? account.balance
          : 0;
      if (score > metrics[period]) metrics[period] = score;
    }
  }

  for (const [key, value] of Object.entries(storedData)) {
    if (key === userId && isAmount(value?.balance)) {
      mergeAccount(value);
      continue;
    }
    if (value && typeof value === "object" && isAmount(value[userId]?.balance)) {
      mergeAccount(value[userId]);
    }
  }

  return metrics;
}

export function getLevel(total) {
  return Math.floor(Math.sqrt(Math.max(0, Number(total) || 0)));
}
