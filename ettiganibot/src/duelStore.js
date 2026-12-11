import {
    changeCasinoAccountBalance,
    getOrCreateCasinoAccount,
    withCasinoTransaction
} from "./casinoStore.js";
import { calculateDuelRatingChange, DUEL_INITIAL_RATING } from "./duelRating.js";
import { DUEL_GAME_TIMEOUT_MS, summarizeDuelGame } from "./duelGame.js";

export const DUEL_MAXIMUM_BET = 50_000_000;
export const DUEL_INVITE_TIMEOUT_MS = 60_000;
const MATCH_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function duelState(account) {
    if (!Object.prototype.hasOwnProperty.call(account, "duel")) account.duel = {};
    if (!account.duel || typeof account.duel !== "object" || Array.isArray(account.duel)) {
        throw new Error("INVALID_DUEL_DATA");
    }

    const state = account.duel;
    if (!Object.prototype.hasOwnProperty.call(state, "rating")) state.rating = DUEL_INITIAL_RATING;
    if (!Number.isSafeInteger(state.rating)) throw new Error("INVALID_DUEL_RATING");
    if (!Object.prototype.hasOwnProperty.call(state, "pendingMatchId")) state.pendingMatchId = null;
    if (state.pendingMatchId !== null && typeof state.pendingMatchId !== "string") {
        throw new Error("INVALID_DUEL_DATA");
    }
    if (!Object.prototype.hasOwnProperty.call(state, "activeMatchId")) state.activeMatchId = null;
    if (state.activeMatchId !== null && typeof state.activeMatchId !== "string") {
        throw new Error("INVALID_DUEL_DATA");
    }
    if (!Object.prototype.hasOwnProperty.call(state, "matchRecords")) state.matchRecords = [];
    if (!Array.isArray(state.matchRecords)) throw new Error("INVALID_DUEL_DATA");
    return state;
}

function findMatch(data, matchId) {
    let found = null;
    for (const [userId, account] of Object.entries(data)) {
        const records = account?.duel?.matchRecords;
        if (!Array.isArray(records)) continue;
        for (const match of records) {
            if (match?.matchId !== matchId) continue;
            if (found) throw new Error("DUPLICATE_DUEL_RECORD");
            if (userId !== match.playerAId) throw new Error("DUEL_RECORD_OWNER_MISMATCH");
            found = { ownerId: userId, match };
        }
    }
    return found;
}

function findCreationReplay(data, creatorId, interactionId) {
    const records = data[creatorId]?.duel?.matchRecords;
    return Array.isArray(records)
        ? records.find(match => match?.creationInteractionId === interactionId)
        : null;
}

function assertMatchId(matchId) {
    if (typeof matchId !== "string" || !MATCH_ID_PATTERN.test(matchId)) {
        throw new Error("INVALID_DUEL_MATCH_ID");
    }
}

function assertInteractionId(interactionId) {
    if (typeof interactionId !== "string" || !interactionId) {
        throw new Error("INVALID_DUEL_INTERACTION_ID");
    }
}

function addProcessedInteraction(match, interactionId) {
    match.processedInteractionIds = [
        ...(Array.isArray(match.processedInteractionIds) ? match.processedInteractionIds : []),
        interactionId
    ];
}

function incrementMatchRevision(match) {
    if (!Number.isSafeInteger(match.revision)) throw new Error("INVALID_DUEL_STATE");
    match.revision++;
}

function validDuelGame(game, match) {
    return game &&
        game.playerA?.userId === match.playerAId &&
        game.playerB?.userId === match.playerBId &&
        Array.isArray(game.playerA.hand) &&
        Array.isArray(game.playerB.hand) &&
        Array.isArray(game.dealer) &&
        Array.isArray(game.decks?.playerA) &&
        Array.isArray(game.decks?.playerB) &&
        Array.isArray(game.decks?.dealer) &&
        typeof game.playerA.finished === "boolean" &&
        typeof game.playerB.finished === "boolean" &&
        typeof game.completed === "boolean";
}

