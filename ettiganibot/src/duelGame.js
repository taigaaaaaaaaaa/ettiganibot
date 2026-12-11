import { randomInt } from "node:crypto";

export const DUEL_GAME_TIMEOUT_MS = 120_000;

const suits = ["♠", "♥", "♦", "♣"];
const ranks = [
    { label: "A", value: 11 },
    { label: "2", value: 2 },
    { label: "3", value: 3 },
    { label: "4", value: 4 },
    { label: "5", value: 5 },
    { label: "6", value: 6 },
    { label: "7", value: 7 },
    { label: "8", value: 8 },
    { label: "9", value: 9 },
    { label: "10", value: 10 },
    { label: "J", value: 10 },
    { label: "Q", value: 10 },
    { label: "K", value: 10 }
];

function createDeck() {
    return suits.flatMap(suit => ranks.map(rank => ({
        label: `${suit}${rank.label}`,
        value: rank.value,
        isAce: rank.label === "A"
    })));
}

function drawCard(deck) {
    if (!deck.length) throw new Error("DUEL_DECK_EMPTY");
    return deck.splice(randomInt(deck.length), 1)[0];
}

export function getHandValue(hand) {
    let value = hand.reduce((total, card) => total + card.value, 0);
    let aces = hand.filter(card => card.isAce).length;
    while (value > 21 && aces > 0) {
        value -= 10;
        aces--;
    }
    return value;
}

export function isNaturalBlackjack(hand) {
    return hand.length === 2 && getHandValue(hand) === 21;
}

function dealerOutcome(hand, dealer) {
    const playerValue = getHandValue(hand);
    const dealerValue = getHandValue(dealer);
    if (playerValue > 21) return "loss";
    if (isNaturalBlackjack(hand)) {
        return isNaturalBlackjack(dealer) ? "push" : "win";
    }
    if (isNaturalBlackjack(dealer)) return "loss";
    if (dealerValue > 21 || playerValue > dealerValue) return "win";
    if (playerValue === dealerValue) return "push";
    return "loss";
}

const dealerOutcomeStrength = { loss: 0, push: 1, win: 2 };

export function compareHands(playerA, playerB, dealer) {
    const aValue = getHandValue(playerA);
    const bValue = getHandValue(playerB);
    const aNatural = isNaturalBlackjack(playerA);
    const bNatural = isNaturalBlackjack(playerB);
    const aBust = aValue > 21;
    const bBust = bValue > 21;
    const aDealerResult = dealerOutcome(playerA, dealer);
    const bDealerResult = dealerOutcome(playerB, dealer);

    let winner = null;
    if (aNatural !== bNatural) {
        winner = aNatural ? "A" : "B";
    } else if (aBust !== bBust) {
        winner = aBust ? "B" : "A";
    } else if (!aBust && dealerOutcomeStrength[aDealerResult] !== dealerOutcomeStrength[bDealerResult]) {
        winner = dealerOutcomeStrength[aDealerResult] > dealerOutcomeStrength[bDealerResult] ? "A" : "B";
    } else if (!aBust && aValue !== bValue) {
        winner = aValue > bValue ? "A" : "B";
    }

    return {
        winner,
        draw: winner === null,
        playerA: { value: aValue, natural: aNatural, bust: aBust, dealerResult: aDealerResult },
        playerB: { value: bValue, natural: bNatural, bust: bBust, dealerResult: bDealerResult },
        dealer: { value: getHandValue(dealer), bust: getHandValue(dealer) > 21, natural: isNaturalBlackjack(dealer) }
    };
}

function finishDuelGame(game) {
    while (getHandValue(game.dealer) < 17) game.dealer.push(drawCard(game.decks.dealer));
    game.result = compareHands(game.playerA.hand, game.playerB.hand, game.dealer);
    game.completed = true;
    return { status: "complete", result: game.result };
}

function finishIfReady(game) {
    if (game.playerA.finished && game.playerB.finished) return finishDuelGame(game);
    return { status: "playing" };
}

export function createDuelGame(playerAId, playerBId, now = Date.now()) {
    const decks = {
        playerA: createDeck(),
        playerB: createDeck(),
        dealer: createDeck()
    };
    const playerA = {
        userId: playerAId,
        hand: [drawCard(decks.playerA), drawCard(decks.playerA)],
        actions: 0,
        finished: false
    };
    const playerB = {
        userId: playerBId,
        hand: [drawCard(decks.playerB), drawCard(decks.playerB)],
        actions: 0,
        finished: false
    };
    const dealer = [drawCard(decks.dealer), drawCard(decks.dealer)];

    playerA.finished = isNaturalBlackjack(playerA.hand);
    playerB.finished = isNaturalBlackjack(playerB.hand);
    const game = {
        decks,
        playerA,
        playerB,
        dealer,
        expiresAt: now + DUEL_GAME_TIMEOUT_MS,
        completed: false
    };
    const initialStatus = finishIfReady(game);
    return { game, initialStatus };
}

export function applyDuelAction(game, userId, action, now = Date.now()) {
    if (game.completed) throw new Error("DUEL_GAME_COMPLETE");
    const player = getDuelPlayer(game, userId);
    if (!player) throw new Error("UNAUTHORIZED_DUEL_ACTION");
    if (player.finished) throw new Error("PLAYER_ALREADY_FINISHED");
    const deck = player === game.playerA ? game.decks.playerA : game.decks.playerB;

    if (action === "stand") {
        player.finished = true;
    } else if (action === "hit" || action === "double") {
        if (action === "double" && (player.hand.length !== 2 || player.actions !== 0)) {
            throw new Error("DOUBLE_NOT_AVAILABLE");
        }
        player.hand.push(drawCard(deck));
        player.actions++;
        const value = getHandValue(player.hand);
        if (value >= 21 || action === "double") player.finished = true;
    } else {
        throw new Error("INVALID_DUEL_ACTION");
    }

    game.expiresAt = now + DUEL_GAME_TIMEOUT_MS;
    return finishIfReady(game);
}

export function getDuelPlayer(game, userId) {
    if (game.playerA.userId === userId) return game.playerA;
    if (game.playerB.userId === userId) return game.playerB;
    return null;
}

export function summarizeDuelGame(game) {
    return {
        playerA: { userId: game.playerA.userId, hand: game.playerA.hand },
        playerB: { userId: game.playerB.userId, hand: game.playerB.hand },
        dealer: { hand: game.dealer },
        result: game.result ?? null
    };
}
