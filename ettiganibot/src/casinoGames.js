import { randomInt } from "node:crypto";

const symbols = [
    { value: "🍋", weight: 35 },
    { value: "🍒", weight: 25 },
    { value: "🔔", weight: 15 },
    { value: "⭐", weight: 14 },
    { value: "7️⃣", weight: 10 },
    { value: "🦀", weight: 5 }
];

export function drawSlotSymbol() {
    const target = randomInt(100);
    let total = 0;

    for (const symbol of symbols) {
        total += symbol.weight;
        if (target < total) return symbol.value;
    }

    return symbols[0].value;
}

export function getSlotPayout(result, bet) {
    const multipliers = {
        "🍋": { 2: 3, 3: 5 },
        "🍒": { 2: 5, 3: 10 },
        "🔔": { 2: 10, 3: 15 },
        "⭐": { 2: 15, 3: 30 },
        "7️⃣": { 2: 30, 3: 50 },
        "🦀": { 2: 50, 3: 100 }
    };
    const counts = result.reduce((map, symbol) => {
        map[symbol] = (map[symbol] || 0) + 1;
        return map;
    }, {});
    const symbol = Object.keys(counts).find(value => counts[value] >= 2);
    const count = symbol ? counts[symbol] : 0;

    if (symbol && count >= 2) {
        const multiplier = multipliers[symbol][count];
        return { amount: bet * multiplier, multiplier, label: `${symbol}${count}つ` };
    }

    return { amount: 0, multiplier: 0, label: "はずれ" };
}
