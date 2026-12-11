import fs from "node:fs";
import { randomInt, randomUUID, createHash } from "node:crypto";
import { dataPath } from "./dataPaths.js";
import { drawSlotSymbol, getSlotPayout } from "./casinoGames.js";
import { withDataFileLock } from "./fileLock.js";
import { parseLosslessJson, stringifyLosslessJson } from "./losslessJson.js";

const INITIAL_BALANCE = 1000;
const CASINO_FILE = "casino.json";
const MAXIMUM_TERMINAL_BET = 50_000_000;
const MAX_SAVED_TERMINAL_REQUESTS = 256;
const TERMINAL_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SAVED_BLACKJACK_GAMES = 256;
const MAX_SAVED_PAY_TRANSACTIONS = 1000;
const MAX_SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_INTEGER = BigInt(Number.MIN_SAFE_INTEGER);

function loadCasinoData() {
    const file = dataPath(CASINO_FILE);
    let storedData = {};
    if (fs.existsSync(file)) {
        try {
            storedData = parseLosslessJson(fs.readFileSync(file, "utf8"));
        } catch (error) {
            throw new Error(`Casinoデータを読み込めません: ${error.message}`);
        }
    }
    if (!storedData || typeof storedData !== "object" || Array.isArray(storedData)) {
        throw new Error("Casinoデータの形式が不正です。");
    }
    const casinoData = {};

    for (const [key, value] of Object.entries(storedData)) {
        if (isAccount(value)) {
            mergeAccount(casinoData, key, withPeriods(value));
            continue;
        }

        if (!value || typeof value !== "object") continue;
        for (const [userId, account] of Object.entries(value)) {
            if (isAccount(account)) mergeAccount(casinoData, userId, withPeriods(account));
        }
    }

    return casinoData;
}

function saveCasinoData(data) {
    const file = dataPath(CASINO_FILE);
    const temporaryFile = `${file}.${process.pid}.${randomInt(0x100000000).toString(16)}.tmp`;
    try {
        fs.writeFileSync(temporaryFile, stringifyLosslessJson(data, 2), "utf8");
        fs.renameSync(temporaryFile, file);
    } catch (error) {
        if (fs.existsSync(temporaryFile)) {
            try {
                fs.unlinkSync(temporaryFile);
            } catch (cleanupError) {
                console.error(`一時Casinoファイルを削除できません: ${cleanupError.message}`);
            }
        }
        throw error;
    }
}

function isAccount(value) {
    return value && typeof value === "object" &&
        (typeof value.balance === "bigint" || Number.isFinite(value.balance));
}

function isFiniteInteger(value) {
    return typeof value === "bigint" || Number.isSafeInteger(value);
}

function isFiniteValue(value) {
    return typeof value === "bigint" || Number.isFinite(value);
}

function toBigIntExact(value) {
    if (typeof value === "bigint") return value;
    if (Number.isSafeInteger(value)) return BigInt(value);
    throw new Error("INVALID_BALANCE_CHANGE");
}

function normalizeInteger(value) {
    if (value <= MAX_SAFE_INTEGER && value >= MIN_SAFE_INTEGER) return Number(value);
    return value;
}

function addExactIntegers(left, right) {
    return normalizeInteger(toBigIntExact(left) + toBigIntExact(right));
}

function withPeriods(account) {
    const periods = account.periods || {};
    return {
        ...account,
        periods: {
            today: isFiniteValue(periods.today) ? periods.today : 0,
            weekly: isFiniteValue(periods.weekly) ? periods.weekly : 0,
            monthly: isFiniteValue(periods.monthly) ? periods.monthly : 0,
            total: isFiniteValue(periods.total) ? periods.total : account.balance,
        },
    };
}

function createAccount() {
    return withPeriods({ balance: INITIAL_BALANCE });
}

