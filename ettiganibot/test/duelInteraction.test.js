import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, test } from "node:test";
import { MessageFlags } from "discord.js";

const temporaryDirectories = [];
const playerAId = "111111111111111111";
const playerBId = "222222222222222222";
const outsiderId = "333333333333333333";

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

async function createTemporaryProject() {
    const root = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".duel-interaction-test-"));
    temporaryDirectories.push(root);
    const sourceDirectory = path.join(root, "src");
    const commandsDirectory = path.join(root, "commands");
    const dataDirectory = path.join(root, "data");
    fs.mkdirSync(sourceDirectory);
    fs.mkdirSync(commandsDirectory);
    fs.mkdirSync(dataDirectory);
    for (const fileName of [
        "dataPaths.js",
        "fileLock.js",
        "casinoGames.js",
        "losslessJson.js",
        "casinoStore.js",
        "duelGame.js",
        "duelRating.js",
        "duelStore.js",
        "duelInteraction.js"
    ]) {
        fs.copyFileSync(
            fileURLToPath(new URL(`../src/${fileName}`, import.meta.url)),
            path.join(sourceDirectory, fileName)
        );
    }
    fs.copyFileSync(
        fileURLToPath(new URL("../commands/duel.js", import.meta.url)),
        path.join(commandsDirectory, "duel.js")
    );
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ type: "module" }));
    const casinoFile = path.join(dataDirectory, "casino.json");
    fs.writeFileSync(casinoFile, JSON.stringify({
        [playerAId]: { balance: 2000, periods: { today: 10, weekly: 20, monthly: 30, total: 2000 } },
        [playerBId]: { balance: 2000, periods: { today: 5, weekly: 8, monthly: 12, total: 2000 } }
    }, null, 2));
    const commandUrl = pathToFileURL(path.join(commandsDirectory, "duel.js")).toString();
    const interactionUrl = pathToFileURL(path.join(sourceDirectory, "duelInteraction.js")).toString();
    const duelStoreUrl = pathToFileURL(path.join(sourceDirectory, "duelStore.js")).toString();
    const casinoStoreUrl = pathToFileURL(path.join(sourceDirectory, "casinoStore.js")).toString();
    return {
        casinoFile,
        command: await import(commandUrl),
        interaction: await import(interactionUrl),
        duelStore: await import(duelStoreUrl),
        casinoStore: await import(casinoStoreUrl)
    };
}

function slashInteraction({ userId = playerAId, opponentId = playerBId, opponentBot = false, bet = 500, id = "slash-1" } = {}) {
    const interaction = {
        id,
        user: { id: userId },
        guildId: "444444444444444444",
        channelId: "555555555555555555",
        options: {
            getUser: () => ({ id: opponentId, bot: opponentBot }),
            getInteger: () => bet
        },
        async reply(payload) {
            this.replyPayload = payload;
            this.replied = true;
        },
        async fetchReply() {
            return { id: `message-${id}` };
        }
    };
    return interaction;
}

function buttonInteraction({ id, customId, userId, channelId = "555555555555555555", channel, client } = {}) {
    const interaction = {
        id,
        customId,
        user: { id: userId },
        channelId,
        channel,
        client,
        replied: false,
        deferred: false,
        isButton: () => true,
        isModalSubmit: () => false,
        async reply(payload) {
            this.replyPayload = payload;
            this.replied = true;
        },
        async update(payload) {
            this.updatePayload = payload;
            this.replied = true;
        },
        async followUp(payload) {
            this.followUpPayload = payload;
        },
        async deferUpdate() {
            this.deferred = true;
        },
        async showModal(modal) {
            this.modal = modal;
            this.replied = true;
        }
    };
    return interaction;
}

function publicMessageClient(edits) {
    return {
        channels: {
            async fetch() {
                return {
                    messages: {
                        async fetch() {
                            return {
                                async edit(payload) {
                                    edits.push(payload);
                                }
                            };
                        }
                    }
                };
            }
        }
    };
}

function makeGame() {
    const card = (label, value) => ({ label, value, isAce: false });
    return {
        decks: { playerA: [], playerB: [], dealer: [] },
        playerA: { userId: playerAId, hand: [card("♠10", 10), card("♥K", 10)], actions: 0, finished: false },
        playerB: { userId: playerBId, hand: [card("♦10", 10), card("♣8", 8)], actions: 0, finished: false },
        dealer: [card("♦10", 10), card("♣7", 7)],
        expiresAt: 0,
        completed: false
    };
}