function clearMatchMarkers(data, match) {
    const playerA = data[match.playerAId];
    const playerB = data[match.playerBId];
    if (!playerA || !playerB) throw new Error("DUEL_ACCOUNT_MISSING");
    for (const account of [playerA, playerB]) {
        const state = duelState(account);
        if (state.pendingMatchId === match.matchId) state.pendingMatchId = null;
        if (state.activeMatchId === match.matchId) state.activeMatchId = null;
    }
}

function setNoRatingChange(match, ratingA, ratingB) {
    match.preMatchRating = { playerA: ratingA, playerB: ratingB };
    match.postMatchRating = { playerA: ratingA, playerB: ratingB };
    match.ratingChange = { playerA: 0, playerB: 0 };
}

function cancelPendingMatch(data, match, status, reason, now) {
    if (match.status !== "pending" || !["cancelled", "expired"].includes(status)) {
        throw new Error("INVALID_DUEL_TRANSITION");
    }
    const playerA = data[match.playerAId];
    const playerB = data[match.playerBId];
    if (!playerA || !playerB) throw new Error("DUEL_ACCOUNT_MISSING");
    const stateA = duelState(playerA);
    const stateB = duelState(playerB);
    setNoRatingChange(match, stateA.rating, stateB.rating);
    match.status = status;
    match.cancelReason = reason;
    match.completedAt = now;
    incrementMatchRevision(match);
    clearMatchMarkers(data, match);
}

function beginDuelSettlement(data, match, result, now) {
    if (match.status !== "playing") throw new Error("DUEL_NOT_PLAYING");
    if (!result || (result.winner !== "A" && result.winner !== "B" && result.winner !== null)) {
        throw new Error("INVALID_DUEL_RESULT");
    }
    if (!match.game || !Array.isArray(match.game.playerA?.hand) ||
        !Array.isArray(match.game.playerB?.hand) || !Array.isArray(match.game.dealer) ||
        !match.game.playerA.finished || !match.game.playerB.finished) {
        throw new Error("INVALID_DUEL_GAME");
    }

    match.game.completed = true;
    match.game.result = clone(result);
    match.settlementResult = clone(result);
    match.status = "settling";
    match.settlingAt = now;
    incrementMatchRevision(match);
}

function settleMatch(data, match, now) {
    if (match.status !== "settling") throw new Error("DUEL_NOT_SETTLING");
    const result = match.settlementResult;
    if (!result || (result.winner !== "A" && result.winner !== "B" && result.winner !== null)) {
        throw new Error("INVALID_DUEL_RESULT");
    }
    const accountA = data[match.playerAId];
    const accountB = data[match.playerBId];
    if (!accountA || !accountB) throw new Error("DUEL_ACCOUNT_MISSING");
    const stateA = duelState(accountA);
    const stateB = duelState(accountB);
    if (stateA.activeMatchId !== match.matchId || stateB.activeMatchId !== match.matchId) {
        throw new Error("INVALID_DUEL_STATE");
    }
    if (!match.preMatchRating ||
        !Number.isSafeInteger(match.preMatchRating.playerA) ||
        !Number.isSafeInteger(match.preMatchRating.playerB)) {
        throw new Error("INVALID_DUEL_RATING");
    }

    const draw = result.winner === null;
    const ratingChange = calculateDuelRatingChange(
        match.preMatchRating.playerA,
        match.preMatchRating.playerB,
        draw ? "draw" : result.winner
    );
    const nextRatingA = match.preMatchRating.playerA + ratingChange.playerA;
    const nextRatingB = match.preMatchRating.playerB + ratingChange.playerB;
    if (!Number.isSafeInteger(nextRatingA) || !Number.isSafeInteger(nextRatingB)) {
        throw new Error("INVALID_DUEL_RATING");
    }

    if (draw) {
        changeCasinoAccountBalance(accountA, match.bet);
        changeCasinoAccountBalance(accountB, match.bet);
        match.winnerId = null;
        match.loserId = null;
    } else {
        const winnerId = result.winner === "A" ? match.playerAId : match.playerBId;
        const loserId = result.winner === "A" ? match.playerBId : match.playerAId;
        changeCasinoAccountBalance(data[winnerId], match.pot);
        match.winnerId = winnerId;
        match.loserId = loserId;
    }

    stateA.rating = nextRatingA;
    stateB.rating = nextRatingB;
    match.postMatchRating = { playerA: nextRatingA, playerB: nextRatingB };
    match.ratingChange = ratingChange;
    match.draw = draw;
    match.status = "settled";
    match.completedAt = now;
    match.result = { ...summarizeDuelGame(match.game), result };
    delete match.game;
    delete match.settlementResult;
    incrementMatchRevision(match);
    clearMatchMarkers(data, match);
}

