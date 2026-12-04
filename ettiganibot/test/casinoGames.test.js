import assert from "node:assert/strict";
import { test } from "node:test";
import { getSlotPayout } from "../src/casinoGames.js";

test("shared Slot payout rules match the existing Discord game paytable", () => {
    assert.deepEqual(getSlotPayout(["🍋", "🍋", "⭐"], 100), {
        amount: 300,
        multiplier: 3,
        label: "🍋2つ"
    });
    assert.deepEqual(getSlotPayout(["🦀", "🦀", "🦀"], 100), {
        amount: 10_000,
        multiplier: 100,
        label: "🦀3つ"
    });
    assert.deepEqual(getSlotPayout(["🍋", "🍒", "⭐"], 100), {
        amount: 0,
        multiplier: 0,
        label: "はずれ"
    });
});
