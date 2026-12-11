import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { afterEach, test } from "node:test";

const temporaryDirectories = [];
const playerAId = "111111111111111111";
const playerBId = "222222222222222222";
const otherUserId = "333333333333333333";
const matchId = "10000000-0000-4000-8000-000000000001";

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

function legacyFixture(balanceA = 2000, balanceB = 3000, otherBalance = 800) {
    return {
        guildOne: {
            [playerAId]: {
                balance: balanceA,
                periods: { today: 10, weekly: 20, monthly: 30, total: balanceA },
                customLegacyField: { keep: true },
                blackjackGames: [{ gameId: "legacy-game", bet: 25, status: "active", expiresAt: 200_000 }],
                completedBlackjackGames: [{ gameId: "legacy-completed", status: "settled", payout: 25 }]
            },
            [playerBId]: {
                balance: balanceB,
                periods: { today: 5, weekly: 8, monthly: 12, total: balanceB },
                terminalRequests: [{ requestId: "legacy-request" }],
                userNote: "preserve"
            }
        },
        guildTwo: {
            [otherUserId]: {
                balance: otherBalance,
                periods: { today: 2, weekly: 3, monthly: 4, total: otherBalance },
                unrelatedData: ["unchanged"]
            }
        }
    };
}

async function createTemporaryStore(fixture = legacyFixture()) {
    const root = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".duel-test-"));
    temporaryDirectories.push(root);
    const sourceDirectory = path.join(root, "src");
    const dataDirectory = path.join(root, "data");
    fs.mkdirSync(sourceDirectory);
    fs.mkdirSync(dataDirectory);
    for (const fileName of [
        "dataPaths.js",
        "fileLock.js",
        "casinoGames.js",
        "losslessJson.js",
        "casinoStore.js",
        "duelGame.js",
        "duelRating.js",
        "duelStore.js"
    ]) {
        fs.copyFileSync(
            fileURLToPath(new URL(`../src/${fileName}`, import.meta.url)),
            path.join(sourceDirectory, fileName)
        );
    }
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ type: "module" }));
    const casinoFile = path.join(dataDirectory, "casino.json");
    fs.writeFileSync(casinoFile, JSON.stringify(fixture, null, 2));
    const storeUrl = pathToFileURL(path.join(sourceDirectory, "duelStore.js")).toString();
    const casinoStoreUrl = pathToFileURL(path.join(sourceDirectory, "casinoStore.js")).toString();
    return {
        root,
        casinoFile,
        storeUrl,
        casinoStoreUrl,
        store: await import(storeUrl),
        casinoStore: await import(casinoStoreUrl)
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

function completeGame(result) {
    return game => {
        game.playerA.finished = true;
        game.playerB.finished = true;
        return { status: "complete", result };
    };
}

async function createMatch(store, id = matchId, now = 1000, bet = 500) {
    return store.createDuelMatch({
        matchId: id,
        interactionId: `create-${id}`,
        playerAId,
        playerBId,
        bet,
        channelId: "444444444444444444",
        now
    });
}

async function acceptMatch(store, id = matchId, now = 1010, interactionId = `accept-${id}`) {
    const accepted = await store.acceptDuelMatch(
        id,
        playerBId,
        interactionId,
        makeGame(),
        { status: "playing" },
        now
    );
    if (accepted.status !== "accepted") return accepted;
    return store.startAcceptedDuelMatch(id, now + 1);
}

test("legacy multi-guild casino accounts survive DUEL invitation and settlement", async () => {
    const fixture = legacyFixture();
    const temporary = await createTemporaryStore(fixture);
    const invitation = await createMatch(temporary.store);
    assert.equal(invitation.status, "pending");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 3000);
    let stored = JSON.parse(fs.readFileSync(temporary.casinoFile, "utf8"));
    assert.equal(stored[playerAId].duel.matchRecords.filter(record => record.matchId === matchId).length, 1);
    assert.equal(stored[playerBId].duel.matchRecords.length, 0);
    assert.equal(stored[playerAId].duel.pendingMatchId, matchId);
    assert.equal(stored[playerBId].duel.pendingMatchId, matchId);

    const accepted = await acceptMatch(temporary.store);
    assert.equal(accepted.status, "playing");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 1500);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 2500);
    assert.equal(accepted.match.playerAId, playerAId);
    assert.equal(accepted.match.playerBId, playerBId);
    stored = JSON.parse(fs.readFileSync(temporary.casinoFile, "utf8"));
    assert.equal(stored[playerAId].duel.matchRecords.filter(record => record.matchId === matchId).length, 1);
    assert.equal(stored[playerBId].duel.matchRecords.length, 0);
    assert.equal(stored[playerAId].duel.pendingMatchId, null);
    assert.equal(stored[playerBId].duel.pendingMatchId, null);
    assert.equal(stored[playerAId].duel.activeMatchId, matchId);
    assert.equal(stored[playerBId].duel.activeMatchId, matchId);

    const settlement = {
        winner: "A",
        draw: false,
        playerA: { value: 20, natural: false, bust: false, dealerResult: "win" },
        playerB: { value: 18, natural: false, bust: false, dealerResult: "win" },
        dealer: { value: 17, bust: false, natural: false }
    };
    const staged = await temporary.store.applyDuelAction(
        matchId,
        playerAId,
        "finish-match",
        completeGame(settlement),
        1020
    );
    assert.equal(staged.status, "settling");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 1500);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 2500);
    assert.equal(staged.match.status, "settling");
    const finished = await temporary.store.settleDuelMatch(matchId, 1021);
    assert.equal(finished.status, "settled");
    assert.equal(finished.match.winnerId, playerAId);
    assert.equal(finished.match.loserId, playerBId);
    assert.equal(finished.match.pot, 1000);
    assert.equal(finished.match.preMatchRating.playerA, 1500);
    assert.equal(finished.match.postMatchRating.playerA, 1516);
    assert.equal(finished.match.ratingChange.playerB, -16);
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2500);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 2500);

    stored = JSON.parse(fs.readFileSync(temporary.casinoFile, "utf8"));
    assert.deepEqual(stored[playerAId].customLegacyField, { keep: true });
    assert.deepEqual(stored[playerAId].blackjackGames, fixture.guildOne[playerAId].blackjackGames);
    assert.deepEqual(stored[playerAId].completedBlackjackGames, fixture.guildOne[playerAId].completedBlackjackGames);
    assert.deepEqual(stored[playerBId].terminalRequests, fixture.guildOne[playerBId].terminalRequests);
    assert.equal(stored[playerBId].userNote, "preserve");
    assert.equal(stored[otherUserId].balance, 800);
    assert.deepEqual(stored[otherUserId].unrelatedData, ["unchanged"]);
    assert.equal(stored[otherUserId].duel, undefined);
    assert.equal(stored[playerAId].duel.matchRecords.length, 1);
    assert.equal(stored[playerBId].duel.matchRecords.length, 0);
    assert.equal(stored[playerAId].duel.activeMatchId, null);
    assert.equal(stored[playerBId].duel.activeMatchId, null);

    const balanceAfterSettlement = await temporary.casinoStore.getBalance(null, playerAId);
    assert.equal(stored[playerAId].duel.pendingMatchId, null);
    assert.equal(stored[playerBId].duel.pendingMatchId, null);
    const duplicate = await temporary.store.applyDuelAction(
        matchId,
        playerAId,
        "finish-match",
        () => {
            throw new Error("duplicate action must not run");
        },
        1030
    );
    assert.equal(duplicate.status, "duplicate");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), balanceAfterSettlement);
    const duplicateRefund = await temporary.store.refundDuelMatchForRecovery(matchId, "duplicate-refund", 1040);
    assert.equal(duplicateRefund.changed, false);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 2500);
});