function beginRefund(data, match, reason, now) {
    if (!["accepted", "playing"].includes(match.status)) {
        throw new Error("DUEL_NOT_REFUNDABLE");
    }
    if (!Number.isSafeInteger(match.bet) || match.bet < 1) throw new Error("INVALID_DUEL_BET");
    const accountA = data[match.playerAId];
    const accountB = data[match.playerBId];
    if (!accountA || !accountB) throw new Error("DUEL_ACCOUNT_MISSING");
    const stateA = duelState(accountA);
    const stateB = duelState(accountB);
    if (stateA.activeMatchId !== match.matchId || stateB.activeMatchId !== match.matchId) {
        throw new Error("INVALID_DUEL_STATE");
    }

    match.status = "refunding";
    match.refundReason = reason;
    match.refundingAt = now;
    incrementMatchRevision(match);
}

function refundMatch(data, match, now) {
    if (match.status !== "refunding") throw new Error("DUEL_NOT_REFUNDING");
    if (!Number.isSafeInteger(match.bet) || match.bet < 1) throw new Error("INVALID_DUEL_BET");
    const accountA = data[match.playerAId];
    const accountB = data[match.playerBId];
    if (!accountA || !accountB) throw new Error("DUEL_ACCOUNT_MISSING");
    const stateA = duelState(accountA);
    const stateB = duelState(accountB);
    if (stateA.activeMatchId !== match.matchId || stateB.activeMatchId !== match.matchId) {
        throw new Error("INVALID_DUEL_STATE");
    }
    changeCasinoAccountBalance(accountA, match.bet);
    changeCasinoAccountBalance(accountB, match.bet);
    const ratingA = Number.isSafeInteger(match.preMatchRating?.playerA)
        ? match.preMatchRating.playerA
        : stateA.rating;
    const ratingB = Number.isSafeInteger(match.preMatchRating?.playerB)
        ? match.preMatchRating.playerB
        : stateB.rating;
    setNoRatingChange(match, ratingA, ratingB);
    match.postMatchRating = { playerA: stateA.rating, playerB: stateB.rating };
    match.status = "refunded";
    match.completedAt = now;
    const partialGame = match.game?.playerA?.hand && match.game?.playerB?.hand && Array.isArray(match.game.dealer)
        ? summarizeDuelGame(match.game)
        : null;
    match.result = { partialGame, reason: match.refundReason };
    delete match.game;
    incrementMatchRevision(match);
    clearMatchMarkers(data, match);
}

export async function getDuelRatings(playerAId, playerBId) {
    return withCasinoTransaction(data => {
        const accountA = data[playerAId];
        const accountB = data[playerBId];
        return {
            playerA: accountA?.duel?.rating ?? DUEL_INITIAL_RATING,
            playerB: accountB?.duel?.rating ?? DUEL_INITIAL_RATING
        };
    }, { save: false });
}

