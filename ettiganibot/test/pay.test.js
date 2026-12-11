import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, test } from "node:test";
import { parseLosslessJson, stringifyLosslessJson } from "../src/losslessJson.js";

const temporaryDirectories = [];
const senderId = "111111111111111111";
const recipientId = "222222222222222222";
const thirdPartyId = "333333333333333333";

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

async function createTemporaryPayBot(fixture = {
    [senderId]: {
        balance: 10_000,
        periods: { today: 10, weekly: 20, monthly: 30, total: 10_000 },
        keepThisField: { value: true }
    },
    [recipientId]: {
        balance: 2_000,
        periods: { today: 4, weekly: 8, monthly: 12, total: 2_000 },
        duel: { rating: 1600 }
    }
}) {
    const root = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".pay-test-"));
    temporaryDirectories.push(root);
    const sourceDirectory = path.join(root, "src");
    const commandDirectory = path.join(root, "commands");
    const dataDirectory = path.join(root, "data");
    fs.mkdirSync(sourceDirectory);
    fs.mkdirSync(commandDirectory);
    fs.mkdirSync(dataDirectory);

    for (const fileName of ["dataPaths.js", "fileLock.js", "casinoGames.js", "losslessJson.js", "casinoStore.js", "payInteraction.js"]) {
        fs.copyFileSync(
            fileURLToPath(new URL(`../src/${fileName}`, import.meta.url)),
            path.join(sourceDirectory, fileName)
        );
    }
    fs.copyFileSync(
        fileURLToPath(new URL("../commands/pay.js", import.meta.url)),
        path.join(commandDirectory, "pay.js")
    );
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ type: "module" }));

    const casinoFile = path.join(dataDirectory, "casino.json");
    fs.writeFileSync(casinoFile, stringifyLosslessJson(fixture, 2));

    const storeUrl = pathToFileURL(path.join(sourceDirectory, "casinoStore.js")).toString();
    const interactionUrl = pathToFileURL(path.join(sourceDirectory, "payInteraction.js")).toString();
    const commandUrl = pathToFileURL(path.join(commandDirectory, "pay.js")).toString();
    return {
        casinoFile,
        store: await import(storeUrl),
        pay: await import(interactionUrl),
        command: await import(commandUrl)
    };
}

function makeCommandInteraction(amount, recipient = { id: recipientId, bot: false }, userId = senderId) {
    return {
        id: "444444444444444444",
        user: { id: userId },
        guildId: "555555555555555555",
        channelId: "666666666666666666",
        options: {
            getUser: () => recipient,
            getString: () => String(amount)
        },
        replyPayload: null,
        async reply(payload) {
            this.replyPayload = payload;
        }
    };
}

function makeButtonInteraction(customId, userId, client, id = "777777777777777777") {
    return {
        id,
        customId,
        user: { id: userId },
        client,
        replyPayload: null,
        updatePayload: null,
        async reply(payload) {
            this.replyPayload = payload;
        },
        async update(payload) {
            this.updatePayload = payload;
        }
    };
}

function confirmButtonId(interaction) {
    return interaction.replyPayload.components[0].components[0].data.custom_id;
}

function cancelButtonId(interaction) {
    return interaction.replyPayload.components[0].components[1].data.custom_id;
}

function makeClient(casinoFile, { failDm = false } = {}) {
    const sent = [];
    const fetched = [];
    return {
        sent,
        fetched,
        users: {
            async fetch(userId) {
                fetched.push(userId);
                return {
                    async send(content) {
                        if (failDm) throw new Error("DMs are disabled");
                        sent.push(content);
                        const saved = parseLosslessJson(fs.readFileSync(casinoFile, "utf8"));
                        const tx = saved[senderId].payTransactions.at(-1);
                        assert.equal(tx.status, "completed");
                        assert.equal(saved[senderId].balance, tx.senderBalance);
                        assert.equal(saved[recipientId].balance, tx.recipientBalance);
                    }
                };
            }
        }
    };
}

async function startConfirmation(bot, amount = 5_000) {
    const interaction = makeCommandInteraction(amount);
    await bot.command.execute(interaction);
    return interaction;
}