test("invitation refusal, requester cancellation, and expiry never debit balances", async () => {
    const temporary = await createTemporaryStore();
    let created = await createMatch(temporary.store);
    const refused = await temporary.store.resolveDuelInvite(
        matchId,
        playerBId,
        "decline-interaction",
        "decline",
        2000
    );
    assert.equal(refused.match.status, "cancelled");
    assert.equal(refused.match.cancelReason, "declined");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 3000);

    const secondMatchId = "10000000-0000-4000-8000-000000000002";
    created = await temporary.store.createDuelMatch({
        matchId: secondMatchId,
        interactionId: "create-second",
        playerAId,
        playerBId,
        bet: 500,
        channelId: "444444444444444444",
        now: 3000
    });
    assert.equal(created.status, "pending");
    const cancelled = await temporary.store.resolveDuelInvite(
        secondMatchId,
        playerAId,
        "cancel-interaction",
        "cancel",
        3010
    );
    assert.equal(cancelled.match.cancelReason, "requester-cancelled");

    const thirdMatchId = "10000000-0000-4000-8000-000000000003";
    await temporary.store.createDuelMatch({
        matchId: thirdMatchId,
        interactionId: "create-third",
        playerAId,
        playerBId,
        bet: 500,
        channelId: "444444444444444444",
        now: 4000
    });
    const expired = await temporary.store.expireDuelMatches(64_000);
    assert.equal(expired.length, 1);
    assert.equal(expired[0].matchId, thirdMatchId);
    assert.equal(expired[0].cancelReason, "expired");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 3000);
});