function changeBalance(account, amount) {
    account.balance = addExactIntegers(account.balance, amount);
    for (const period of ["today", "weekly", "monthly", "total"]) {
        account.periods[period] = addExactIntegers(account.periods[period], amount);
    }
}

function validateBalanceChange(account, amount) {
    const delta = toBigIntExact(amount);
    const balance = toBigIntExact(account.balance) + delta;
    const total = toBigIntExact(account.periods.total) + delta;
    if (balance < 0n || total < 0n) {
        throw new Error("INVALID_BALANCE_CHANGE");
    }
    return normalizeInteger(balance);
}

function terminalRequestHash({ game, bet, choice }) {
    return createHash("sha256")
        .update(JSON.stringify({ game, bet, choice: game === "coinflip" ? choice : null }))
        .digest("hex");
}

async function withCasinoData(action, { save = true } = {}) {
    return withDataFileLock("casino", async () => {
        const data = loadCasinoData();
        const result = await action(data);
        if (typeof save === "function" ? save(result) : save) saveCasinoData(data);
        return result;
    });
}

export async function withCasinoTransaction(action, options) {
    return withCasinoData(action, options);
}

export function getOrCreateCasinoAccount(data, userId) {
    if (!data[userId]) data[userId] = createAccount();
    return data[userId];
}

export function changeCasinoAccountBalance(account, amount) {
    validateBalanceChange(account, amount);
    changeBalance(account, amount);
}

function findPayTransaction(account, transactionId) {
    return (Array.isArray(account?.payTransactions) ? account.payTransactions : [])
        .find(transaction => transaction?.transactionId === transactionId);
}

function savePayTransaction(account, transaction) {
    const transactions = Array.isArray(account.payTransactions) ? account.payTransactions : [];
    account.payTransactions = [...transactions, transaction].slice(-MAX_SAVED_PAY_TRANSACTIONS);
}

function transferBalanceAfter(account, amount) {
    const balance = toBigIntExact(account.balance) + toBigIntExact(amount);
    const total = toBigIntExact(account.periods.total) + toBigIntExact(amount);
    if (balance < 0n || total < 0n) {
        return null;
    }
    return { balance: normalizeInteger(balance), total: normalizeInteger(total) };
}

export async function createPayConfirmation({
    senderId,
    recipientId,
    amount,
    commandInteractionId,
    guildId,
    channelId,
    now = Date.now(),
    expiresAt = now + 60_000
}) {
    if (!/^\d{17,20}$/.test(String(senderId)) ||
        !/^\d{17,20}$/.test(String(recipientId)) ||
        senderId === recipientId ||
        !isFiniteInteger(amount) || toBigIntExact(amount) < 1n ||
        !Number.isSafeInteger(now) || !Number.isSafeInteger(expiresAt) || expiresAt <= now) {
        throw new Error("INVALID_PAY_REQUEST");
    }

    return withCasinoData(data => {
        const account = data[senderId] || createAccount();
        const transactions = Array.isArray(account.payTransactions) ? account.payTransactions : [];
        const pending = transactions.find(transaction => transaction?.status === "pending");
        if (pending && pending.expiresAt > now) {
            return { persist: false, result: { status: "pending", transaction: pending } };
        }
        const exactAmount = toBigIntExact(amount);
        if (toBigIntExact(account.balance) < exactAmount) {
            return {
                persist: false,
                result: { status: "insufficient-balance", balance: account.balance }
            };
        }

        if (pending) {
            pending.status = "expired";
            pending.expiredAt = now;
        }
        const transaction = {
            transactionId: randomUUID(),
            senderId,
            recipientId,
            amount: exactAmount,
            createdAt: now,
            expiresAt,
            commandInteractionId,
            guildId,
            channelId,
            confirmationInteractionId: null,
            status: "pending"
        };
        savePayTransaction(account, transaction);
        data[senderId] = account;
        return {
            persist: true,
            result: {
                status: "pending",
                transaction,
                balance: account.balance
            }
        };
    }, { save: outcome => outcome.persist }).then(outcome => outcome.result);
}