export async function createDuelMatch({
    matchId,
    interactionId,
    playerAId,
    playerBId,
    bet,
    channelId,
    now
}) {
    assertMatchId(matchId);
    assertInteractionId(interactionId);
    if (typeof playerAId !== "string" || typeof playerBId !== "string" || playerAId === playerBId) {
        throw new Error("INVALID_DUEL_PLAYERS");
    }
    if (!Number.isSafeInteger(bet) || bet < 1 || bet > DUEL_MAXIMUM_BET) {
        throw new Error("INVALID_BET");
    }
    if (typeof channelId !== "string" || !channelId) throw new Error("INVALID_DUEL_CHANNEL");

    return withCasinoTransaction(data => {
        const replay = findCreationReplay(data, playerAId, interactionId);
        if (replay) return { status: replay.status, match: clone(replay), replayed: true, changed: false };
        if (findMatch(data, matchId)) throw new Error("DUPLICATE_DUEL_MATCH_ID");

        const accountA = getOrCreateCasinoAccount(data, playerAId);
        const accountB = getOrCreateCasinoAccount(data, playerBId);
        const stateA = duelState(accountA);
        const stateB = duelState(accountB);
        if (stateA.pendingMatchId || stateA.activeMatchId ||
            stateB.pendingMatchId || stateB.activeMatchId) {
            throw new Error("USER_ALREADY_IN_DUEL");
        }
        if (accountA.balance < bet || accountB.balance < bet) throw new Error("INSUFFICIENT_BALANCE");

        const createdAt = now ?? Date.now();
        const match = {
            matchId,
            creationInteractionId: interactionId,
            playerAId,
            playerBId,
            bet,
            pot: bet * 2,
            status: "pending",
            draw: false,
            winnerId: null,
            loserId: null,
            preMatchRating: { playerA: stateA.rating, playerB: stateB.rating },
            postMatchRating: { playerA: stateA.rating, playerB: stateB.rating },
            ratingChange: { playerA: 0, playerB: 0 },
            createdAt,
            expiresAt: createdAt + DUEL_INVITE_TIMEOUT_MS,
            channelId,
            messageId: null,
            revision: 0,
            messageRevision: -1,
            processedInteractionIds: []
        };
        stateA.pendingMatchId = matchId;
        stateB.pendingMatchId = matchId;
        stateA.matchRecords.push(match);
        return { status: match.status, match: clone(match), replayed: false, changed: true };
    }, { save: result => result.changed });
}

export async function setDuelMessage(matchId, messageId, renderedRevision) {
    assertMatchId(matchId);
    if (typeof messageId !== "string" || !messageId) throw new Error("INVALID_DUEL_MESSAGE");
    if (!Number.isSafeInteger(renderedRevision)) throw new Error("INVALID_DUEL_MESSAGE_REVISION");
    return withCasinoTransaction(data => {
        const found = findMatch(data, matchId);
        if (!found) return { status: "missing", changed: false };
        found.match.messageId = messageId;
        found.match.messageRevision = renderedRevision;
        return { status: "updated", changed: true };
    }, { save: result => result.changed });
}

export async function markDuelMessagePublished(matchId, renderedRevision) {
    assertMatchId(matchId);
    if (!Number.isSafeInteger(renderedRevision)) throw new Error("INVALID_DUEL_MESSAGE_REVISION");
    return withCasinoTransaction(data => {
        const found = findMatch(data, matchId);
        if (!found || !found.match.messageId || found.match.revision !== renderedRevision) {
            return { status: "stale", changed: false };
        }
        if (found.match.messageRevision === renderedRevision) {
            return { status: "published", changed: false };
        }
        found.match.messageRevision = renderedRevision;
        return { status: "published", changed: true };
    }, { save: result => result.changed });
}

export async function getDuelMatch(matchId) {
    assertMatchId(matchId);
    return withCasinoTransaction(data => {
        const found = findMatch(data, matchId);
        return found ? clone(found.match) : null;
    }, { save: false });
}

export async function getOpenDuelMatches() {
    return withCasinoTransaction(data => Object.values(data).flatMap(account =>
        (Array.isArray(account?.duel?.matchRecords) ? account.duel.matchRecords : [])
            .filter(match => [
                "pending",
                "accepted",
                "playing",
                "settling",
                "refunding"
            ].includes(match?.status))
            .map(clone)
    ), { save: false });
}

export async function getDuelMatchesNeedingMessageSync() {
    return withCasinoTransaction(data => Object.values(data).flatMap(account =>
        (Array.isArray(account?.duel?.matchRecords) ? account.duel.matchRecords : [])
            .filter(match => match?.messageId && match.revision !== match.messageRevision)
            .map(clone)
    ), { save: false });
}

