import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

const CLIENT_VERSION = "1.2.0";

const COLORS = {
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    red: "\x1b[31m",
    green: "\x1b[32m",
    yellow: "\x1b[33m",
    cyan: "\x1b[36m",
    white: "\x1b[37m",
    gray: "\x1b[90m"
};

class ApiError extends Error {
    constructor(status, code) {
        super(code || `HTTP ${status}`);
        this.status = status;
        this.code = code;
    }
}

// ============================================================
// SECURITY / NETWORK
// ============================================================

function getApiBase() {
    const raw = process.env.ETTIGANI_TERMINAL_API_URL || "https://ettiganibot-dashboard.com";
    const base = new URL(raw);

    if (
        (base.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(base.hostname)) ||
        base.username ||
        base.password ||
        base.search ||
        base.hash ||
        base.pathname !== "/"
    ) {
        throw new Error("ETTIGANI_TERMINAL_API_URLはHTTPSのサイトURLだけを指定してください。");
    }

    return base;
}

function endpoint(base, path) {
    return new URL(`/api/terminal${path}`, base);
}

async function openBrowser(url) {
    if (process.platform !== "win32") {
        console.log(`このURLをブラウザーで開いてください:\n${url}`);
        return;
    }

    const opener = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], {
        stdio: "ignore",
        windowsHide: true
    });

    opener.on("error", () => {
        console.log(`ブラウザーで開けない場合は、このURLを開いてください:\n${url}`);
    });
    opener.unref();
}

async function startLocalCallbackServer() {
    const server = createServer((req, res) => {
        if (!["127.0.0.1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) {
            res.writeHead(403).end("Loopback access only.");
            return;
        }

        const callback = new URL(req.url, "http://127.0.0.1");
        if (callback.pathname !== "/callback") {
            res.writeHead(404).end("Not found.");
            return;
        }

        server.emit("terminal-callback", callback, res);
    });

    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });

    const address = server.address();
    return {
        server,
        redirectUri: `http://127.0.0.1:${address.port}/callback`
    };
}

async function waitForOAuthCallback(server, expectedState) {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(
            () => finish(new Error("Discord認証が時間切れになりました。")),
            3 * 60 * 1000
        );

        const onCallback = (callback, response) => {
            if (callback.searchParams.get("state") !== expectedState) {
                response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" })
                    .end("OAuth state mismatch.");
                return;
            }

            const error = callback.searchParams.get("error");
            const code = callback.searchParams.get("code");

            if (error || !code) {
                response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" })
                    .end("Discord認証に失敗しました。このウィンドウを閉じてTerminalへ戻ってください。");
                finish(new Error(`Discord認証に失敗しました: ${error || "認証コードなし"}`));
                return;
            }

            response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" })
                .end("Discord認証が完了しました。このウィンドウを閉じてTerminalへ戻ってください。");
            finish(null, code);
        };

        function finish(error, code) {
            clearTimeout(timeout);
            server.off("terminal-callback", onCallback);
            server.close();
            if (error) reject(error);
            else resolve(code);
        }

        server.on("terminal-callback", onCallback);
    });
}

async function authenticate(base) {
    const { server, redirectUri } = await startLocalCallbackServer();
    const state = randomBytes(32).toString("base64url");
    const authorizeUrl = endpoint(base, "/oauth/start");
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("state", state);

    try {
        const startResponse = await fetch(authorizeUrl, {
            redirect: "manual",
            cache: "no-store",
            signal: AbortSignal.timeout(12_000)
        });
        const discordUrl = startResponse.headers.get("location");

        if (
            startResponse.status !== 302 ||
            !discordUrl ||
            new URL(discordUrl).origin !== "https://discord.com"
        ) {
            const body = await startResponse.json().catch(() => ({}));
            throw new Error(body.error || `OAuth開始に失敗しました (HTTP ${startResponse.status})`);
        }

        console.log(colorize(COLORS.yellow, "[AUTH] Discord authorization required........... WAIT"));
        console.log("\nブラウザーでDiscordにログインし、認証を許可してください。");

        const callbackPromise = waitForOAuthCallback(server, state);
        await openBrowser(discordUrl);
        const code = await callbackPromise;

        const exchange = await fetch(endpoint(base, "/oauth/exchange"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code }),
            cache: "no-store",
            signal: AbortSignal.timeout(12_000)
        });
        const result = await exchange.json().catch(() => ({}));

        if (!exchange.ok || typeof result.accessToken !== "string") {
            throw new Error(result.error || `Terminalセッション取得に失敗しました (HTTP ${exchange.status})`);
        }

        return result;
    } catch (error) {
        server.close();
        throw error;
    }
}