test("slash command rejects self, bots, zero, and negative bets ephemerally", async () => {
    const temporary = await createTemporaryProject();
    const before = fs.readFileSync(temporary.casinoFile);
    const inputs = [
        { opponentId: playerAId, bet: 500, expected: "自分自身" },
        { opponentId: playerBId, opponentBot: true, bet: 500, expected: "Bot" },
        { opponentId: playerBId, bet: 0, expected: "BET" },
        { opponentId: playerBId, bet: -1, expected: "BET" }
    ];
    for (let index = 0; index < inputs.length; index++) {
        const interaction = slashInteraction({ ...inputs[index], id: `invalid-${index}` });
        await temporary.command.execute(interaction);
        assert.equal(interaction.replyPayload.flags, MessageFlags.Ephemeral);
        assert.match(interaction.replyPayload.content, new RegExp(inputs[index].expected));
    }
    assert.deepEqual(fs.readFileSync(temporary.casinoFile), before);
});

test("challenge, unauthorized controls, private hands, turns, and rematch requests", async () => {
    const temporary = await createTemporaryProject();
    let activeMatch;
    let lastAcceptance;
    let balancesBeforeMatch;
    for (let attempt = 0; attempt < 10; attempt++) {
        balancesBeforeMatch = [
            await temporary.casinoStore.getBalance(null, playerAId),
            await temporary.casinoStore.getBalance(null, playerBId)
        ];
        const slash = slashInteraction({ id: `slash-${attempt}` });
        await temporary.command.execute(slash);
        const [match] = await temporary.duelStore.getOpenDuelMatches();
        assert.ok(match);
        assert.equal(match.status, "pending");
        assert.equal(match.bet, 500);
        assert.equal(match.pot, 1000);
        assert.deepEqual([
            await temporary.casinoStore.getBalance(null, playerAId),
            await temporary.casinoStore.getBalance(null, playerBId)
        ], balancesBeforeMatch);
        assert.match(slash.replyPayload.content, /ETTIGANI DUEL/);
        assert.ok(slash.replyPayload.components.length > 0);

        const stranger = buttonInteraction({
            id: `outsider-${attempt}`,
            customId: `duel:invite:accept:${match.matchId}`,
            userId: outsiderId
        });
        await temporary.interaction.handleDuelInteraction(stranger);
        assert.equal(stranger.replyPayload.flags, MessageFlags.Ephemeral);
        assert.match(stranger.replyPayload.content, /あなた宛てではありません/);
        assert.equal((await temporary.duelStore.getDuelMatch(match.matchId)).status, "pending");

        const unauthorizedCancel = buttonInteraction({
            id: `wrong-cancel-${attempt}`,
            customId: `duel:invite:cancel:${match.matchId}`,
            userId: playerBId
        });
        await temporary.interaction.handleDuelInteraction(unauthorizedCancel);
        assert.equal(unauthorizedCancel.replyPayload.flags, MessageFlags.Ephemeral);
        assert.equal((await temporary.duelStore.getDuelMatch(match.matchId)).status, "pending");

        const acceptance = buttonInteraction({
            id: `accept-${attempt}`,
            customId: `duel:invite:accept:${match.matchId}`,
            userId: playerBId
        });
        await temporary.interaction.handleDuelInteraction(acceptance);
        const updated = await temporary.duelStore.getDuelMatch(match.matchId);
        if (updated.status !== "playing") continue;
        if (updated.game.playerA.finished || updated.game.playerB.finished) {
            await temporary.duelStore.refundDuelMatchForRecovery(match.matchId, "test-natural-cleanup");
            continue;
        }
        activeMatch = updated;
        lastAcceptance = acceptance;
        break;
    }
    assert.ok(activeMatch, "a non-natural initial hand should start a normal game");
    assert.equal(activeMatch.status, "playing");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), balancesBeforeMatch[0] - 500);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), balancesBeforeMatch[1] - 500);
    assert.match(lastAcceptance.updatePayload.content, /相手の手札・操作状況は公開されません/);
    for (const card of [...activeMatch.game.playerA.hand, ...activeMatch.game.playerB.hand]) {
        assert.equal(lastAcceptance.updatePayload.content.includes(card.label), false);
    }
    const privateReply = lastAcceptance.followUpPayload.content;
    assert.match(privateReply, /あなた:/);
    assert.doesNotMatch(privateReply, /相手:/);
    for (const card of activeMatch.game.playerB.hand) {
        assert.equal(privateReply.includes(card.label), true);
    }
    const viewPlayerA = buttonInteraction({
        id: "view-player-a",
        customId: `duel:view:${activeMatch.matchId}`,
        userId: playerAId
    });
    await temporary.interaction.handleDuelInteraction(viewPlayerA);
    const playerAHand = activeMatch.game.playerA.hand.map(card => card.label).join(" ");
    assert.ok(viewPlayerA.replyPayload.content.includes(`あなた: ${playerAHand}（`));
    assert.doesNotMatch(viewPlayerA.replyPayload.content, /相手:/);

    const edits = [];
    const client = publicMessageClient(edits);
    const outsiderAction = buttonInteraction({
        id: "outsider-action",
        customId: `duel:action:hit:${activeMatch.matchId}`,
        userId: outsiderId,
        client
    });
    await temporary.interaction.handleDuelInteraction(outsiderAction);
    assert.equal(outsiderAction.replyPayload.flags, MessageFlags.Ephemeral);
    assert.match(outsiderAction.replyPayload.content, /操作権限がありません/);

    const forgedCustomId = buttonInteraction({
        id: "forged-custom-id",
        customId: `duel:action:stand:${activeMatch.matchId}:999999`,
        userId: playerBId,
        client
    });
    await temporary.interaction.handleDuelInteraction(forgedCustomId);
    assert.equal(forgedCustomId.replyPayload.flags, MessageFlags.Ephemeral);
    assert.equal((await temporary.duelStore.getDuelMatch(activeMatch.matchId)).game.playerB.finished, false);

    const secondPlayerAction = buttonInteraction({
        id: "player-b-first",
        customId: `duel:action:stand:${activeMatch.matchId}`,
        userId: playerBId,
        client
    });
    await temporary.interaction.handleDuelInteraction(secondPlayerAction);
    const afterPlayerB = await temporary.duelStore.getDuelMatch(activeMatch.matchId);
    assert.equal(afterPlayerB.status, "playing");
    assert.equal(afterPlayerB.game.playerB.finished, true);
    assert.equal(afterPlayerB.game.playerA.finished, false);
    assert.equal(secondPlayerAction.updatePayload.components.length, 0);
    assert.doesNotMatch(edits[edits.length - 1].content, /RESULT|♠10|♥9/);

    const firstPlayerAction = buttonInteraction({
        id: "player-a-second",
        customId: `duel:action:stand:${activeMatch.matchId}`,
        userId: playerAId,
        client
    });
    await temporary.interaction.handleDuelInteraction(firstPlayerAction);
    const afterStand = await temporary.duelStore.getDuelMatch(activeMatch.matchId);
    assert.equal(afterStand.status, "settled");
    assert.ok(edits.some(edit => edit.content.includes("ETTIGANI DUEL — RESULT")));
    const balancesAfterGame = [
        await temporary.casinoStore.getBalance(null, playerAId),
        await temporary.casinoStore.getBalance(null, playerBId)
    ];

    const channelMessages = [];
    const channel = {
        async send(payload) {
            channelMessages.push(payload);
            return { id: `rematch-message-${channelMessages.length}` };
        }
    };
    const rematchButton = buttonInteraction({
        id: "rematch-same",
        customId: `duel:rematch:same:${activeMatch.matchId}`,
        userId: playerAId,
        channel,
        client
    });
    await temporary.interaction.handleDuelInteraction(rematchButton);
    const pending = await temporary.duelStore.getOpenDuelMatches();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].status, "pending");
    assert.equal(pending[0].bet, 500);
    assert.equal(pending[0].playerAId, playerAId);
    assert.equal(pending[0].playerBId, playerBId);
    assert.deepEqual([
        await temporary.casinoStore.getBalance(null, playerAId),
        await temporary.casinoStore.getBalance(null, playerBId)
    ], balancesAfterGame);
    assert.equal(rematchButton.followUpPayload.flags, MessageFlags.Ephemeral);
    await temporary.duelStore.expireDuelMatches(Date.now() + 61_000);
});