export async function resolveDuelInvite(matchId, userId, interactionId, action, now) {
    assertMatchId(matchId);
    assertInteractionId(interactionId);
    if (!["decline", "cancel"].includes(action)) throw new Error("INVALID_DUEL_ACTION");
    return withCasinoTransaction(data => {
        const currentTime = now ?? Date.now();
        const found = findMatch(data, matchId);
        if (!found) return { status: "missing", changed: false };
        const match = found.match;
        if ((action === "decline" && userId !== match.playerBId) ||
            (action === "cancel" && userId !== match.playerAId)) {
            throw new Error("UNAUTHORIZED_DUEL_ACTION");
        }
        if (match.processedInteractionIds?.includes(interactionId)) {
            return { status: "duplicate", match: clone(match), changed: false };
        }
        if (match.status !== "pending") {
            return { status: match.status, match: clone(match), changed: false };
        }
        addProcessedInteraction(match, interactionId);
        if (!Number.isSafeInteger(match.expiresAt) || match.expiresAt <= currentTime) {
            cancelPendingMatch(
                data,
                match,
                "expired",
                Number.isSafeInteger(match.expiresAt) ? "expired" : "invalid-invite-state",
                currentTime
            );
            return { status: "expired", match: clone(match), changed: true };
        }
        cancelPendingMatch(
            data,
            match,
            "cancelled",
            action === "decline" ? "declined" : "requester-cancelled",
            currentTime
        );
        return { status: "cancelled", match: clone(match), changed: true };
    }, { save: result => result.changed });
}

export async function acceptDuelMatch(matchId, userId, interactionId, game, initialStatus, now) {
    assertMatchId(matchId);
    assertInteractionId(interactionId);
    return withCasinoTransaction(data => {
        const currentTime = now ?? Date.now();
        const found = findMatch(data, matchId);
        if (!found) return { status: "missing", changed: false };
        const match = found.match;
        if (userId !== match.playerBId) throw new Error("UNAUTHORIZED_DUEL_ACTION");
        if (match.processedInteractionIds?.includes(interactionId)) {
            return { status: "duplicate", match: clone(match), changed: false };
        }
        if (match.status !== "pending") {
            return { status: match.status, match: clone(match), changed: false };
        }
        addProcessedInteraction(match, interactionId);
        if (!Number.isSafeInteger(match.expiresAt) || match.expiresAt <= currentTime) {
            cancelPendingMatch(
                data,
                match,
                "expired",
                Number.isSafeInteger(match.expiresAt) ? "expired" : "invalid-invite-state",
                currentTime
            );
            return { status: "expired", match: clone(match), changed: true };
        }

        const accountA = data[match.playerAId];
        const accountB = data[match.playerBId];
        if (!accountA || !accountB) throw new Error("DUEL_ACCOUNT_MISSING");
        const stateA = duelState(accountA);
        const stateB = duelState(accountB);
        if (stateA.pendingMatchId !== matchId || stateB.pendingMatchId !== matchId) {
            throw new Error("INVALID_DUEL_STATE");
        }
        if (accountA.balance < match.bet || accountB.balance < match.bet) {
            cancelPendingMatch(data, match, "cancelled", "insufficient-balance", currentTime);
            return { status: "insufficient", match: clone(match), changed: true };
        }
        if (!validDuelGame(game, match) ||
            !["playing", "complete"].includes(initialStatus?.status) ||
            (initialStatus.status === "complete") !== game.completed) {
            throw new Error("INVALID_DUEL_GAME");
        }

        changeCasinoAccountBalance(accountA, -match.bet);
        changeCasinoAccountBalance(accountB, -match.bet);
        stateA.pendingMatchId = null;
        stateB.pendingMatchId = null;
        stateA.activeMatchId = matchId;
        stateB.activeMatchId = matchId;
        match.preMatchRating = { playerA: stateA.rating, playerB: stateB.rating };
        match.acceptedAt = currentTime;
        match.status = "accepted";
        match.game = clone(game);
        match.game.expiresAt = currentTime + DUEL_GAME_TIMEOUT_MS;
        incrementMatchRevision(match);
        return { status: "accepted", match: clone(match), changed: true };
    }, { save: result => result.changed });
}