export async function completePayConfirmation(transactionId, senderId, interactionId, now = Date.now()) {
    return withCasinoData(data => {
        const account = data[senderId];
        const transaction = findPayTransaction(account, transactionId);
        if (!transaction) return { persist: false, result: { status: "unauthorized" } };
        if (transaction.status !== "pending") {
            return { persist: false, result: { status: "already-processed", transaction } };
        }
        if (transaction.expiresAt <= now) {
            transaction.status = "expired";
            transaction.expiredAt = now;
            transaction.confirmationInteractionId = interactionId;
            return { persist: true, result: { status: "expired", transaction } };
        }

        transaction.status = "processing";
        transaction.confirmationInteractionId = interactionId;
        const sender = data[senderId];
        const amount = toBigIntExact(transaction.amount);
        if (!sender || toBigIntExact(sender.balance) < amount) {
            transaction.status = "failed";
            transaction.failedAt = now;
            transaction.failureReason = "insufficient-balance";
            return {
                persist: true,
                result: {
                    status: "insufficient-balance",
                    transaction,
                    balance: sender?.balance ?? 0
                }
            };
        }
        if (senderId === transaction.recipientId) {
            throw new Error("INVALID_PAY_TRANSACTION");
        }

        const recipient = data[transaction.recipientId] || createAccount();
        const senderAfter = transferBalanceAfter(sender, -amount);
        const recipientAfter = transferBalanceAfter(recipient, amount);
        if (!senderAfter || !recipientAfter) {
            transaction.status = "failed";
            transaction.failedAt = now;
            transaction.failureReason = "balance-limit";
            return {
                persist: true,
                result: {
                    status: "failed",
                    transaction,
                    balance: sender.balance,
                    failureReason: transaction.failureReason
                }
            };
        }

        sender.balance = senderAfter.balance;
        sender.periods.total = senderAfter.total;
        recipient.balance = recipientAfter.balance;
        recipient.periods.total = recipientAfter.total;
        transaction.status = "completed";
        transaction.completedAt = now;
        transaction.senderBalance = sender.balance;
        transaction.recipientBalance = recipient.balance;
        data[senderId] = sender;
        data[transaction.recipientId] = recipient;
        return {
            persist: true,
            result: {
                status: "completed",
                transaction,
                senderBalance: sender.balance,
                recipientBalance: recipient.balance
            }
        };
    }, { save: outcome => outcome.persist }).then(outcome => outcome.result);
}

export async function cancelPayConfirmation(transactionId, senderId, interactionId, now = Date.now()) {
    return withCasinoData(data => {
        const transaction = findPayTransaction(data[senderId], transactionId);
        if (!transaction) return { persist: false, result: { status: "unauthorized" } };
        if (transaction.status !== "pending") {
            return { persist: false, result: { status: "already-processed", transaction } };
        }

        transaction.cancelInteractionId = interactionId;
        if (transaction.expiresAt <= now) {
            transaction.status = "expired";
            transaction.expiredAt = now;
            return { persist: true, result: { status: "expired", transaction } };
        }

        transaction.status = "cancelled";
        transaction.cancelledAt = now;
        return { persist: true, result: { status: "cancelled", transaction } };
    }, { save: outcome => outcome.persist }).then(outcome => outcome.result);
}

function mergeAccount(data, userId, account) {
    const current = data[userId];
    if (!current || account.balance > current.balance) {
        data[userId] = { ...account };
    } else if (account.lastDaily && (!current.lastDaily || account.lastDaily > current.lastDaily)) {
        current.lastDaily = account.lastDaily;
    }
}

export async function getAccount(_guildId, userId) {
    return withDataFileLock("casino", () => {
        const data = loadCasinoData();
        if (!data[userId]) {
            data[userId] = createAccount();
            saveCasinoData(data);
        }
        return data[userId];
    });
}