async function apiRequest(base, path, { token, method = "GET", body } = {}) {
    let response;
    try {
        response = await fetch(endpoint(base, path), {
            method,
            headers: {
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(body ? { "Content-Type": "application/json" } : {})
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
            cache: "no-store",
            signal: AbortSignal.timeout(15_000)
        });
    } catch (error) {
        throw new Error(`APIへ接続できません: ${error.message}`, { cause: error });
    }

    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        const message = {
            AUTHENTICATION_REQUIRED: "認証が必要です。Terminalを再起動してください。",
            SESSION_EXPIRED: "認証セッションが期限切れです。Terminalを再起動してください。",
            INSUFFICIENT_BALANCE: "ettigani$が足りません。",
            INVALID_GAME_REQUEST: "ベット値またはゲーム指定が不正です。",
            REQUEST_ID_REUSED: "同じ処理IDが異なる内容で再利用されました。",
            GAME_RATE_LIMITED: `連続プレイが多すぎます。${response.headers.get("retry-after") || "少し"}秒後に再試行してください。`,
            ACCOUNT_DATA_UNAVAILABLE: "Botのユーザーデータを読み込めませんでした。",
            CASINO_TRANSACTION_FAILED: "ゲーム処理に失敗しました。残高は変更されていない可能性があるため、残高を確認してください。"
        }[result.error] || `${result.error || "API_ERROR"} (HTTP ${response.status})`;
        throw new ApiError(response.status, message);
    }

    return result;
}

async function playGame(base, token, body) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            return await apiRequest(base, "/casino", {
                token,
                method: "POST",
                body
            });
        } catch (error) {
            if (attempt === 1 || (error instanceof ApiError && error.status < 500)) throw error;
            await delay(500);
        }
    }
    throw new Error("ゲーム処理を確認できませんでした。");
}

// ============================================================
// TERMINAL UI
// ============================================================

function colorize(color, text) {
    return `${color}${text}${COLORS.reset}`;
}

function bold(text) {
    return colorize(COLORS.bold, text);
}

function clearScreen() {
    console.clear();
}

function formatNumber(value) {
    if (typeof value === "bigint") return value.toLocaleString();
    if (typeof value === "string" && /^\d+$/.test(value)) {
        return BigInt(value).toLocaleString();
    }
    return Number(value).toLocaleString();
}

function accountName(account) {
    return account?.user?.username || "Discord User";
}

function divider() {
    console.log(colorize(COLORS.gray, "────────────────────────────────────────────────────────────"));
}

async function typeLine(text, speed = 5) {
    for (const character of text) {
        stdout.write(character);
        await delay(speed);
    }
    stdout.write("\n");
}

async function loadingLine(label, waitMs = 250) {
    stdout.write(`${colorize(COLORS.gray, label)} `);
    await delay(waitMs);
    console.log(colorize(COLORS.green, "OK"));
}

function printLogo() {
    console.log(colorize(COLORS.cyan, [
        "╔══════════════════════════════════════════════════════════╗",
        "║                                                          ║",
        "║              E T T I G A N I   N E T W O R K             ║",
        "║                                                          ║",
        `║                   TERMINAL v${CLIENT_VERSION.padEnd(29)}║`,
        "║                                                          ║",
        "╚══════════════════════════════════════════════════════════╝"
    ].join("\n")));
}

async function bootSequence() {
    clearScreen();
    printLogo();
    console.log();
    await typeLine("[BOOT] Initializing terminal..................... OK", 3);
    await delay(100);
    await typeLine("[CONF] Loading secure client configuration...... OK", 3);
    await delay(100);
    await typeLine("[NET ] Preparing ETTIGANI NETWORK gateway....... OK", 3);
    await delay(100);
    console.log();
    console.log(colorize(COLORS.gray, "Discord OAuth2で本人確認を行います。"));
    console.log(colorize(COLORS.gray, "Botトークン・Discordユーザートークンは使用しません。"));
    console.log();
}