export async function startAcceptedDuelMatch(matchId, now) {
    assertMatchId(matchId);
    return withCasinoTransaction(data => {
        const currentTime = now ?? Date.now();
        const found = findMatch(data, matchId);
        if (!found) return { status: "missing", match: null, changed: false };
        const match = found.match;
        if (match.status !== "accepted") {
            return { status: match.status, match: clone(match), changed: false };
        }
        if (!validDuelGame(match.game, match) || !Number.isSafeInteger(match.game.expiresAt)) {
            beginRefund(data, match, "invalid-game-state", currentTime);
            return { status: "refunding", match: clone(match), changed: true };
        }
        if (match.game.expiresAt <= currentTime) {
            beginRefund(data, match, "timeout", currentTime);
            return { status: "refunding", match: clone(match), changed: true };
        }

        match.status = "playing";
        match.playedAt = currentTime;
        incrementMatchRevision(match);
        return { status: "playing", match: clone(match), changed: true };
    }, { save: result => result.changed });
}

export async function beginDuelSettlementForCompletedGame(matchId, now) {
    assertMatchId(matchId);
    return withCasinoTransaction(data => {
        const currentTime = now ?? Date.now();
        const found = findMatch(data, matchId);
        if (!found) return { status: "missing", match: null, changed: false };
        const match = found.match;
        if (match.status !== "playing" || !match.game?.completed) {
            return { status: match.status, match: clone(match), changed: false };
        }
        beginDuelSettlement(data, match, match.game.result, currentTime);
        return { status: "settling", match: clone(match), changed: true };
    }, { save: result => result.changed });
}

export async function settleDuelMatch(matchId, now) {
    assertMatchId(matchId);
    return withCasinoTransaction(data => {
        const currentTime = now ?? Date.now();
        const found = findMatch(data, matchId);
        if (!found) return { status: "missing", match: null, changed: false };
        const match = found.match;
        if (match.status !== "settling") {
            return { status: match.status, match: clone(match), changed: false };
        }
        settleMatch(data, match, currentTime);
        return { status: "settled", match: clone(match), changed: true };
    }, { save: result => result.changed });
}

export async function applyDuelAction(matchId, userId, interactionId, update, now) {
    assertMatchId(matchId);
    assertInteractionId(interactionId);
    if (typeof update !== "function") throw new Error("INVALID_DUEL_UPDATE");
    return withCasinoTransaction(data => {
        const currentTime = now ?? Date.now();
        const found = findMatch(data, matchId);
        if (!found) return { status: "missing", changed: false };
        const match = found.match;
        if (match.playerAId !== userId && match.playerBId !== userId) {
            throw new Error("UNAUTHORIZED_DUEL_ACTION");
        }
        if (match.processedInteractionIds?.includes(interactionId)) {
            return { status: "duplicate", match: clone(match), changed: false };
        }
        if (match.status !== "playing") {
            return { status: match.status, match: clone(match), changed: false };
        }
        addProcessedInteraction(match, interactionId);
        if (!match.game || !Number.isSafeInteger(match.game.expiresAt)) {
            beginRefund(data, match, "invalid-game-state", currentTime);
            return { status: "refunding", match: clone(match), changed: true };
        }
        if (match.game.expiresAt <= currentTime) {
            beginRefund(data, match, "timeout", currentTime);
            return { status: "refunding", match: clone(match), changed: true };
        }

        const outcome = update(match.game);
        if (outcome?.status === "complete") {
            beginDuelSettlement(data, match, outcome.result, currentTime);
            return { status: "settling", match: clone(match), changed: true };
        }
        if (outcome?.status !== "playing") throw new Error("INVALID_DUEL_GAME_STATE");
        match.game.expiresAt = currentTime + DUEL_GAME_TIMEOUT_MS;
        incrementMatchRevision(match);
        return { status: "playing", match: clone(match), changed: true };
    }, { save: result => result.changed });
}