test("acceptance rechecks balances after the invitation was created", async () => {
    const temporary = await createTemporaryStore();
    await createMatch(temporary.store);
    assert.equal(await temporary.casinoStore.placeBet(null, playerBId, 2600), true);
    const accepted = await acceptMatch(temporary.store);
    assert.equal(accepted.status, "insufficient");
    assert.equal(accepted.match.status, "cancelled");
    assert.equal(accepted.match.cancelReason, "insufficient-balance");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 400);
});

test("accepted, playing, and settling states resume across store reloads", async () => {
    const temporary = await createTemporaryStore();
    await createMatch(temporary.store);
    const accepted = await temporary.store.acceptDuelMatch(
        matchId,
        playerBId,
        "accepted-before-restart",
        makeGame(),
        { status: "playing" },
        1010
    );
    assert.equal(accepted.status, "accepted");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 1500);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 2500);

    const afterAcceptRestart = await import(`${temporary.storeUrl}?accepted-restart=${Date.now()}`);
    const playing = await afterAcceptRestart.startAcceptedDuelMatch(matchId, 1011);
    assert.equal(playing.status, "playing");
    const oneFinished = await afterAcceptRestart.applyDuelAction(
        matchId,
        playerBId,
        "player-b-stands",
        game => {
            game.playerB.finished = true;
            return { status: "playing" };
        },
        1020
    );
    assert.equal(oneFinished.status, "playing");
    assert.equal(oneFinished.match.game.playerA.finished, false);
    assert.equal(oneFinished.match.game.playerB.finished, true);

    const afterOnePlayerRestart = await import(`${temporary.storeUrl}?one-player-restart=${Date.now()}`);
    const resumedHand = await afterOnePlayerRestart.getDuelMatch(matchId);
    assert.equal(resumedHand.status, "playing");
    assert.equal(resumedHand.game.playerB.finished, true);
    const settling = await afterOnePlayerRestart.applyDuelAction(
        matchId,
        playerAId,
        "player-a-finishes",
        completeGame({ winner: "A" }),
        1030
    );
    assert.equal(settling.status, "settling");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 1500);

    const afterSettlementRestart = await import(`${temporary.storeUrl}?settling-restart=${Date.now()}`);
    const recovered = await afterSettlementRestart.expireDuelMatches(1040);
    assert.equal(recovered[0].status, "settled");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2500);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 2500);
    assert.equal((await afterSettlementRestart.settleDuelMatch(matchId, 1050)).changed, false);
    assert.equal((await afterSettlementRestart.refundDuelMatchForRecovery(matchId, "late-refund", 1050)).changed, false);
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2500);
    assert.equal((await afterSettlementRestart.getOpenDuelMatches()).length, 0);
});