async function showAccessGranted(account) {
    console.log();
    await loadingLine("[AUTH] Verifying Discord identity...............", 200);
    await loadingLine("[DATA] Synchronizing account data...............", 200);
    console.log();
    console.log(colorize(COLORS.green, "============================================================"));
    console.log(colorize(`${COLORS.green}${COLORS.bold}`, "                     ACCESS GRANTED"));
    console.log(colorize(COLORS.green, "============================================================"));
    console.log();
    console.log(` USER       ${bold(accountName(account))}`);
    console.log(` USER ID    ${colorize(COLORS.gray, account.user.id)}`);
    console.log(` ETTIGANI   ${colorize(COLORS.cyan, formatNumber(account.totalCount))}`);
    console.log(` BALANCE    ${colorize(COLORS.yellow, `${formatNumber(account.balance)} ettigani$`)}`);
    console.log();
    await delay(1200);
}

function showAccountPanel(account) {
    clearScreen();
    printLogo();
    console.log("\n" + colorize(COLORS.white, " ACCOUNT INFORMATION"));
    divider();
    console.log();
    console.log(` USER       ${bold(accountName(account))}`);
    console.log(` USER ID    ${colorize(COLORS.gray, account.user.id)}`);
    console.log(` ETTIGANI   ${colorize(COLORS.cyan, `${formatNumber(account.totalCount)} 回`)}`);
    console.log(` BALANCE    ${colorize(COLORS.yellow, `${formatNumber(account.balance)} ettigani$`)}`);
    console.log();
    divider();
}

function showMainMenu(account) {
    clearScreen();
    printLogo();
    console.log();
    console.log(` USER      ${bold(accountName(account))}`);
    console.log(` ETTIGANI  ${colorize(COLORS.cyan, formatNumber(account.totalCount))}`);
    console.log(` BALANCE   ${colorize(COLORS.yellow, `${formatNumber(account.balance)} ettigani$`)}`);
    console.log();
    divider();
    console.log(`
 [1] ACCOUNT          アカウント情報
 [2] COIN FLIP        Heads / Tails
 [3] SLOT MACHINE     Ettigani Casino
 [4] REFRESH          アカウント同期

 [0] DISCONNECT
`);
    divider();
    console.log(colorize(COLORS.gray, ' "help" でコマンド一覧を表示'));
    console.log();
}

function showHelp() {
    console.log("\n" + colorize(COLORS.cyan, "AVAILABLE COMMANDS"));
    divider();
    console.log(`
 account      アカウント情報を表示
 balance      ettigani$残高を表示
 coinflip     Coin Flipを開始
 slot         Slot Machineを開始
 refresh      アカウントを同期
 status       ネットワーク状態を確認
 whoami       ログイン中のユーザーを表示
 version      クライアント情報を表示
 clear        画面を消去
 ettigani     ???
 help         この一覧を表示
 exit         Terminalを終了
`);
    divider();
}

function showStatus(base, account) {
    console.log("\n" + colorize(COLORS.cyan, "ETTIGANI NETWORK STATUS"));
    divider();
    console.log();
    console.log(` API        ${colorize(COLORS.green, "ONLINE")}`);
    console.log(` SESSION    ${colorize(COLORS.green, "ACTIVE")}`);
    console.log(` USER       ${accountName(account)}`);
    console.log(` ENDPOINT   ${base.origin}`);
    console.log(` CLIENT     v${CLIENT_VERSION}`);
    console.log();
    divider();
}

function showVersion() {
    console.log("\n" + colorize(COLORS.cyan, "ETTIGANI TERMINAL"));
    divider();
    console.log(`
 Client     v${CLIENT_VERSION}
 Protocol   ETG/1
 Auth       Discord OAuth2
 Audio      Disabled
`);
    divider();
}

function showEttigani() {
    console.log(colorize(COLORS.yellow, String.raw`

       ETTIGANI CORE FOUND.

               🦀

          hello there.

`));
}

function showAccessDenied() {
    console.log();
    console.log(colorize(`${COLORS.red}${COLORS.bold}`, "ACCESS DENIED."));
    console.log(colorize(COLORS.gray, "nice try :)"));
}

async function pause(prompt) {
    await prompt.question(colorize(COLORS.gray, "\nEnterキーでメニューへ戻ります..."));
}

async function showDisconnectSequence() {
    clearScreen();
    printLogo();
    console.log();
    await typeLine("[SESS] Closing secure session................... OK", 3);
    await delay(120);
    await typeLine("[NET ] Disconnecting from ETTIGANI NETWORK..... OK", 3);
    await delay(120);
    console.log("\n" + colorize(COLORS.cyan, "DISCONNECTED.") + "\n");
}

// ============================================================
// CASINO UI
// ============================================================