export async function expireDuelMatches(now) {
    const work = await withCasinoTransaction(data => {
        const currentTime = now ?? Date.now();
        const pending = [];
        let changed = false;
        for (const account of Object.values(data)) {
            const records = account?.duel?.matchRecords;
            if (!Array.isArray(records)) continue;
            for (const match of records) {
                if (match?.status === "pending" &&
                    (!Number.isSafeInteger(match.expiresAt) || match.expiresAt <= currentTime)) {
                    cancelPendingMatch(
                        data,
                        match,
                        "expired",
                        Number.isSafeInteger(match.expiresAt) ? "expired" : "invalid-invite-state",
                        currentTime
                    );
                    pending.push({ matchId: match.matchId, status: match.status });
                    changed = true;
                } else if (["accepted", "playing"].includes(match?.status) &&
                    (!Number.isSafeInteger(match.game?.expiresAt) || match.game.expiresAt <= currentTime)) {
                    beginRefund(
                        data,
                        match,
                        Number.isSafeInteger(match.game?.expiresAt) ? "timeout" : "invalid-game-state",
                        currentTime
                    );
                    pending.push({ matchId: match.matchId, status: match.status });
                    changed = true;
                } else if (match?.status === "settling" || match?.status === "refunding") {
                    pending.push({ matchId: match.matchId, status: match.status });
                }
            }
        }
        return { pending, changed };
    }, { save: result => result.changed });

    const finalized = [];
    for (const item of work.pending) {
        if (item.status === "settling") {
            const result = await settleDuelMatch(item.matchId, now);
            if (result.match) finalized.push(result.match);
        } else if (item.status === "refunding") {
            const result = await completeDuelRefund(item.matchId, now);
            if (result.match) finalized.push(result.match);
        } else {
            const match = await getDuelMatch(item.matchId);
            if (match) finalized.push(match);
        }
    }
    return finalized;
}

export async function cancelDuelMatchForRecovery(matchId, reason, now) {
    assertMatchId(matchId);
    if (typeof reason !== "string" || !reason) throw new Error("INVALID_DUEL_CANCEL_REASON");
    return withCasinoTransaction(data => {
        const currentTime = now ?? Date.now();
        const found = findMatch(data, matchId);
        if (!found || found.match.status !== "pending") return { status: "missing", match: null, changed: false };
        cancelPendingMatch(data, found.match, "cancelled", reason, currentTime);
        return { status: "cancelled", match: clone(found.match), changed: true };
    }, { save: result => result.changed });
}

export async function beginDuelRefundForRecovery(matchId, reason, now) {
    assertMatchId(matchId);
    if (typeof reason !== "string" || !reason) throw new Error("INVALID_DUEL_REFUND_REASON");
    return withCasinoTransaction(data => {
        const currentTime = now ?? Date.now();
        const found = findMatch(data, matchId);
        if (!found || !["accepted", "playing"].includes(found.match.status)) {
            return { status: found?.match.status ?? "missing", match: found ? clone(found.match) : null, changed: false };
        }
        beginRefund(data, found.match, reason, currentTime);
        return { status: "refunding", match: clone(found.match), changed: true };
    }, { save: result => result.changed });
}

export async function completeDuelRefund(matchId, now) {
    assertMatchId(matchId);
    return withCasinoTransaction(data => {
        const currentTime = now ?? Date.now();
        const found = findMatch(data, matchId);
        if (!found) return { status: "missing", match: null, changed: false };
        if (found.match.status !== "refunding") {
            return { status: found.match.status, match: clone(found.match), changed: false };
        }
        refundMatch(data, found.match, currentTime);
        return { status: "refunded", match: clone(found.match), changed: true };
    }, { save: result => result.changed });
}

export async function refundDuelMatchForRecovery(matchId, reason, now) {
    const begun = await beginDuelRefundForRecovery(matchId, reason, now);
    if (begun.status !== "refunding") return begun;
    return completeDuelRefund(matchId, now);
}