test("completed Natural hands persist each allowed state before idempotent settlement", async () => {
    const temporary = await createTemporaryStore();
    await createMatch(temporary.store);
    const game = makeGame();
    const natural = (label, value, isAce = false) => ({ label, value, isAce });
    game.playerA.hand = [natural("♠A", 11, true), natural("♥K", 10)];
    game.playerB.hand = [natural("♦A", 11, true), natural("♣K", 10)];
    game.dealer = [natural("♠A", 11, true), natural("♦K", 10)];
    game.playerA.finished = true;
    game.playerB.finished = true;
    game.completed = true;
    game.result = {
        winner: null,
        draw: true,
        playerA: { value: 21, natural: true, bust: false, dealerResult: "push" },
        playerB: { value: 21, natural: true, bust: false, dealerResult: "push" },
        dealer: { value: 21, bust: false, natural: true }
    };

    const accepted = await temporary.store.acceptDuelMatch(
        matchId,
        playerBId,
        "natural-accept",
        game,
        { status: "complete" },
        1010
    );
    assert.equal(accepted.status, "accepted");

    const playing = await temporary.store.startAcceptedDuelMatch(matchId, 1011);
    assert.equal(playing.status, "playing");
    const afterPlayingRestart = await import(`${temporary.storeUrl}?natural-playing=${Date.now()}`);
    const settling = await afterPlayingRestart.beginDuelSettlementForCompletedGame(matchId, 1012);
    assert.equal(settling.status, "settling");
    const afterSettlingRestart = await import(`${temporary.storeUrl}?natural-settling=${Date.now()}`);
    const settled = await afterSettlingRestart.settleDuelMatch(matchId, 1013);
    assert.equal(settled.status, "settled");
    assert.equal(settled.match.draw, true);
    assert.deepEqual(settled.match.ratingChange, { playerA: 0, playerB: 0 });
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 3000);
    assert.equal((await afterSettlingRestart.settleDuelMatch(matchId, 1014)).changed, false);
});

test("refunding is a persisted idempotent phase for accepted and playing matches", async () => {
    const temporary = await createTemporaryStore();
    await createMatch(temporary.store);
    await acceptMatch(temporary.store);
    const began = await temporary.store.beginDuelRefundForRecovery(matchId, "recovery-failed", 1020);
    assert.equal(began.status, "refunding");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 1500);

    const afterRefundBeginRestart = await import(`${temporary.storeUrl}?refund-begin=${Date.now()}`);
    const refunded = await afterRefundBeginRestart.completeDuelRefund(matchId, 1021);
    assert.equal(refunded.status, "refunded");
    assert.deepEqual(refunded.match.ratingChange, { playerA: 0, playerB: 0 });
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 3000);
    assert.equal((await afterRefundBeginRestart.completeDuelRefund(matchId, 1022)).changed, false);
    assert.equal((await afterRefundBeginRestart.settleDuelMatch(matchId, 1022)).status, "refunded");

    const secondMatchId = "10000000-0000-4000-8000-000000000024";
    await createMatch(temporary.store, secondMatchId, 2000);
    const accepted = await temporary.store.acceptDuelMatch(
        secondMatchId,
        playerBId,
        "accepted-refund",
        makeGame(),
        { status: "playing" },
        2010
    );
    assert.equal(accepted.status, "accepted");
    const acceptedRefund = await temporary.store.beginDuelRefundForRecovery(
        secondMatchId,
        "accepted-recovery-failed",
        2011
    );
    assert.equal(acceptedRefund.status, "refunding");
    const finalAcceptedRefund = await temporary.store.completeDuelRefund(secondMatchId, 2012);
    assert.equal(finalAcceptedRefund.status, "refunded");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 3000);
});