test("changed-BET rematch uses a modal and creates a fresh consent request", async () => {
    const temporary = await createTemporaryProject();
    const first = slashInteraction({ id: "modal-seed" });
    await temporary.command.execute(first);
    const [match] = await temporary.duelStore.getOpenDuelMatches();
    const accepted = await temporary.duelStore.acceptDuelMatch(
        match.matchId,
        playerBId,
        "accept-modal-seed",
        makeGame(),
        { status: "playing" }
    );
    assert.equal(accepted.status, "accepted");
    const playing = await temporary.duelStore.startAcceptedDuelMatch(match.matchId);
    assert.equal(playing.status, "playing");
    const settlement = {
        winner: "A",
        draw: false,
        playerA: { value: 20, natural: false, bust: false, dealerResult: "win" },
        playerB: { value: 18, natural: false, bust: false, dealerResult: "win" },
        dealer: { value: 17, bust: false, natural: false }
    };
    const settling = await temporary.duelStore.applyDuelAction(
        match.matchId,
        playerAId,
        "finish-modal-seed",
        game => {
            game.playerA.finished = true;
            game.playerB.finished = true;
            return { status: "complete", result: settlement };
        }
    );
    assert.equal(settling.status, "settling");
    const settled = await temporary.duelStore.settleDuelMatch(match.matchId);
    assert.equal(settled.status, "settled");
    const balancesBeforeRematch = [
        await temporary.casinoStore.getBalance(null, playerAId),
        await temporary.casinoStore.getBalance(null, playerBId)
    ];

    const channel = {
        async send() {
            return { id: "changed-bet-message" };
        }
    };
    const changeButton = buttonInteraction({
        id: "open-bet-modal",
        customId: `duel:rematch:change:${match.matchId}`,
        userId: playerAId,
        channel
    });
    await temporary.interaction.handleDuelInteraction(changeButton);
    assert.match(changeButton.modal.data.custom_id, /^duel:bet:/);

    const modal = {
        id: "modal-submit",
        customId: changeButton.modal.data.custom_id,
        user: { id: playerAId },
        channelId: match.channelId,
        channel,
        fields: { getTextInputValue: () => "250" },
        isButton: () => false,
        isModalSubmit: () => true,
        async reply(payload) {
            this.replyPayload = payload;
            this.replied = true;
        },
        async editReply(content) {
            this.editedReply = content;
        }
    };
    await temporary.interaction.handleDuelInteraction(modal);
    const rematch = (await temporary.duelStore.getOpenDuelMatches())
        .find(openMatch => openMatch.bet === 250);
    assert.ok(rematch);
    assert.equal(rematch.status, "pending");
    assert.equal(rematch.playerAId, playerAId);
    assert.equal(rematch.playerBId, playerBId);
    assert.match(modal.editedReply, /承諾後に開始/);
    assert.deepEqual([
        await temporary.casinoStore.getBalance(null, playerAId),
        await temporary.casinoStore.getBalance(null, playerBId)
    ], balancesBeforeRematch);
});

