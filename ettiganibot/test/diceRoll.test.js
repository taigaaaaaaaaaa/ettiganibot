import assert from "node:assert/strict";
import { test } from "node:test";
import {
  handleDiceRollMessage,
  MAX_DICE_COUNT,
  MAX_DICE_SIDES,
  parseDiceExpression,
  rollDiceExpression
} from "../src/diceRoll.js";

test("parses supported full-message dice expressions and surrounding whitespace", () => {
  assert.deepEqual(parseDiceExpression(" 1d100 "), {
    count: 1,
    sides: 100,
    expression: "1d100"
  });
  assert.deepEqual(parseDiceExpression("2d100").count, 2);
  assert.deepEqual(parseDiceExpression("5d6").sides, 6);
  assert.deepEqual(parseDiceExpression("3D20").sides, 20);
});

test("rolls every die independently and calculates the total", () => {
  const randomValues = [42, 91, 13, 67, 28];
  const bounds = [];
  const result = rollDiceExpression("5d100", (min, max) => {
    bounds.push([min, max]);
    return randomValues.shift();
  });

  assert.deepEqual(result.rolls, [42, 91, 13, 67, 28]);
  assert.equal(result.total, 241);
  assert.deepEqual(bounds, Array.from({ length: 5 }, () => [1, 101]));
});

test("rolls the requested examples with an independent result for each die", () => {
  const examples = [
    ["1d100", [68], 68],
    ["2d100", [37, 82], 119],
    ["5d6", [1, 2, 3, 4, 5], 15],
    ["3D20", [20, 1, 7], 28]
  ];

  for (const [expression, values, total] of examples) {
    let index = 0;
    const result = rollDiceExpression(expression, () => values[index++]);
    assert.deepEqual(result.rolls, values);
    assert.equal(result.total, total);
  }
});

test("rejects invalid expressions, zero values, negatives, and over-limit values", () => {
  for (const expression of [
    "0d6",
    "1d0",
    "-1d6",
    "1d-6",
    "999999999d100",
    "2d999999999",
    "今日1d100やろう",
    "1d100振って",
    "1 d100",
    `${MAX_DICE_COUNT + 1}d6`,
    `1d${MAX_DICE_SIDES + 1}`
  ]) {
    assert.equal(parseDiceExpression(expression), null, expression);
    assert.equal(rollDiceExpression(expression), null, expression);
  }
});

test("does not reply or log for invalid input or text containing a dice expression", async () => {
  for (const content of ["0d6", "1d0", "999999999d100", "2d999999999", "今日1d100やろう"]) {
    let replied = false;
    let logged = false;
    const handled = await handleDiceRollMessage(
      {
        author: { bot: false },
        content,
        reply: async () => {
          replied = true;
        }
      },
      {
        logger: () => {
          logged = true;
        }
      }
    );

    assert.equal(handled, false, content);
    assert.equal(replied, false, content);
    assert.equal(logged, false, content);
  }
});

test("does not roll or log bot messages", async () => {
  let replied = false;
  let logged = false;
  const handled = await handleDiceRollMessage(
    {
      author: { bot: true },
      content: "1d100",
      reply: async () => {
        replied = true;
      }
    },
    {
      logger: () => {
        logged = true;
      }
    }
  );

  assert.equal(handled, false);
  assert.equal(replied, false);
  assert.equal(logged, false);
});

test("replies and logs once for a valid user message", async () => {
  const replies = [];
  const logEntries = [];
  const handled = await handleDiceRollMessage(
    {
      author: { bot: false },
      content: "1d100",
      reply: async (content) => replies.push(content)
    },
    {
      randomInt: () => 68,
      logger: (...args) => logEntries.push(args)
    }
  );

  assert.equal(handled, true);
  assert.deepEqual(replies, ["🎲 1d100 → [68]\n合計：68"]);
  assert.equal(logEntries.length, 1);
  assert.equal(logEntries[0][1].total, 68);
});
