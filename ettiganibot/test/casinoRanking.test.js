import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, test } from "node:test";

const temporaryDirectories = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

async function createRankingFixture(casinoData) {
    const root = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".casino-ranking-test-"));
    temporaryDirectories.push(root);
    const sourceDirectory = path.join(root, "src");
    const dataDirectory = path.join(root, "data");
    fs.mkdirSync(sourceDirectory);
    fs.mkdirSync(dataDirectory);
    for (const fileName of ["casinoRanking.js", "dataPaths.js", "losslessJson.js"]) {
        fs.copyFileSync(
            fileURLToPath(new URL(`../src/${fileName}`, import.meta.url)),
            path.join(sourceDirectory, fileName)
        );
    }
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ type: "module" }));
    fs.writeFileSync(path.join(root, "setting.js"), "export function loadSettings() { return {}; }\n");
    fs.writeFileSync(
        path.join(sourceDirectory, "rankingEmbed.js"),
        "export function createRankingEmbed(title, lines) { return { title, description: lines.join('\\n') }; }\n"
    );
    fs.writeFileSync(
        path.join(sourceDirectory, "rankingChannel.js"),
        "export async function getRankingChannel(_client, guild) { return guild.channel; }\n"
    );
    const casinoFile = path.join(dataDirectory, "casino.json");
    fs.writeFileSync(casinoFile, JSON.stringify(casinoData, null, 2));
    const moduleUrl = pathToFileURL(path.join(sourceDirectory, "casinoRanking.js")).toString();
    return {
        casinoFile,
        sendCasinoRanking: (await import(`${moduleUrl}?fixture=${Date.now()}-${Math.random()}`)).sendCasinoRanking
    };
}

function makeClient(fetchUser) {
    const sent = [];
    return {
        sent,
        client: {
            guilds: {
                cache: new Map([["guild", {
                    id: "guild",
                    channel: {
                        async send(payload) {
                            sent.push(payload);
                        }
                    }
                }]])
            },
            users: { fetch: fetchUser }
        }
    };
}

function rankedLines(description, header, nextHeader) {
    const lines = description.split("\n");
    const start = lines.indexOf(header);
    assert.notEqual(start, -1, `missing section ${header}`);
    const end = nextHeader ? lines.indexOf(nextHeader, start + 1) : lines.length;
    return lines.slice(start + 1, end === -1 ? lines.length : end).filter(Boolean);
}

test("sends both TOP5 rankings in one embed using saved ratings and periods.total", async () => {
    const users = {
        A: { balance: 100, duel: { rating: 1800 }, periods: { total: 10_000 } },
        B: { balance: 100, duel: { rating: 1700 }, periods: { total: 20_000 } },
        C: { balance: 100, duel: { rating: 1600 }, periods: { total: 1_000_000_000_000_000 } },
        D: { balance: 100, duel: { rating: 1550 }, periods: { total: 40_000 } },
        E: { balance: 100, duel: { rating: 1510 }, periods: { total: 50_000 } },
        F: { balance: 100, duel: { rating: 1490 }, periods: { total: 60_000 } },
        G: { balance: 100, periods: { total: 70_000 } }
    };
    const fixture = await createRankingFixture(users);
    const before = fs.readFileSync(fixture.casinoFile);
    const { client, sent } = makeClient(async userId => ({ username: `User ${userId}` }));

    await fixture.sendCasinoRanking(client);

    assert.equal(sent.length, 1);
    assert.equal(sent[0].embeds.length, 1);
    const description = sent[0].embeds[0].description;
    assert.deepEqual(
        rankedLines(description, "⚔️ DUEL RATEランキング", "💰 ettigani$ランキング（累計）"),
        [
            "1位 User A（RATE 1,800）",
            "2位 User B（RATE 1,700）",
            "3位 User C（RATE 1,600）",
            "4位 User D（RATE 1,550）",
            "5位 User E（RATE 1,510）"
        ]
    );
    assert.deepEqual(
        rankedLines(description, "💰 ettigani$ランキング（累計）"),
        [
            "1位 User C（ettigani$ 1,000,000,000,000,000）",
            "2位 User G（ettigani$ 70,000）",
            "3位 User F（ettigani$ 60,000）",
            "4位 User E（ettigani$ 50,000）",
            "5位 User D（ettigani$ 40,000）"
        ]
    );
    assert.deepEqual(fs.readFileSync(fixture.casinoFile), before);
});

test("handles short rankings, absent or invalid data, ties, zero totals, and unavailable users", async () => {
    const fixture = await createRankingFixture({
        "10": { balance: 100, duel: { rating: 1500 }, periods: { total: 0 } },
        "2": { balance: 100, duel: { rating: 1500 }, periods: { total: 500 } },
        "3": { balance: 100, periods: { total: 200 } },
        "4": { balance: 100, duel: { rating: "1500" }, periods: { total: -1 } },
        "5": { balance: 100, duel: { rating: 1400 }, periods: {} },
        invalid: { balance: "not-a-number", duel: { rating: 9999 }, periods: { total: 9999 } }
    });
    const { client, sent } = makeClient(async userId => {
        if (userId === "10") throw new Error("user unavailable");
        return { username: `User ${userId}` };
    });

    await fixture.sendCasinoRanking(client);

    assert.equal(sent.length, 1);
    const description = sent[0].embeds[0].description;
    assert.deepEqual(
        rankedLines(description, "⚔️ DUEL RATEランキング", "💰 ettigani$ランキング（累計）"),
        [
            "1位 不明なユーザー（RATE 1,500）",
            "2位 User 2（RATE 1,500）",
            "3位 User 5（RATE 1,400）"
        ]
    );
    assert.deepEqual(
        rankedLines(description, "💰 ettigani$ランキング（累計）"),
        [
            "1位 User 2（ettigani$ 500）",
            "2位 User 3（ettigani$ 200）",
            "3位 不明なユーザー（ettigani$ 0）"
        ]
    );
});