test("concurrent accept interactions and repeated refunds settle at most once", async () => {
    const temporary = await createTemporaryStore();
    await createMatch(temporary.store);
    const [first, second] = await Promise.all([
        acceptMatch(temporary.store, matchId, 1010, "accept-first"),
        acceptMatch(temporary.store, matchId, 1010, "accept-second")
    ]);
    assert.ok([first.status, second.status].every(status => status === "playing"));
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 1500);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 2500);

    const result = {
        winner: null,
        draw: true,
        playerA: { value: 20, natural: false, bust: false, dealerResult: "push" },
        playerB: { value: 20, natural: false, bust: false, dealerResult: "push" },
        dealer: { value: 20, bust: false, natural: false }
    };
    const drawStage = await temporary.store.applyDuelAction(
        matchId,
        playerAId,
        "draw-settlement",
        completeGame(result),
        1020
    );
    assert.equal(drawStage.status, "settling");
    const draw = await temporary.store.settleDuelMatch(matchId, 1021);
    assert.equal(draw.match.status, "settled");
    assert.equal(draw.match.draw, true);
    assert.deepEqual(draw.match.ratingChange, { playerA: 0, playerB: 0 });
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 3000);
    assert.equal((await temporary.store.expireDuelMatches(200_000)).length, 0);
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
});

test("both players can finish concurrently without a fixed turn or duplicate settlement", async () => {
    const temporary = await createTemporaryStore();
    await createMatch(temporary.store);
    await acceptMatch(temporary.store);

    const stand = playerKey => game => {
        game[playerKey].finished = true;
        if (!game.playerA.finished || !game.playerB.finished) return { status: "playing" };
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
    };
    const outcomes = await Promise.all([
        temporary.store.applyDuelAction(matchId, playerAId, "parallel-player-a", stand("playerA"), 1020),
        temporary.store.applyDuelAction(matchId, playerBId, "parallel-player-b", stand("playerB"), 1020)
    ]);
    assert.ok(outcomes.some(outcome => outcome.status === "playing"));
    assert.ok(outcomes.some(outcome => outcome.status === "settling"));

    const settled = await temporary.store.settleDuelMatch(matchId, 1021);
    assert.equal(settled.status, "settled");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2500);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 2500);
    assert.equal((await temporary.store.settleDuelMatch(matchId, 1022)).changed, false);
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2500);
});

test("the same opponents can play consecutive matches with normal Elo updates", async () => {
    const temporary = await createTemporaryStore(legacyFixture(2000, 2000, 800));
    const firstId = "10000000-0000-4000-8000-000000000021";
    const secondId = "10000000-0000-4000-8000-000000000022";
    await temporary.store.createDuelMatch({
        matchId: firstId,
        interactionId: "consecutive-one",
        playerAId,
        playerBId,
        bet: 100,
        channelId: "444444444444444444",
        now: 1000
    });
    await acceptMatch(temporary.store, firstId, 1010);
    const firstStage = await temporary.store.applyDuelAction(
        firstId,
        playerAId,
        "consecutive-finish-one",
        completeGame({ winner: "A" }),
        1020
    );
    const first = await temporary.store.settleDuelMatch(firstId, 1021);
    assert.equal(firstStage.status, "settling");
    assert.equal(first.match.postMatchRating.playerA, 1516);
    assert.equal(first.match.postMatchRating.playerB, 1484);

    await temporary.store.createDuelMatch({
        matchId: secondId,
        interactionId: "consecutive-two",
        playerAId,
        playerBId,
        bet: 100,
        channelId: "444444444444444444",
        now: 2000
    });
    await acceptMatch(temporary.store, secondId, 2010);
    const secondStage = await temporary.store.applyDuelAction(
        secondId,
        playerBId,
        "consecutive-finish-two",
        completeGame({ winner: "B" }),
        2020
    );
    const second = await temporary.store.settleDuelMatch(secondId, 2021);
    assert.equal(secondStage.status, "settling");
    assert.deepEqual(second.match.preMatchRating, { playerA: 1516, playerB: 1484 });
    assert.equal(second.match.ratingChange.playerA, -17);
    assert.equal(second.match.ratingChange.playerB, 17);
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 2000);
    const stored = JSON.parse(fs.readFileSync(temporary.casinoFile, "utf8"));
    assert.equal(stored[playerAId].duel.matchRecords.length, 2);
    assert.equal(stored[playerBId].duel.matchRecords.length, 0);
});

