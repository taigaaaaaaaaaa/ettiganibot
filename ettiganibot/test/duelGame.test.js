import assert from "node:assert/strict";
import { test } from "node:test";
import {
    applyDuelAction,
    compareHands,
    createDuelGame,
    getHandValue,
    isNaturalBlackjack
} from "../src/duelGame.js";
import {
    calculateDuelRatingChange,
    DUEL_ELO_K,
    DUEL_INITIAL_RATING
} from "../src/duelRating.js";

function card(label, value, isAce = false) {
    return { label, value, isAce };
}

function hand(...values) {
    return values.map(value => {
        if (value === "A") return card("♠A", 11, true);
        if (value === "K") return card("♠K", 10);
        return card(`♠${value}`, value);
    });
}

function makeGame({ playerAHand = hand(10, 6), playerBHand = hand(10, 7), playerADeck = [], playerBDeck = [] } = {}) {
    return {
        decks: {
            playerA: playerADeck,
            playerB: playerBDeck,
            dealer: []
        },
        playerA: { userId: "A", hand: playerAHand, actions: 0, finished: false },
        playerB: { userId: "B", hand: playerBHand, actions: 0, finished: false },
        dealer: hand(10, 7),
        expiresAt: 0,
        completed: false
    };
}

test("Natural Blackjack is distinct from a three-card 21", () => {
    assert.equal(getHandValue(hand("A", 8)), 19);
    assert.equal(getHandValue(hand("A", 8, 5)), 14);
    assert.equal(isNaturalBlackjack(hand("A", "K")), true);
    assert.equal(isNaturalBlackjack(hand(7, 7, 7)), false);
});

test("either player's Natural Blackjack beats a non-natural 21", () => {
    const natural = hand("A", "K");
    const threeCard21 = hand(7, 7, 7);
    const dealer = hand(10, 7);
    assert.equal(compareHands(natural, threeCard21, dealer).winner, "A");
    assert.equal(compareHands(threeCard21, natural, dealer).winner, "B");
    assert.equal(compareHands(natural, hand(10, 9), dealer).winner, "A");
    assert.equal(compareHands(hand(10, 9), natural, dealer).winner, "B");
});

test("two Naturals draw against a non-natural dealer and retain Natural status", () => {
    const result = compareHands(hand("A", "K"), hand("A", "K"), hand(10, 7));
    assert.equal(result.draw, true);
    assert.equal(result.playerA.natural, true);
    assert.equal(result.playerB.natural, true);
});

test("dealer Natural pushes a player Natural and beats a non-natural hand", () => {
    const dealerNatural = hand("A", "K");
    const naturalVsOrdinary = compareHands(hand("A", "K"), hand(10, 9), dealerNatural);
    assert.equal(naturalVsOrdinary.playerA.dealerResult, "push");
    assert.equal(naturalVsOrdinary.playerB.dealerResult, "loss");
    assert.equal(naturalVsOrdinary.winner, "A");

    const naturalVsThreeCard21 = compareHands(hand("A", "K"), hand(7, 7, 7), dealerNatural);
    assert.equal(naturalVsThreeCard21.playerA.dealerResult, "push");
    assert.equal(naturalVsThreeCard21.playerB.dealerResult, "loss");
    assert.equal(naturalVsThreeCard21.winner, "A");
});

test("dealer outcomes rank win above push above loss, then compare hand totals", () => {
    assert.equal(compareHands(hand(10, 10), hand(10, 9), hand(10, 10)).winner, "A");
    assert.equal(compareHands(hand(10, 10), hand(9, 10), hand(10, 7)).winner, "A");
    assert.equal(compareHands(hand(10, 10), hand(10, 9), hand(10, 9)).winner, "A");
    const bothWin = compareHands(hand(10, 10), hand(10, 9), hand(10, 7));
    assert.equal(bothWin.playerA.dealerResult, "win");
    assert.equal(bothWin.playerB.dealerResult, "win");
    assert.equal(bothWin.winner, "A");

    assert.equal(compareHands(hand(10, 10), hand(10, 10), hand(10, 8)).draw, true);
    assert.equal(compareHands(hand(10, 9), hand(10, 9), hand(10, 8)).draw, true);

    const bothPush = compareHands(hand(10, 8), hand(9, 9), hand(10, 8));
    assert.equal(bothPush.playerA.dealerResult, "push");
    assert.equal(bothPush.playerB.dealerResult, "push");
    assert.equal(bothPush.draw, true);

    const winBeatsPush = compareHands(hand(10, 10), hand(10, 8), hand(10, 8));
    assert.equal(winBeatsPush.playerA.dealerResult, "win");
    assert.equal(winBeatsPush.playerB.dealerResult, "push");
    assert.equal(winBeatsPush.winner, "A");

    const pushBeatsLoss = compareHands(hand(10, 8), hand(10, 7), hand(10, 8));
    assert.equal(pushBeatsLoss.playerA.dealerResult, "push");
    assert.equal(pushBeatsLoss.playerB.dealerResult, "loss");
    assert.equal(pushBeatsLoss.winner, "A");
});