export async function getBalance(guildId, userId) {
    return (await getAccount(guildId, userId)).balance;
}

export async function placeBet(_guildId, userId, amount) {
    return withCasinoData(data => {
        const account = data[userId] || createAccount();
        if (!Number.isSafeInteger(amount) || amount < 0 || account.balance < amount) return false;
        validateBalanceChange(account, -amount);
        changeBalance(account, -amount);
        data[userId] = account;
        return true;
    });
}

export async function addCoins(_guildId, userId, amount) {
    return withCasinoData(data => {
        const account = data[userId] || createAccount();
        validateBalanceChange(account, amount);
        changeBalance(account, amount);
        data[userId] = account;
        return account.balance;
    });
}

export async function runCasinoGame(_guildId, userId, play) {
    return withCasinoData(data => {
        const account = data[userId] || createAccount();
        const outcome = play(account.balance);
        if (!outcome || !Object.prototype.hasOwnProperty.call(outcome, "delta")) {
            throw new Error("INVALID_GAME_OUTCOME");
        }
        validateBalanceChange(account, outcome.delta);
        changeBalance(account, outcome.delta);
        data[userId] = account;
        return { ...outcome.result, balance: account.balance };
    });
}

export async function reserveBlackjackGame(userId, bet, game) {
    if (!Number.isSafeInteger(bet) || bet < 1 || bet > MAXIMUM_TERMINAL_BET) {
        throw new Error("INVALID_BET");
    }
    return withCasinoData(data => {
        const account = data[userId] || createAccount();
        if (account.balance < bet) throw new Error("INSUFFICIENT_BALANCE");
        const games = Array.isArray(account.blackjackGames) ? account.blackjackGames : [];
        if (games.some(saved => saved.gameId === game.gameId)) throw new Error("DUPLICATE_GAME_ID");
        changeBalance(account, -bet);
        account.blackjackGames = [...games, { ...game, bet, status: "active", processedInteractions: [] }];
        data[userId] = account;
        return account.balance;
    });
}

export async function updateBlackjackGame(userId, gameId, interactionId, update) {
    return withCasinoData(data => {
        const account = data[userId] || createAccount();
        const games = Array.isArray(account.blackjackGames) ? account.blackjackGames : [];
        const index = games.findIndex(game => game.gameId === gameId);
        if (index < 0) return { status: "missing" };
        const current = games[index];
        if (current.processedInteractions?.includes(interactionId)) {
            return { status: "duplicate", game: current, balance: account.balance };
        }

        const next = JSON.parse(JSON.stringify(current));
        const outcome = update(next);
        if (outcome?.status === "settled" || outcome?.status === "refunded") {
            if (!Number.isSafeInteger(outcome.payout) || outcome.payout < 0) {
                throw new Error("INVALID_BLACKJACK_SETTLEMENT");
            }
            if (outcome.payout > Math.floor(current.bet * 2.5) ||
                (outcome.status === "refunded" && outcome.payout !== current.bet)) {
                throw new Error("INVALID_BLACKJACK_PAYOUT");
            }
            validateBalanceChange(account, outcome.payout);
            changeBalance(account, outcome.payout);
            games.splice(index, 1);
            account.blackjackGames = games;
            account.completedBlackjackGames = [
                ...(Array.isArray(account.completedBlackjackGames) ? account.completedBlackjackGames : []),
                {
                    gameId,
                    status: outcome.status,
                    payout: outcome.payout,
                    result: outcome.result,
                    completedAt: Date.now()
                }
            ].slice(-MAX_SAVED_BLACKJACK_GAMES);
            data[userId] = account;
            return { ...outcome, game: next, balance: account.balance };
        }
        if (!outcome || outcome.status !== "active") {
            return { ...outcome, game: current, balance: account.balance };
        }
        next.processedInteractions = [...(next.processedInteractions || []), interactionId].slice(-128);
        games[index] = next;
        account.blackjackGames = games;
        data[userId] = account;
        return { status: "active", game: next, balance: account.balance };
    });
}