async function click(bot, customId, client, userId = senderId, id) {
    const interaction = makeButtonInteraction(customId, userId, client, id);
    await bot.pay.handlePayInteraction(interaction);
    return interaction;
}

test("confirmation does not transfer early; successful transfer saves once then DMs the recipient", async () => {
    const bot = await createTemporaryPayBot();
    const client = makeClient(bot.casinoFile);
    const confirmation = await startConfirmation(bot);

    assert.match(confirmation.replyPayload.content, /送金確認/);
    assert.equal(await bot.store.getBalance(null, senderId), 10_000);
    assert.equal(await bot.store.getBalance(null, recipientId), 2_000);
    assert.equal(client.sent.length, 0);
    assert.deepEqual(client.fetched, []);

    const buttonId = confirmButtonId(confirmation);
    const completed = await click(bot, buttonId, client);

    assert.equal(client.sent.length, 1);
    assert.deepEqual(client.fetched, [recipientId]);
    assert.match(client.sent[0], /5,000 ettigani\$/);
    assert.match(client.sent[0], /現在の残高：\n7,000 ettigani\$/);
    assert.match(client.sent[0], /取引ID：/);
    assert.match(client.sent[0], new RegExp(`<@${senderId}>`));
    assert.match(completed.updatePayload.content, /送金しました/);

    const saved = parseLosslessJson(fs.readFileSync(bot.casinoFile, "utf8"));
    const sender = saved[senderId];
    const receiver = saved[recipientId];
    assert.equal(sender.balance, 5_000);
    assert.equal(receiver.balance, 7_000);
    assert.equal(sender.periods.total, 5_000);
    assert.equal(receiver.periods.total, 7_000);
    assert.deepEqual(sender.periods, { today: 10, weekly: 20, monthly: 30, total: 5_000 });
    assert.deepEqual(receiver.periods, { today: 4, weekly: 8, monthly: 12, total: 7_000 });
    assert.equal(sender.payTransactions.filter(tx => tx.status === "completed").length, 1);
    assert.equal(sender.payTransactions[0].confirmationInteractionId, "777777777777777777");
    assert.deepEqual(sender.keepThisField, { value: true });
    assert.deepEqual(receiver.duel, { rating: 1600 });
});

test("repeated confirmations cannot send a duplicate DM or transfer twice", async () => {
    const bot = await createTemporaryPayBot();
    const client = makeClient(bot.casinoFile);
    const confirmation = await startConfirmation(bot);
    const buttonId = confirmButtonId(confirmation);

    await Promise.all([
        click(bot, buttonId, client, senderId, "777777777777777771"),
        click(bot, buttonId, client, senderId, "777777777777777772")
    ]);

    assert.equal(client.sent.length, 1);
    assert.equal(await bot.store.getBalance(null, senderId), 5_000);
    assert.equal(await bot.store.getBalance(null, recipientId), 7_000);
});

test("DM failure leaves the completed transfer and balances unchanged", async () => {
    const bot = await createTemporaryPayBot();
    const client = makeClient(bot.casinoFile, { failDm: true });
    const confirmation = await startConfirmation(bot);

    await click(bot, confirmButtonId(confirmation), client);

    assert.equal(await bot.store.getBalance(null, senderId), 5_000);
    assert.equal(await bot.store.getBalance(null, recipientId), 7_000);
    assert.equal(parseLosslessJson(fs.readFileSync(bot.casinoFile, "utf8"))[senderId].payTransactions[0].status, "completed");

    await click(bot, confirmButtonId(confirmation), client, senderId, "777777777777777778");
    assert.equal(client.fetched.length, 1);
    assert.equal(await bot.store.getBalance(null, senderId), 5_000);
});

test("cooldown starts only after completion, expires after ten seconds, and does not affect the recipient", async () => {
    const bot = await createTemporaryPayBot();
    const client = makeClient(bot.casinoFile);
    const confirmation = await startConfirmation(bot);
    const completed = await click(bot, confirmButtonId(confirmation), client);
    const transaction = parseLosslessJson(fs.readFileSync(bot.casinoFile, "utf8"))[senderId].payTransactions[0];

    assert.match(completed.updatePayload.content, /送金しました/);
    assert.equal(bot.pay.getPayCooldownRemaining(senderId, transaction.completedAt), 10_000);
    assert.equal(bot.pay.getPayCooldownRemaining(senderId, transaction.completedAt + 3_001), 6_999);
    assert.equal(bot.pay.getPayCooldownRemaining(recipientId, transaction.completedAt), 0);
    assert.equal(bot.pay.getPayCooldownRemaining(senderId, transaction.completedAt + 10_000), 0);
});