async function askBet(prompt, account) {
    console.log(` AVAILABLE  ${colorize(COLORS.yellow, `${formatNumber(account.balance)} ettigani$`)}`);
    console.log(colorize(COLORS.gray, ' 0 または "back" でCasinoを終了'));
    console.log();

    const betText = (await prompt.question(colorize(COLORS.cyan, " BET > "))).trim();
    const normalized = betText.toLowerCase();

    if (["0", "back", "exit", "quit"].includes(normalized)) {
        return { cancelled: true, bet: null };
    }

    const bet = Number(betText);
    if (!Number.isSafeInteger(bet) || bet < 1 || bet > 50_000_000) {
        console.log("\n" + colorize(COLORS.red, "ベット額は1以上50,000,000以下の整数にしてください。"));
        return { cancelled: false, bet: null };
    }

    if (bet > account.balance) {
        console.log("\n" + colorize(`${COLORS.red}${COLORS.bold}`, "INSUFFICIENT BALANCE"));
        console.log(`\n BALANCE   ${formatNumber(account.balance)} ettigani$`);
        console.log(` BET       ${formatNumber(bet)} ettigani$`);
        return { cancelled: false, bet: null };
    }

    return { cancelled: false, bet };
}

async function ensureBetAvailable(account, bet) {
    if (bet <= account.balance) return true;

    console.log();
    divider();
    console.log("\n" + colorize(`${COLORS.red}${COLORS.bold}`, " INSUFFICIENT BALANCE"));
    console.log(`\n BALANCE   ${colorize(COLORS.yellow, `${formatNumber(account.balance)} ettigani$`)}`);
    console.log(` BET       ${colorize(COLORS.red, `${formatNumber(bet)} ettigani$`)}`);
    console.log("\n" + colorize(COLORS.gray, "現在の残高では同じBETを続けられません。"));
    console.log(colorize(COLORS.gray, "BET額を変更してください。"));
    await delay(1200);
    return false;
}

async function askCasinoContinuation(prompt) {
    console.log();
    divider();
    console.log(`
 [1] AGAIN       同じBETでもう一度
 [2] CHANGE BET  BET額を変更
 [0] EXIT        Casinoを終了
`);
    divider();

    while (true) {
        const action = (await prompt.question(colorize(COLORS.cyan, " CASINO > "))).trim().toLowerCase();
        if (["1", "again"].includes(action)) return "again";
        if (["2", "change", "bet"].includes(action)) return "change";
        if (["0", "exit", "quit", "back"].includes(action)) return "exit";
        console.log("\n" + colorize(COLORS.red, "1、2、0のいずれかを選択してください。"));
    }
}

async function casinoRequestAnimation() {
    console.log();
    await loadingLine("[CASINO] Sending wager.........................", 180);
    await loadingLine("[CASINO] Waiting for verified result...........", 220);
    console.log();
}

async function showCoinFlipAnimation(result, choice, bet) {
    clearScreen();
    console.log(colorize(COLORS.cyan, [
        "╔════════════════════════════════════════════╗",
        "║                 COIN FLIP                  ║",
        "╚════════════════════════════════════════════╝"
    ].join("\n")));
    console.log(`\n WAGER     ${formatNumber(bet)} ettigani$`);
    console.log(` CHOICE    ${choice === "heads" ? "HEADS" : "TAILS"}`);
    console.log("\n" + colorize(COLORS.gray, " FLIPPING COIN..."));

    for (const frame of ["?", "○", "◉", "○", "?"]) {
        process.stdout.write(`\r                 ${frame}`);
        await delay(180);
    }
    process.stdout.write("\r                         \r");

    const outcome = result.outcome === "heads" ? "HEADS" : "TAILS";
    console.log(colorize(COLORS.yellow, `               ${outcome}`));
    console.log();

    const won = result.payout > 0;
    console.log(won
        ? colorize(`${COLORS.green}${COLORS.bold}`, "        ╔══════════════════╗\n        ║       WIN        ║\n        ╚══════════════════╝")
        : colorize(COLORS.red, "        ╔══════════════════╗\n        ║       LOSE       ║\n        ╚══════════════════╝"));
    console.log();
    console.log(` PAYOUT    ${colorize(won ? COLORS.green : COLORS.gray, `${formatNumber(result.payout)} ettigani$`)}`);
    console.log(` BALANCE   ${colorize(COLORS.yellow, `${formatNumber(result.balance)} ettigani$`)}`);
}

function slotFrame(symbols) {
    const values = symbols.map(symbol => String(symbol).padEnd(3, " "));
    return [
        "        ┌───────┬───────┬───────┐",
        `        │  ${values[0]}  │  ${values[1]}  │  ${values[2]}  │`,
        "        └───────┴───────┴───────┘"
    ].join("\n");
}

