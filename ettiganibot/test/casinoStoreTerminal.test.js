import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { afterEach, test } from "node:test";

const temporaryDirectories = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test("Terminal settlement updates shared balance once and persists idempotency", async () => {
    const directory = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".casino-test-"));
    temporaryDirectories.push(directory);
    const sourceDirectory = path.join(directory, "src");
    const dataDirectory = path.join(directory, "data");
    fs.mkdirSync(sourceDirectory);
    fs.mkdirSync(dataDirectory);

    for (const fileName of ["dataPaths.js", "casinoGames.js", "fileLock.js", "losslessJson.js", "casinoStore.js"]) {
        fs.copyFileSync(
            fileURLToPath(new URL(`../src/${fileName}`, import.meta.url)),
            path.join(sourceDirectory, fileName)
        );
    }
    fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({ type: "module" }));

    const storeUrl = pathToFileURL(path.join(sourceDirectory, "casinoStore.js")).toString();
    const {
        finishBlackjackGame,
        getBalance,
        getTerminalGameResult,
        playTerminalCasinoGame,
        refundExpiredBlackjackGames,
        reserveBlackjackGame,
        runCasinoGame,
        updateBlackjackGame
    } = await import(storeUrl);
    const userId = "123456789012345678";
    const request = {
        game: "coinflip",
        bet: 100,
        choice: "heads",
        requestId: "10e2a04a-62b9-4c64-bb89-820f1d9c0123"
    };

    assert.equal(await getBalance(null, userId), 1000);
    const first = await playTerminalCasinoGame(userId, request);
    const balanceAfterFirst = await getBalance(null, userId);
    assert.equal(first.balance, balanceAfterFirst);
    assert.ok([900, 1100].includes(balanceAfterFirst));

    const replay = await getTerminalGameResult(userId, request);
    assert.equal(replay.replayed, true);
    assert.equal(replay.outcome, first.outcome);
    assert.equal(await getBalance(null, userId), balanceAfterFirst);

    const blackjackGame = {
        gameId: "test-blackjack",
        userId,
        bet: 50,
        deck: [],
        player: [],
        dealer: [],
        expiresAt: Date.now() + 60_000
    };
    await reserveBlackjackGame(userId, 50, blackjackGame);
    const firstAction = await updateBlackjackGame(userId, blackjackGame.gameId, "interaction-1", game => {
        game.turn = 1;
        return { status: "active" };
    });
    assert.equal(firstAction.status, "active");
    const duplicateAction = await updateBlackjackGame(userId, blackjackGame.gameId, "interaction-1", game => {
        game.turn++;
        return { status: "active" };
    });
    assert.equal(duplicateAction.status, "duplicate");
    assert.equal(duplicateAction.game.turn, 1);
    const blackjackResult = await updateBlackjackGame(userId, blackjackGame.gameId, "interaction-2", () => ({
        status: "settled",
        payout: 100,
        result: "win"
    }));
    assert.equal(blackjackResult.status, "settled");
    const duplicateSettlement = await finishBlackjackGame(userId, blackjackGame.gameId, {
        payout: 100,
        status: "settled",
        result: "duplicate"
    });
    assert.equal(duplicateSettlement.status, "duplicate");
    assert.equal(await getBalance(null, userId), balanceAfterFirst + 50);

    const timeoutGame = {
        ...blackjackGame,
        gameId: "test-blackjack-timeout",
        expiresAt: Date.now() + 1
    };
    await reserveBlackjackGame("223456789012345678", 50, timeoutGame);
    const refunded = await refundExpiredBlackjackGames(Date.now() + 2);
    assert.equal(refunded.some(item => item.game.gameId === timeoutGame.gameId), true);
    assert.equal(await getBalance(null, "223456789012345678"), 1000);

    await assert.rejects(
        playTerminalCasinoGame(userId, { ...request, bet: 200 }),
        { message: "IDEMPOTENCY_CONFLICT" }
    );
    await assert.rejects(
        playTerminalCasinoGame(userId, { ...request, requestId: "20e2a04a-62b9-4c64-bb89-820f1d9c0123", bet: 2000 }),
        { message: "INSUFFICIENT_BALANCE" }
    );
    await assert.rejects(
        runCasinoGame(null, userId, () => {
            throw new Error("game failed");
        }),
        { message: "game failed" }
    );
    assert.equal(await getBalance(null, userId), balanceAfterFirst + 50);
    assert.equal(
        fs.readdirSync(dataDirectory).some(fileName => fileName.endsWith(".tmp")),
        false
    );
});

test("Casino balance updates serialize across independent Node processes", async () => {
    const directory = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".casino-workers-"));
    temporaryDirectories.push(directory);
    const sourceDirectory = path.join(directory, "src");
    fs.mkdirSync(sourceDirectory);
    for (const fileName of ["dataPaths.js", "casinoGames.js", "fileLock.js", "losslessJson.js", "casinoStore.js"]) {
        fs.copyFileSync(
            fileURLToPath(new URL(`../src/${fileName}`, import.meta.url)),
            path.join(sourceDirectory, fileName)
        );
    }
    fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({ type: "module" }));
    const storeUrl = pathToFileURL(path.join(sourceDirectory, "casinoStore.js")).toString();
    const userId = "123456789012345678";
    const workers = Array.from({ length: 12 }, () => new Promise((resolve, reject) => {
        const code = `import { addCoins } from ${JSON.stringify(storeUrl)}; await addCoins(null, ${JSON.stringify(userId)}, 1);`;
        const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "ignore" });
        child.once("error", reject);
        child.once("exit", code => code === 0 ? resolve() : reject(new Error(`Worker exited ${code}`)));
    }));
    await Promise.all(workers);
    const { getBalance } = await import(storeUrl);
    assert.equal(await getBalance(null, userId), 1012);
});