test("settlement and timeout racing produce one terminal state and one payout/refund", async () => {
    const temporary = await createTemporaryStore();
    await createMatch(temporary.store);
    await acceptMatch(temporary.store);
    const [settlement, timeout] = await Promise.all([
        temporary.store.applyDuelAction(
            matchId,
            playerAId,
            "race-settlement",
            completeGame({ winner: "A" }),
            1020
        ),
        temporary.store.expireDuelMatches(200_000)
    ]);
    const final = await temporary.store.getDuelMatch(matchId);
    assert.ok(["settled", "refunded"].includes(final.status));
    if (final.status === "settled") {
        assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2500);
        assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 2500);
        assert.ok(["settling", "settled"].includes(settlement.status));
    } else {
        assert.ok(["refunding", "refunded"].includes(settlement.status));
        assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
        assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 3000);
        assert.equal(final.ratingChange.playerA, 0);
        assert.ok(timeout.length <= 1);
    }
});

test("timeouts refund both escrowed bets exactly once and keep history after reload", async () => {
    const temporary = await createTemporaryStore();
    await createMatch(temporary.store);
    await acceptMatch(temporary.store);
    const openBeforeReload = await temporary.store.getOpenDuelMatches();
    assert.equal(openBeforeReload.length, 1);
    assert.equal(openBeforeReload[0].status, "playing");

    const reloadedStore = await import(`${temporary.storeUrl}?restart=${Date.now()}`);
    assert.equal((await reloadedStore.getOpenDuelMatches()).length, 1);
    const expired = await reloadedStore.expireDuelMatches(121_011);
    assert.equal(expired.length, 1);
    assert.equal(expired[0].status, "refunded");
    assert.equal(expired[0].refundReason, "timeout");
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
    assert.equal(await temporary.casinoStore.getBalance(null, playerBId), 3000);

    const secondExpiry = await temporary.store.expireDuelMatches(300_000);
    assert.equal(secondExpiry.length, 0);
    assert.equal(await temporary.casinoStore.getBalance(null, playerAId), 2000);
    const stored = JSON.parse(fs.readFileSync(temporary.casinoFile, "utf8"));
    assert.equal(stored[playerAId].duel.matchRecords[0].status, "refunded");
});