test("restart recovery resumes pending, accepted, playing, settling, and settled matches safely", async () => {
    const temporary = await createTemporaryProject();
    const slash = slashInteraction({ id: "recovery-pending" });
    await temporary.command.execute(slash);
    const [match] = await temporary.duelStore.getOpenDuelMatches();
    const edits = [];
    const client = publicMessageClient(edits);

    await temporary.interaction.recoverDuelMatches(client);
    assert.equal((await temporary.duelStore.getDuelMatch(match.matchId)).status, "pending");
    assert.deepEqual([
        await temporary.casinoStore.getBalance(null, playerAId),
        await temporary.casinoStore.getBalance(null, playerBId)
    ], [2000, 2000]);

    const accepted = await temporary.duelStore.acceptDuelMatch(
        match.matchId,
        playerBId,
        "recovery-accept",
        makeGame(),
        { status: "playing" }
    );
    assert.equal(accepted.status, "accepted");
    await temporary.interaction.recoverDuelMatches(client);
    assert.equal((await temporary.duelStore.getDuelMatch(match.matchId)).status, "playing");
    assert.deepEqual([
        await temporary.casinoStore.getBalance(null, playerAId),
        await temporary.casinoStore.getBalance(null, playerBId)
    ], [1500, 1500]);

    const oneFinished = await temporary.duelStore.applyDuelAction(
        match.matchId,
        playerBId,
        "recovery-player-b-stand",
        game => {
            game.playerB.finished = true;
            return { status: "playing" };
        }
    );
    assert.equal(oneFinished.status, "playing");
    await temporary.interaction.recoverDuelMatches(client);
    const resumedHand = await temporary.duelStore.getDuelMatch(match.matchId);
    assert.equal(resumedHand.game.playerB.finished, true);
    assert.equal(resumedHand.game.playerA.finished, false);

    const settling = await temporary.duelStore.applyDuelAction(
        match.matchId,
        playerAId,
        "recovery-player-a-stand",
        game => {
            game.playerA.finished = true;
            return {
                status: "complete",
                result: {
                    winner: "A",
                    draw: false,
                    playerA: { value: 20, natural: false, bust: false, dealerResult: "win" },
                    playerB: { value: 18, natural: false, bust: false, dealerResult: "win" },
                    dealer: { value: 17, bust: false, natural: false }
                }
            };
        }
    );
    assert.equal(settling.status, "settling");
    await temporary.interaction.recoverDuelMatches(client);
    const settled = await temporary.duelStore.getDuelMatch(match.matchId);
    assert.equal(settled.status, "settled");
    assert.ok(edits.some(edit => edit.content.includes("ETTIGANI DUEL — RESULT")));
    assert.equal((await temporary.duelStore.getDuelMatchesNeedingMessageSync()).length, 0);
    const ratingsAfterSettlement = settled.postMatchRating;
    const balancesAfterSettlement = [
        await temporary.casinoStore.getBalance(null, playerAId),
        await temporary.casinoStore.getBalance(null, playerBId)
    ];
    await temporary.interaction.recoverDuelMatches(client);
    assert.deepEqual((await temporary.duelStore.getDuelMatch(match.matchId)).postMatchRating, ratingsAfterSettlement);
    assert.deepEqual([
        await temporary.casinoStore.getBalance(null, playerAId),
        await temporary.casinoStore.getBalance(null, playerBId)
    ], balancesAfterSettlement);
    assert.deepEqual(balancesAfterSettlement, [2500, 1500]);
});