test("cancelled and expired confirmations never send a DM or change balances", async () => {
    const bot = await createTemporaryPayBot();
    const client = makeClient(bot.casinoFile);
    const cancelled = await startConfirmation(bot);

    const cancelResult = await click(bot, cancelButtonId(cancelled), client);
    assert.match(cancelResult.updatePayload.content, /キャンセルしました/);

    const expired = await bot.store.createPayConfirmation({
        senderId,
        recipientId,
        amount: 1,
        commandInteractionId: "888888888888888881",
        now: Date.now() - 120_000,
        expiresAt: Date.now() - 60_000
    });
    const expiredButton = `pay:confirm:${expired.transaction.transactionId}`;
    const expiryResult = await click(bot, expiredButton, client);

    assert.match(expiryResult.updatePayload.content, /期限切れ/);
    assert.equal(client.sent.length, 0);
    assert.equal(await bot.store.getBalance(null, senderId), 10_000);
    assert.equal(await bot.store.getBalance(null, recipientId), 2_000);
});

test("confirmation-time insufficient balance fails without DM or recipient credit", async () => {
    const bot = await createTemporaryPayBot();
    const client = makeClient(bot.casinoFile);
    const confirmation = await startConfirmation(bot);

    await bot.store.placeBet(null, senderId, 6_000);
    const result = await click(bot, confirmButtonId(confirmation), client);

    assert.match(result.updatePayload.content, /残高が不足/);
    assert.equal(client.sent.length, 0);
    assert.equal(await bot.store.getBalance(null, senderId), 4_000);
    assert.equal(await bot.store.getBalance(null, recipientId), 2_000);
    assert.equal(parseLosslessJson(fs.readFileSync(bot.casinoFile, "utf8"))[senderId].payTransactions[0].status, "failed");
});

test("only the confirmation owner can operate it; amount and recipients are validated", async () => {
    const bot = await createTemporaryPayBot();
    const client = makeClient(bot.casinoFile);
    const confirmation = await startConfirmation(bot, 1);

    const outsider = await click(bot, confirmButtonId(confirmation), client, thirdPartyId);
    assert.match(outsider.replyPayload.content, /権限がありません/);
    assert.equal(await bot.store.getBalance(null, senderId), 10_000);
    assert.equal(client.sent.length, 0);

    for (const amount of ["-1", "1.5", "1e15", "+1000", "1,000", "abc", ""]) {
        const invalid = makeCommandInteraction(amount);
        await bot.command.execute(invalid);
        assert.match(invalid.replyPayload.content, /半角数字/);
    }
    const zero = makeCommandInteraction("0");
    await bot.command.execute(zero);
    assert.match(zero.replyPayload.content, /1以上/);

    const self = makeCommandInteraction(1, { id: senderId, bot: false });
    await bot.command.execute(self);
    assert.match(self.replyPayload.content, /自分自身/);

    const botRecipient = makeCommandInteraction(1, { id: thirdPartyId, bot: true });
    await bot.command.execute(botRecipient);
    assert.match(botRecipient.replyPayload.content, /Botユーザー/);
});

test("one ettigani$ and full-balance transfers are allowed without fees", async () => {
    const bot = await createTemporaryPayBot();
    const client = makeClient(bot.casinoFile);
    const one = await startConfirmation(bot, 1);
    await click(bot, confirmButtonId(one), client);
    assert.equal(await bot.store.getBalance(null, senderId), 9_999);
    assert.equal(await bot.store.getBalance(null, recipientId), 2_001);

    const fullBot = await createTemporaryPayBot();
    const fullClient = makeClient(fullBot.casinoFile);
    const full = await startConfirmation(fullBot, 10_000);
    await click(fullBot, confirmButtonId(full), fullClient);
    assert.equal(await fullBot.store.getBalance(null, senderId), 0);
    assert.equal(await fullBot.store.getBalance(null, recipientId), 12_000);
    assert.equal(fullClient.sent.length, 1);
});