function printSlotHeader(bet) {
    console.log(colorize(COLORS.cyan, [
        "╔════════════════════════════════════════════╗",
        "║          ETTIGANI SLOT SYSTEM              ║",
        "╚════════════════════════════════════════════╝"
    ].join("\n")));
    console.log(`\n WAGER     ${formatNumber(bet)} ettigani$\n`);
}

async function showSlotAnimation(result, bet) {
    const stages = [
        ["?", "?", "?"],
        [result.symbols[0], "?", "?"],
        [result.symbols[0], result.symbols[1], "?"],
        result.symbols
    ];

    for (let index = 0; index < stages.length; index += 1) {
        clearScreen();
        printSlotHeader(bet);
        if (index === 0) console.log(colorize(COLORS.gray, "              SPINNING...\n"));
        console.log(slotFrame(stages[index]));
        await delay(index === stages.length - 1 ? 300 : 450);
    }

    console.log();
    const won = result.payout > 0;
    console.log(won
        ? colorize(`${COLORS.green}${COLORS.bold}`, "                  ★ WIN ★")
        : colorize(COLORS.red, "                   LOSE"));
    console.log();
    console.log(` RESULT    ${result.label}`);
    console.log(` PAYOUT    ${colorize(won ? COLORS.green : COLORS.gray, `${formatNumber(result.payout)} ettigani$`)}`);
    console.log(` BALANCE   ${colorize(COLORS.yellow, `${formatNumber(result.balance)} ettigani$`)}`);
}

async function runCoinFlip(base, token, account, prompt) {
    let currentAccount = account;
    let bet = null;

    while (true) {
        clearScreen();
        console.log(colorize(COLORS.cyan, [
            "╔════════════════════════════════════════════╗",
            "║                 COIN FLIP                  ║",
            "╚════════════════════════════════════════════╝"
        ].join("\n")));
        console.log();

        if (bet === null) {
            const betResult = await askBet(prompt, currentAccount);
            if (betResult.cancelled) return currentAccount;
            if (betResult.bet === null) {
                await pause(prompt);
                continue;
            }
            bet = betResult.bet;
        } else {
            console.log(` AVAILABLE  ${colorize(COLORS.yellow, `${formatNumber(currentAccount.balance)} ettigani$`)}`);
            console.log(` BET        ${colorize(COLORS.yellow, `${formatNumber(bet)} ettigani$`)}`);
        }

        if (!(await ensureBetAvailable(currentAccount, bet))) {
            bet = null;
            continue;
        }

        console.log("\n [1] HEADS\n [2] TAILS\n [0] BACK\n");
        const side = (await prompt.question(colorize(COLORS.cyan, " SELECT > "))).trim();
        if (side === "0") return currentAccount;
        if (side !== "1" && side !== "2") {
            console.log("\n" + colorize(COLORS.red, "HEADSまたはTAILSを選択してください。"));
            await delay(800);
            continue;
        }

        const choice = side === "1" ? "heads" : "tails";
        const body = { game: "coinflip", bet, choice, requestId: randomUUID() };
        await casinoRequestAnimation();
        const result = await playGame(base, token, body);
        currentAccount = { ...currentAccount, balance: result.balance };
        await showCoinFlipAnimation(result, choice, bet);

        const next = await askCasinoContinuation(prompt);
        if (next === "exit") return currentAccount;
        if (next === "change") {
            bet = null;
            continue;
        }
        if (!(await ensureBetAvailable(currentAccount, bet))) bet = null;
    }
}

async function runSlot(base, token, account, prompt) {
    let currentAccount = account;
    let bet = null;

    while (true) {
        clearScreen();
        console.log(colorize(COLORS.cyan, [
            "╔════════════════════════════════════════════╗",
            "║          ETTIGANI SLOT SYSTEM              ║",
            "╚════════════════════════════════════════════╝"
        ].join("\n")));
        console.log();

        if (bet === null) {
            const betResult = await askBet(prompt, currentAccount);
            if (betResult.cancelled) return currentAccount;
            if (betResult.bet === null) {
                await pause(prompt);
                continue;
            }
            bet = betResult.bet;
        } else {
            console.log(` AVAILABLE  ${colorize(COLORS.yellow, `${formatNumber(currentAccount.balance)} ettigani$`)}`);
            console.log(` BET        ${colorize(COLORS.yellow, `${formatNumber(bet)} ettigani$`)}`);
            console.log();
        }

        if (!(await ensureBetAvailable(currentAccount, bet))) {
            bet = null;
            continue;
        }

        const body = { game: "slot", bet, requestId: randomUUID() };
        await casinoRequestAnimation();
        const result = await playGame(base, token, body);
        currentAccount = { ...currentAccount, balance: result.balance };
        await showSlotAnimation(result, bet);

        const next = await askCasinoContinuation(prompt);
        if (next === "exit") return currentAccount;
        if (next === "change") {
            bet = null;
            continue;
        }
        if (!(await ensureBetAvailable(currentAccount, bet))) bet = null;
    }
}