test("restart recovery completes a persisted refund once and republishes it", async () => {
    const temporary = await createTemporaryProject();
    const slash = slashInteraction({ id: "recovery-refund" });
    await temporary.command.execute(slash);
    const [match] = await temporary.duelStore.getOpenDuelMatches();
    const accepted = await temporary.duelStore.acceptDuelMatch(
        match.matchId,
        playerBId,
        "recovery-refund-accept",
        makeGame(),
        { status: "playing" }
    );
    assert.equal(accepted.status, "accepted");
    const refunding = await temporary.duelStore.beginDuelRefundForRecovery(
        match.matchId,
        "recovery-failed"
    );
    assert.equal(refunding.status, "refunding");
    assert.deepEqual([
        await temporary.casinoStore.getBalance(null, playerAId),
        await temporary.casinoStore.getBalance(null, playerBId)
    ], [1500, 1500]);

    const edits = [];
    const client = publicMessageClient(edits);
    await temporary.interaction.recoverDuelMatches(client);
    const refunded = await temporary.duelStore.getDuelMatch(match.matchId);
    assert.equal(refunded.status, "refunded");
    assert.deepEqual(refunded.ratingChange, { playerA: 0, playerB: 0 });
    assert.deepEqual(refunded.postMatchRating, { playerA: 1500, playerB: 1500 });
    assert.deepEqual([
        await temporary.casinoStore.getBalance(null, playerAId),
        await temporary.casinoStore.getBalance(null, playerBId)
    ], [2000, 2000]);
    assert.ok(edits.some(edit => edit.content.includes("ETTIGANI DUEL — REFUNDED")));

    await temporary.interaction.recoverDuelMatches(client);
    assert.equal((await temporary.duelStore.getDuelMatch(match.matchId)).status, "refunded");
    assert.deepEqual([
        await temporary.casinoStore.getBalance(null, playerAId),
        await temporary.casinoStore.getBalance(null, playerBId)
    ], [2000, 2000]);
});