export async function finishBlackjackGame(userId, gameId, { payout, status, result }) {
    if (!Number.isSafeInteger(payout) || payout < 0 || !["settled", "refunded"].includes(status)) {
        throw new Error("INVALID_BLACKJACK_SETTLEMENT");
    }
    return withCasinoData(data => {
        const account = data[userId] || createAccount();
        const games = Array.isArray(account.blackjackGames) ? account.blackjackGames : [];
        const index = games.findIndex(game => game.gameId === gameId);
        if (index < 0) {
            const completed = (Array.isArray(account.completedBlackjackGames) ? account.completedBlackjackGames : [])
                .find(game => game.gameId === gameId);
            return { status: "duplicate", balance: account.balance, completed };
        }

        const game = games[index];
        if (payout > Math.floor(game.bet * 2.5) ||
            (status === "refunded" && payout !== game.bet)) {
            throw new Error("INVALID_BLACKJACK_PAYOUT");
        }
        validateBalanceChange(account, payout);
        changeBalance(account, payout);
        games.splice(index, 1);
        account.blackjackGames = games;
        account.completedBlackjackGames = [
            ...(Array.isArray(account.completedBlackjackGames) ? account.completedBlackjackGames : []),
            { gameId, status, payout, result, completedAt: Date.now() }
        ].slice(-MAX_SAVED_BLACKJACK_GAMES);
        data[userId] = account;
        return { status, game, balance: account.balance, payout, result };
    });
}

export async function refundExpiredBlackjackGames(now = Date.now()) {
    return withCasinoData(data => {
        const refunded = [];
        for (const [userId, account] of Object.entries(data)) {
            const games = Array.isArray(account.blackjackGames) ? account.blackjackGames : [];
            const active = [];
            for (const game of games) {
                if (!game || !Number.isSafeInteger(game.bet) || game.bet < 1 ||
                    !Number.isSafeInteger(game.expiresAt)) {
                    throw new Error(`Invalid persisted blackjack game for user ${userId}.`);
                }
                if (game.expiresAt > now) {
                    active.push(game);
                    continue;
                }
                validateBalanceChange(account, game.bet);
                changeBalance(account, game.bet);
                account.completedBlackjackGames = [
                    ...(Array.isArray(account.completedBlackjackGames) ? account.completedBlackjackGames : []),
                    { gameId: game.gameId, status: "refunded", payout: game.bet, result: "timeout", completedAt: now }
                ].slice(-MAX_SAVED_BLACKJACK_GAMES);
                refunded.push({ userId, game });
            }
            account.blackjackGames = active;
        }
        return refunded;
    }, { save: refunded => refunded.length > 0 });
}

export async function getPendingBlackjackGames() {
    return withCasinoData(data => Object.entries(data).flatMap(([userId, account]) =>
        (Array.isArray(account.blackjackGames) ? account.blackjackGames : [])
            .map(game => ({ userId, ...JSON.parse(JSON.stringify(game)) }))
    ), { save: false });
}

export async function getTerminalGameResult(userId, { game, bet, choice, requestId }) {
    if (!/^\d{17,20}$/.test(String(userId))) throw new Error("INVALID_USER_ID");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
        throw new Error("INVALID_REQUEST_ID");
    }
    const requestHash = terminalRequestHash({ game, bet, choice });
    return withCasinoData(data => {
        const account = data[userId];
        if (!account || !Array.isArray(account.terminalRequests)) return null;
        const previous = account.terminalRequests.find(request =>
            request && request.requestId === requestId &&
            Number.isFinite(request.createdAt) &&
            request.createdAt > Date.now() - TERMINAL_REQUEST_TTL_MS &&
            request.result &&
            typeof request.result === "object"
        );
        if (!previous) return null;
        if (previous.requestHash !== requestHash) throw new Error("IDEMPOTENCY_CONFLICT");
        return { ...previous.result, balance: account.balance, replayed: true };
    }, { save: false });
}