async function refreshAccount(base, token, prompt, showPanel = false) {
    console.log();
    await loadingLine("[DATA] Synchronizing account....................", 220);
    const updated = await apiRequest(base, "/account", { token });
    if (showPanel) {
        showAccountPanel(updated);
        await pause(prompt);
    }
    return updated;
}

// ============================================================
// LOCAL COMMANDS
// ============================================================

async function handleLocalCommand({ command, base, token, account, prompt }) {
    const normalized = command.trim().toLowerCase();

    if (["1", "account"].includes(normalized)) {
        const updated = await refreshAccount(base, token, prompt, false);
        showAccountPanel(updated);
        await pause(prompt);
        return { handled: true, account: updated };
    }

    if (normalized === "balance") {
        const updated = await refreshAccount(base, token, prompt, false);
        console.log(`\nBALANCE: ${colorize(COLORS.yellow, `${formatNumber(updated.balance)} ettigani$`)}`);
        await pause(prompt);
        return { handled: true, account: updated };
    }

    if (["2", "coinflip"].includes(normalized)) {
        return { handled: true, account: await runCoinFlip(base, token, account, prompt) };
    }

    if (["3", "slot"].includes(normalized)) {
        return { handled: true, account: await runSlot(base, token, account, prompt) };
    }

    if (["4", "refresh"].includes(normalized)) {
        return { handled: true, account: await refreshAccount(base, token, prompt, true) };
    }

    if (["0", "exit", "quit", "disconnect"].includes(normalized)) {
        return { handled: true, exit: true, account };
    }

    if (normalized === "help") {
        showHelp();
        await pause(prompt);
        return { handled: true, account };
    }

    if (normalized === "status") {
        showStatus(base, account);
        await pause(prompt);
        return { handled: true, account };
    }

    if (normalized === "whoami") {
        console.log(`\n${accountName(account)}\n${account.user.id}`);
        await pause(prompt);
        return { handled: true, account };
    }

    if (normalized === "version") {
        showVersion();
        await pause(prompt);
        return { handled: true, account };
    }

    if (normalized === "clear") {
        clearScreen();
        return { handled: true, account };
    }

    if (normalized === "ettigani") {
        showEttigani();
        await pause(prompt);
        return { handled: true, account };
    }

    if (normalized === "sudo" || normalized.startsWith("sudo ") || normalized === "su" || normalized.startsWith("su ")) {
        showAccessDenied();
        await pause(prompt);
        return { handled: true, account };
    }

    return { handled: false, account };
}

// ============================================================
// MAIN
// ============================================================

async function main() {
    const base = getApiBase();
    await bootSequence();

    const session = await authenticate(base);
    const token = session.accessToken;
    let account = await apiRequest(base, "/account", { token });
    await showAccessGranted(account);

    const prompt = createInterface({ input: stdin, output: stdout });
    try {
        while (true) {
            showMainMenu(account);
            const action = (await prompt.question(colorize(COLORS.cyan, "ETTIGANI > "))).trim();
            if (!action) continue;

            try {
                const result = await handleLocalCommand({ command: action, base, token, account, prompt });
                if (result.exit) break;
                account = result.account;

                if (!result.handled) {
                    console.log("\n" + colorize(COLORS.red, "Unknown command."));
                    console.log(colorize(COLORS.gray, 'Type "help" for available commands.'));
                    await pause(prompt);
                }
            } catch (error) {
                console.log("\n" + colorize(COLORS.red, `Terminalエラー: ${error.message}`));
                await pause(prompt);

                if (error instanceof ApiError && [401, 403].includes(error.status)) break;
            }
        }
    } finally {
        prompt.close();
    }

    await showDisconnectSequence();
}

main().catch(error => {
    console.error(colorize(COLORS.red, `Terminalエラー: ${error.message}`));
    process.exitCode = 1;
});