test("one Bust loses to a non-Bust; two Bust hands draw without total comparison", () => {
    assert.equal(compareHands(hand(10, 8, 4), hand(10, 8), hand(10, 10)).winner, "B");
    const bothBust = compareHands(hand(10, 8, 4), hand(10, 8, 5), hand(10, 10));
    assert.equal(bothBust.playerA.value, 22);
    assert.equal(bothBust.playerB.value, 23);
    assert.equal(bothBust.draw, true);
});

test("players can act independently in either order without changing their dealt cards", () => {
    const createFixture = () => makeGame({
        playerADeck: [card("♠5", 5)],
        playerBDeck: [card("♥3", 3)]
    });
    const aFirst = createFixture();
    const bFirst = createFixture();

    applyDuelAction(aFirst, "A", "hit", 1000);
    applyDuelAction(aFirst, "B", "hit", 1000);
    applyDuelAction(aFirst, "B", "stand", 1000);

    applyDuelAction(bFirst, "B", "hit", 1000);
    applyDuelAction(bFirst, "A", "hit", 1000);
    applyDuelAction(bFirst, "B", "stand", 1000);

    assert.deepEqual(aFirst.playerA.hand, bFirst.playerA.hand);
    assert.deepEqual(aFirst.playerB.hand, bFirst.playerB.hand);
    assert.deepEqual(aFirst.result, bFirst.result);
    assert.equal(aFirst.completed, true);
});

test("each player uses an independent deck and only both decisions finish the game", () => {
    const { game } = createDuelGame("A", "B", 1000);
    assert.notEqual(game.decks.playerA, game.decks.playerB);
    assert.notEqual(game.decks.playerA, game.decks.dealer);
    assert.equal(game.playerA.hand.length, 2);
    assert.equal(game.playerB.hand.length, 2);
    assert.equal(game.dealer.length, 2);
    assert.equal(Object.hasOwn(game, "turnUserId"), false);
});

test("DOUBLE HIT draws exactly once and stands on 21 or Bust without changing a bet", () => {
    const twentyOne = makeGame({
        playerAHand: hand(10, 9),
        playerADeck: [card("♠2", 2)]
    });
    assert.equal(applyDuelAction(twentyOne, "A", "double", 1000).status, "playing");
    assert.equal(getHandValue(twentyOne.playerA.hand), 21);
    assert.equal(twentyOne.playerA.finished, true);
    assert.equal(twentyOne.playerA.hand.length, 3);

    const bust = makeGame({
        playerAHand: hand(10, 9),
        playerADeck: [card("♠5", 5)]
    });
    assert.equal(applyDuelAction(bust, "A", "double", 1000).status, "playing");
    assert.equal(getHandValue(bust.playerA.hand), 24);
    assert.equal(bust.playerA.finished, true);
});

test("Natural, Bust, and Stand hands cannot take additional actions", () => {
    const natural = makeGame({ playerAHand: hand("A", "K") });
    natural.playerA.finished = true;
    assert.throws(() => applyDuelAction(natural, "A", "hit"), { message: "PLAYER_ALREADY_FINISHED" });

    const afterBust = makeGame({
        playerAHand: hand(10, 8),
        playerADeck: [card("♠4", 4)]
    });
    applyDuelAction(afterBust, "A", "hit");
    assert.throws(() => applyDuelAction(afterBust, "A", "hit"), { message: "PLAYER_ALREADY_FINISHED" });

    const afterStand = makeGame();
    applyDuelAction(afterStand, "A", "stand");
    assert.throws(() => applyDuelAction(afterStand, "A", "stand"), { message: "PLAYER_ALREADY_FINISHED" });
});

test("DOUBLE HIT is limited to the initial two-card decision", () => {
    const game = makeGame({ playerADeck: [card("♠2", 2), card("♠3", 3)] });
    applyDuelAction(game, "A", "hit", 1000);
    assert.throws(() => applyDuelAction(game, "A", "double", 2000), { message: "DOUBLE_NOT_AVAILABLE" });
    assert.equal(game.playerA.hand.length, 3);
});

test("players outside the match cannot act", () => {
    assert.throws(() => applyDuelAction(makeGame(), "outsider", "hit"), {
        message: "UNAUTHORIZED_DUEL_ACTION"
    });
});

test("Elo uses K=32, rewards upsets more, and leaves draws unchanged", () => {
    assert.equal(DUEL_INITIAL_RATING, 1500);
    assert.equal(DUEL_ELO_K, 32);
    assert.deepEqual(calculateDuelRatingChange(1500, 1500, "A"), { playerA: 16, playerB: -16 });
    const favoriteWin = calculateDuelRatingChange(2000, 1500, "A");
    const underdogWin = calculateDuelRatingChange(1500, 2000, "A");
    assert.ok(favoriteWin.playerA < 16);
    assert.ok(underdogWin.playerA > 16);
    assert.equal(calculateDuelRatingChange(1500, 1500, "draw").playerA, 0);
    assert.equal(calculateDuelRatingChange(1500, 1500, "draw").playerB, 0);
});
