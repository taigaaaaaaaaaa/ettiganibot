import { randomInt as secureRandomInt } from "node:crypto";
import { logDiceRoll } from "./commandLogger.js";

export const MAX_DICE_COUNT = 10;
export const MAX_DICE_SIDES = 100000;

export function parseDiceExpression(content) {
  if (typeof content !== "string") return null;

  const match = /^\s*(\d+)[dD](\d+)\s*$/.exec(content);
  if (!match) return null;

  const count = Number(match[1]);
  const sides = Number(match[2]);
  if (
    !Number.isSafeInteger(count) ||
    !Number.isSafeInteger(sides) ||
    count < 1 ||
    count > MAX_DICE_COUNT ||
    sides < 1 ||
    sides > MAX_DICE_SIDES
  ) {
    return null;
  }

  return {
    count,
    sides,
    expression: content.trim()
  };
}

export function rollDiceExpression(expression, randomInt = secureRandomInt) {
  const parsed = parseDiceExpression(expression);
  if (!parsed) return null;

  const rolls = Array.from(
    { length: parsed.count },
    () => randomInt(1, parsed.sides + 1),
  );
  return {
    ...parsed,
    rolls,
    total: rolls.reduce((sum, roll) => sum + roll, 0)
  };
}

export async function handleDiceRollMessage(
  message,
  { randomInt = secureRandomInt, logger = logDiceRoll } = {},
) {
  if (message.author?.bot) return false;

  const result = rollDiceExpression(message.content, randomInt);
  if (!result) return false;

  try {
    logger(message, result);
  } catch (error) {
    console.error("ダイスロールのログ記録に失敗しました:", error);
  }

  await message.reply(
    `🎲 ${result.expression} → [${result.rolls.join(", ")}]\n合計：${result.total}`,
  );
  return true;
}