test("large balances transfer exactly, preserve period counters, and conserve currency", async () => {
    const senderBalance = 148_180_005_638_272_600n;
    const recipientBalance = 9_000_000_000_000_000_000n;
    const amount = 1_000_000_000_000_000n;
    const bot = await createTemporaryPayBot({
        [senderId]: {
            balance: senderBalance,
            periods: { today: 101, weekly: 202, monthly: 303, total: senderBalance },
            unknownField: { keep: "sender" }
        },
        [recipientId]: {
            balance: recipientBalance,
            periods: { today: 404, weekly: 505, monthly: 606, total: recipientBalance },
            unknownField: { keep: "recipient" }
        }
    });
    const client = makeClient(bot.casinoFile);
    const confirmation = await startConfirmation(bot, amount.toString());

    assert.match(confirmation.replyPayload.content, /送金確認/);
    assert.equal(await bot.store.getBalance(null, senderId), senderBalance);
    assert.equal(client.sent.length, 0);

    await click(bot, confirmButtonId(confirmation), client);

    const saved = parseLosslessJson(fs.readFileSync(bot.casinoFile, "utf8"));
    assert.equal(saved[senderId].balance, 147_180_005_638_272_600n);
    assert.equal(saved[recipientId].balance, 9_001_000_000_000_000_000n);
    assert.equal(saved[senderId].periods.total, 147_180_005_638_272_600n);
    assert.equal(saved[recipientId].periods.total, 9_001_000_000_000_000_000n);
    assert.deepEqual(
        [saved[senderId].periods.today, saved[senderId].periods.weekly, saved[senderId].periods.monthly],
        [101, 202, 303]
    );
    assert.deepEqual(
        [saved[recipientId].periods.today, saved[recipientId].periods.weekly, saved[recipientId].periods.monthly],
        [404, 505, 606]
    );
    assert.equal(saved[senderId].balance + saved[recipientId].balance, senderBalance + recipientBalance);
    assert.equal(client.sent.length, 1);
    assert.match(client.sent[0], /1,000,000,000,000,000 ettigani\$/);
    assert.deepEqual(saved[senderId].unknownField, { keep: "sender" });
    assert.deepEqual(saved[recipientId].unknownField, { keep: "recipient" });
    assert.match(fs.readFileSync(bot.casinoFile, "utf8"), /147180005638272600/);
});

test("safe-boundary, above-safe, and very large values round-trip and transfer exactly", async () => {
    const startingBalances = [
        BigInt(Number.MAX_SAFE_INTEGER),
        BigInt(Number.MAX_SAFE_INTEGER) + 1n,
        123_456_789_012_345_678_901_234_567_890n
    ];

    for (const startingBalance of startingBalances) {
        const bot = await createTemporaryPayBot({
            [senderId]: { balance: startingBalance, periods: { total: startingBalance } },
            [recipientId]: { balance: 0, periods: { total: 0 } }
        });
        const client = makeClient(bot.casinoFile);
        const confirmation = await startConfirmation(bot, "1");
        await click(bot, confirmButtonId(confirmation), client);

        const saved = parseLosslessJson(fs.readFileSync(bot.casinoFile, "utf8"));
        assert.equal(String(saved[senderId].balance), (startingBalance - 1n).toString());
        assert.equal(String(saved[recipientId].balance), "1");
        assert.equal(String(saved[senderId].periods.total), (startingBalance - 1n).toString());
        assert.equal(String(saved[recipientId].periods.total), "1");
        assert.equal(client.sent.length, 1);
    }
});

test("balance one below the requested amount is rejected without transfer or DM", async () => {
    const bot = await createTemporaryPayBot({
        [senderId]: { balance: 999_999_999_999_999n, periods: { total: 999_999_999_999_999n } },
        [recipientId]: { balance: 0, periods: { total: 0 } }
    });
    const client = makeClient(bot.casinoFile);
    const confirmation = await startConfirmation(bot, "1000000000000000");

    assert.match(confirmation.replyPayload.content, /残高が不足/);
    assert.equal(client.sent.length, 0);
    assert.equal(String(await bot.store.getBalance(null, senderId)), "999999999999999");
});