test("message sync revisions recover a committed result after restart", async () => {
    const temporary = await createTemporaryStore();
    const created = await createMatch(temporary.store);
    await temporary.store.setDuelMessage(matchId, "public-message", created.match.revision);
    assert.equal((await temporary.store.getDuelMatchesNeedingMessageSync()).length, 0);

    const accepted = await acceptMatch(temporary.store);
    assert.notEqual(accepted.match.revision, accepted.match.messageRevision);
    const stalePublish = await temporary.store.markDuelMessagePublished(matchId, created.match.revision);
    assert.equal(stalePublish.changed, false);

    await temporary.store.markDuelMessagePublished(matchId, accepted.match.revision);
    assert.equal((await temporary.store.getDuelMatchesNeedingMessageSync()).length, 0);
    const staged = await temporary.store.applyDuelAction(
        matchId,
        playerAId,
        "message-sync-settlement",
        completeGame({ winner: "A" }),
        1020
    );
    const [needsSync] = await temporary.store.getDuelMatchesNeedingMessageSync();
    assert.equal(needsSync.matchId, matchId);
    assert.equal(staged.status, "settling");
    assert.equal(needsSync.status, "settling");
    assert.notEqual(needsSync.revision, needsSync.messageRevision);

    const settled = await temporary.store.settleDuelMatch(matchId, 1021);
    const reloadedStore = await import(`${temporary.storeUrl}?message-recovery=${Date.now()}`);
    const [afterRestart] = await reloadedStore.getDuelMatchesNeedingMessageSync();
    assert.equal(afterRestart.revision, settled.match.revision);
    await reloadedStore.markDuelMessagePublished(matchId, afterRestart.revision);
    assert.equal((await reloadedStore.getDuelMatchesNeedingMessageSync()).length, 0);
});

test("read-only startup recovery does not rewrite a legacy casino file", async () => {
    const temporary = await createTemporaryStore();
    const before = fs.readFileSync(temporary.casinoFile);
    await temporary.store.getOpenDuelMatches();
    await temporary.store.expireDuelMatches(1000);
    await temporary.casinoStore.refundExpiredBlackjackGames(1000);
    assert.deepEqual(fs.readFileSync(temporary.casinoFile), before);
});

test("DUEL uses the same cross-process lock as Terminal casino transactions", async () => {
    const fixture = legacyFixture(1000, 1000, 1000);
    const temporary = await createTemporaryStore(fixture);
    await temporary.store.createDuelMatch({
        matchId,
        interactionId: "cross-process-create",
        playerAId,
        playerBId,
        bet: 100,
        channelId: "444444444444444444"
    });

    const request = {
        game: "coinflip",
        bet: 950,
        choice: "heads",
        requestId: "10e2a04a-62b9-4c64-bb89-820f1d9c0123"
    };
    const childCode = `
        import { playTerminalCasinoGame } from ${JSON.stringify(temporary.casinoStoreUrl)};
        try {
            const result = await playTerminalCasinoGame(${JSON.stringify(playerBId)}, ${JSON.stringify(request)});
            console.log(JSON.stringify({ ok: true, result }));
        } catch (error) {
            console.log(JSON.stringify({ ok: false, error: error.message }));
        }
    `;
    const terminalPromise = new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], {
            stdio: ["ignore", "pipe", "pipe"]
        });
        let output = "";
        let errors = "";
        child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
        child.stderr.setEncoding("utf8").on("data", chunk => { errors += chunk; });
        child.once("error", reject);
        child.once("exit", code => {
            if (code !== 0) reject(new Error(`Terminal worker failed (${code}): ${errors}`));
            else resolve(JSON.parse(output.trim()));
        });
    });

    const acceptancePromise = acceptMatch(temporary.store, matchId, Date.now(), "concurrent-accept");
    const [terminal, acceptance] = await Promise.all([terminalPromise, acceptancePromise]);
    const balanceA = await temporary.casinoStore.getBalance(null, playerAId);
    const balanceB = await temporary.casinoStore.getBalance(null, playerBId);

    assert.ok(terminal.ok || terminal.error === "INSUFFICIENT_BALANCE");
    assert.ok(["playing", "insufficient"].includes(acceptance.status));
    assert.ok(balanceA >= 0);
    assert.ok(balanceB >= 0);
    if (acceptance.status === "insufficient") {
        assert.equal(terminal.ok, true);
        assert.equal(balanceA, 1000);
        assert.equal(balanceB, 50);
    } else {
        assert.equal(balanceA, 900);
        assert.ok(balanceB === 900 || balanceB === 1850);
        if (terminal.ok) assert.equal(terminal.result.outcome, "heads");
    }
});