export async function playTerminalCasinoGame(userId, { game, bet, choice, requestId }) {
    if (!/^\d{17,20}$/.test(String(userId))) throw new Error("INVALID_USER_ID");
    if (!Number.isSafeInteger(bet) || bet < 1 || bet > MAXIMUM_TERMINAL_BET) {
        throw new Error("INVALID_BET");
    }
    if (game !== "coinflip" && game !== "slot") throw new Error("INVALID_GAME");
    if (game === "coinflip" && choice !== "heads" && choice !== "tails") {
        throw new Error("INVALID_CHOICE");
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
        throw new Error("INVALID_REQUEST_ID");
    }

    const requestHash = terminalRequestHash({ game, bet, choice });
    return withCasinoData(data => {
        const account = data[userId] || createAccount();
        const now = Date.now();
        const savedRequests = Array.isArray(account.terminalRequests)
            ? account.terminalRequests.filter(request =>
                request &&
                typeof request === "object" &&
                Number.isFinite(request.createdAt) &&
                request.createdAt > now - TERMINAL_REQUEST_TTL_MS &&
                typeof request.requestId === "string" &&
                typeof request.requestHash === "string" &&
                request.result &&
                typeof request.result === "object"
            )
            : [];
        const previousRequest = savedRequests.find(request => request.requestId === requestId);
        if (previousRequest) {
            if (previousRequest.requestHash !== requestHash) throw new Error("IDEMPOTENCY_CONFLICT");
            account.terminalRequests = savedRequests;
            data[userId] = account;
            return { ...previousRequest.result, balance: account.balance, replayed: true };
        }
        if (toBigIntExact(account.balance) < BigInt(bet)) {
            throw new Error("INSUFFICIENT_BALANCE");
        }

        let result;
        let payout;
        if (game === "coinflip") {
            const outcome = randomInt(2) === 0 ? "heads" : "tails";
            payout = outcome === choice ? bet * 2 : 0;
            result = { game, bet, choice, outcome, payout };
        } else {
            const symbols = [drawSlotSymbol(), drawSlotSymbol(), drawSlotSymbol()];
            const slotPayout = getSlotPayout(symbols, bet);
            payout = slotPayout.amount;
            result = {
                game,
                bet,
                symbols,
                payout,
                multiplier: slotPayout.multiplier,
                label: slotPayout.label
            };
        }

        const delta = payout - bet;
        validateBalanceChange(account, delta);
        changeBalance(account, delta);
        account.terminalRequests = [
            ...savedRequests,
            {
                requestId,
                requestHash,
                createdAt: now,
                result: { ...result, balance: account.balance }
            }
        ].slice(-MAX_SAVED_TERMINAL_REQUESTS);
        data[userId] = account;
        return { ...result, balance: account.balance, replayed: false };
    });
}

export async function claimDaily(_guildId, userId, today) {
    return withCasinoData(data => {
        const account = data[userId] || createAccount();
        if (account.lastDaily === today) return null;
        validateBalanceChange(account, 1000);
        changeBalance(account, 1000);
        account.lastDaily = today;
        data[userId] = account;
        return account.balance;
    });
}

export async function rolloverCasinoDaily() {
    return withCasinoData(data => {
        for (const account of Object.values(data)) {
            account.periods.weekly = addExactIntegers(account.periods.weekly, account.periods.today);
            account.periods.monthly = addExactIntegers(account.periods.monthly, account.periods.today);
            account.periods.today = 0;
        }
    });
}

export async function resetCasinoWeekly() {
    return resetPeriod("weekly");
}

export async function resetCasinoMonthly() {
    return resetPeriod("monthly");
}

async function resetPeriod(period) {
    return withCasinoData(data => {
        for (const account of Object.values(data)) account.periods[period] = 0;
    });
}

export function getInitialBalance() {
    return INITIAL_BALANCE;
}
