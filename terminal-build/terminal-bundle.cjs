// terminal.js
var import_node_crypto = require("node:crypto");
var import_node_http = require("node:http");
var import_node_child_process = require("node:child_process");
var import_promises = require("node:timers/promises");
var import_promises2 = require("node:readline/promises");
var import_node_process = require("node:process");
var CLIENT_VERSION = "1.2.0";
var COLORS = {
  reset: "\x1B[0m",
  bold: "\x1B[1m",
  red: "\x1B[31m",
  green: "\x1B[32m",
  yellow: "\x1B[33m",
  cyan: "\x1B[36m",
  white: "\x1B[37m",
  gray: "\x1B[90m"
};
var ApiError = class extends Error {
  constructor(status, code) {
    super(code || `HTTP ${status}`);
    this.status = status;
    this.code = code;
  }
};
function getApiBase() {
  const raw = process.env.ETTIGANI_TERMINAL_API_URL || "https://ettiganibot-dashboard.com";
  const base = new URL(raw);
  if (base.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(base.hostname) || base.username || base.password || base.search || base.hash || base.pathname !== "/") {
    throw new Error("ETTIGANI_TERMINAL_API_URL\u306FHTTPS\u306E\u30B5\u30A4\u30C8URL\u3060\u3051\u3092\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
  }
  return base;
}
function endpoint(base, path) {
  return new URL(`/api/terminal${path}`, base);
}
async function openBrowser(url) {
  if (process.platform !== "win32") {
    console.log(`\u3053\u306EURL\u3092\u30D6\u30E9\u30A6\u30B6\u30FC\u3067\u958B\u3044\u3066\u304F\u3060\u3055\u3044:
${url}`);
    return;
  }
  const opener = (0, import_node_child_process.spawn)("rundll32.exe", ["url.dll,FileProtocolHandler", url], {
    stdio: "ignore",
    windowsHide: true
  });
  opener.on("error", () => {
    console.log(`\u30D6\u30E9\u30A6\u30B6\u30FC\u3067\u958B\u3051\u306A\u3044\u5834\u5408\u306F\u3001\u3053\u306EURL\u3092\u958B\u3044\u3066\u304F\u3060\u3055\u3044:
${url}`);
  });
  opener.unref();
}
async function startLocalCallbackServer() {
  const server = (0, import_node_http.createServer)((req, res) => {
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
      () => finish(new Error("Discord\u8A8D\u8A3C\u304C\u6642\u9593\u5207\u308C\u306B\u306A\u308A\u307E\u3057\u305F\u3002")),
      3 * 60 * 1e3
    );
    const onCallback = (callback, response) => {
      if (callback.searchParams.get("state") !== expectedState) {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("OAuth state mismatch.");
        return;
      }
      const error = callback.searchParams.get("error");
      const code = callback.searchParams.get("code");
      if (error || !code) {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("Discord\u8A8D\u8A3C\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002\u3053\u306E\u30A6\u30A3\u30F3\u30C9\u30A6\u3092\u9589\u3058\u3066Terminal\u3078\u623B\u3063\u3066\u304F\u3060\u3055\u3044\u3002");
        finish(new Error(`Discord\u8A8D\u8A3C\u306B\u5931\u6557\u3057\u307E\u3057\u305F: ${error || "\u8A8D\u8A3C\u30B3\u30FC\u30C9\u306A\u3057"}`));
        return;
      }
      response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end("Discord\u8A8D\u8A3C\u304C\u5B8C\u4E86\u3057\u307E\u3057\u305F\u3002\u3053\u306E\u30A6\u30A3\u30F3\u30C9\u30A6\u3092\u9589\u3058\u3066Terminal\u3078\u623B\u3063\u3066\u304F\u3060\u3055\u3044\u3002");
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
  const state = (0, import_node_crypto.randomBytes)(32).toString("base64url");
  const authorizeUrl = endpoint(base, "/oauth/start");
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("state", state);
  try {
    const startResponse = await fetch(authorizeUrl, {
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(12e3)
    });
    const discordUrl = startResponse.headers.get("location");
    if (startResponse.status !== 302 || !discordUrl || new URL(discordUrl).origin !== "https://discord.com") {
      const body = await startResponse.json().catch(() => ({}));
      throw new Error(body.error || `OAuth\u958B\u59CB\u306B\u5931\u6557\u3057\u307E\u3057\u305F (HTTP ${startResponse.status})`);
    }
    console.log(colorize(COLORS.yellow, "[AUTH] Discord authorization required........... WAIT"));
    console.log("\n\u30D6\u30E9\u30A6\u30B6\u30FC\u3067Discord\u306B\u30ED\u30B0\u30A4\u30F3\u3057\u3001\u8A8D\u8A3C\u3092\u8A31\u53EF\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
    const callbackPromise = waitForOAuthCallback(server, state);
    await openBrowser(discordUrl);
    const code = await callbackPromise;
    const exchange = await fetch(endpoint(base, "/oauth/exchange"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
      cache: "no-store",
      signal: AbortSignal.timeout(12e3)
    });
    const result = await exchange.json().catch(() => ({}));
    if (!exchange.ok || typeof result.accessToken !== "string") {
      throw new Error(result.error || `Terminal\u30BB\u30C3\u30B7\u30E7\u30F3\u53D6\u5F97\u306B\u5931\u6557\u3057\u307E\u3057\u305F (HTTP ${exchange.status})`);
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
        ...token ? { Authorization: `Bearer ${token}` } : {},
        ...body ? { "Content-Type": "application/json" } : {}
      },
      ...body ? { body: JSON.stringify(body) } : {},
      cache: "no-store",
      signal: AbortSignal.timeout(15e3)
    });
  } catch (error) {
    throw new Error(`API\u3078\u63A5\u7D9A\u3067\u304D\u307E\u305B\u3093: ${error.message}`, { cause: error });
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = {
      AUTHENTICATION_REQUIRED: "\u8A8D\u8A3C\u304C\u5FC5\u8981\u3067\u3059\u3002Terminal\u3092\u518D\u8D77\u52D5\u3057\u3066\u304F\u3060\u3055\u3044\u3002",
      SESSION_EXPIRED: "\u8A8D\u8A3C\u30BB\u30C3\u30B7\u30E7\u30F3\u304C\u671F\u9650\u5207\u308C\u3067\u3059\u3002Terminal\u3092\u518D\u8D77\u52D5\u3057\u3066\u304F\u3060\u3055\u3044\u3002",
      INSUFFICIENT_BALANCE: "ettigani$\u304C\u8DB3\u308A\u307E\u305B\u3093\u3002",
      INVALID_GAME_REQUEST: "\u30D9\u30C3\u30C8\u5024\u307E\u305F\u306F\u30B2\u30FC\u30E0\u6307\u5B9A\u304C\u4E0D\u6B63\u3067\u3059\u3002",
      REQUEST_ID_REUSED: "\u540C\u3058\u51E6\u7406ID\u304C\u7570\u306A\u308B\u5185\u5BB9\u3067\u518D\u5229\u7528\u3055\u308C\u307E\u3057\u305F\u3002",
      GAME_RATE_LIMITED: `\u9023\u7D9A\u30D7\u30EC\u30A4\u304C\u591A\u3059\u304E\u307E\u3059\u3002${response.headers.get("retry-after") || "\u5C11\u3057"}\u79D2\u5F8C\u306B\u518D\u8A66\u884C\u3057\u3066\u304F\u3060\u3055\u3044\u3002`,
      ACCOUNT_DATA_UNAVAILABLE: "Bot\u306E\u30E6\u30FC\u30B6\u30FC\u30C7\u30FC\u30BF\u3092\u8AAD\u307F\u8FBC\u3081\u307E\u305B\u3093\u3067\u3057\u305F\u3002",
      CASINO_TRANSACTION_FAILED: "\u30B2\u30FC\u30E0\u51E6\u7406\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002\u6B8B\u9AD8\u306F\u5909\u66F4\u3055\u308C\u3066\u3044\u306A\u3044\u53EF\u80FD\u6027\u304C\u3042\u308B\u305F\u3081\u3001\u6B8B\u9AD8\u3092\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044\u3002"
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
      if (attempt === 1 || error instanceof ApiError && error.status < 500) throw error;
      await (0, import_promises.setTimeout)(500);
    }
  }
  throw new Error("\u30B2\u30FC\u30E0\u51E6\u7406\u3092\u78BA\u8A8D\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002");
}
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
  return Number(value).toLocaleString();
}
function accountName(account) {
  return account?.user?.username || "Discord User";
}
function divider() {
  console.log(colorize(COLORS.gray, "\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500"));
}
async function typeLine(text, speed = 5) {
  for (const character of text) {
    import_node_process.stdout.write(character);
    await (0, import_promises.setTimeout)(speed);
  }
  import_node_process.stdout.write("\n");
}
async function loadingLine(label, waitMs = 250) {
  import_node_process.stdout.write(`${colorize(COLORS.gray, label)} `);
  await (0, import_promises.setTimeout)(waitMs);
  console.log(colorize(COLORS.green, "OK"));
}
function printLogo() {
  console.log(colorize(COLORS.cyan, [
    "\u2554\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2557",
    "\u2551                                                          \u2551",
    "\u2551              E T T I G A N I   N E T W O R K             \u2551",
    "\u2551                                                          \u2551",
    `\u2551                   TERMINAL v${CLIENT_VERSION.padEnd(29)}\u2551`,
    "\u2551                                                          \u2551",
    "\u255A\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u255D"
  ].join("\n")));
}
async function bootSequence() {
  clearScreen();
  printLogo();
  console.log();
  await typeLine("[BOOT] Initializing terminal..................... OK", 3);
  await (0, import_promises.setTimeout)(100);
  await typeLine("[CONF] Loading secure client configuration...... OK", 3);
  await (0, import_promises.setTimeout)(100);
  await typeLine("[NET ] Preparing ETTIGANI NETWORK gateway....... OK", 3);
  await (0, import_promises.setTimeout)(100);
  console.log();
  console.log(colorize(COLORS.gray, "Discord OAuth2\u3067\u672C\u4EBA\u78BA\u8A8D\u3092\u884C\u3044\u307E\u3059\u3002"));
  console.log(colorize(COLORS.gray, "Bot\u30C8\u30FC\u30AF\u30F3\u30FBDiscord\u30E6\u30FC\u30B6\u30FC\u30C8\u30FC\u30AF\u30F3\u306F\u4F7F\u7528\u3057\u307E\u305B\u3093\u3002"));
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
  await (0, import_promises.setTimeout)(1200);
}
function showAccountPanel(account) {
  clearScreen();
  printLogo();
  console.log("\n" + colorize(COLORS.white, " ACCOUNT INFORMATION"));
  divider();
  console.log();
  console.log(` USER       ${bold(accountName(account))}`);
  console.log(` USER ID    ${colorize(COLORS.gray, account.user.id)}`);
  console.log(` ETTIGANI   ${colorize(COLORS.cyan, `${formatNumber(account.totalCount)} \u56DE`)}`);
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
 [1] ACCOUNT          \u30A2\u30AB\u30A6\u30F3\u30C8\u60C5\u5831
 [2] COIN FLIP        Heads / Tails
 [3] SLOT MACHINE     Ettigani Casino
 [4] REFRESH          \u30A2\u30AB\u30A6\u30F3\u30C8\u540C\u671F

 [0] DISCONNECT
`);
  divider();
  console.log(colorize(COLORS.gray, ' "help" \u3067\u30B3\u30DE\u30F3\u30C9\u4E00\u89A7\u3092\u8868\u793A'));
  console.log();
}
function showHelp() {
  console.log("\n" + colorize(COLORS.cyan, "AVAILABLE COMMANDS"));
  divider();
  console.log(`
 account      \u30A2\u30AB\u30A6\u30F3\u30C8\u60C5\u5831\u3092\u8868\u793A
 balance      ettigani$\u6B8B\u9AD8\u3092\u8868\u793A
 coinflip     Coin Flip\u3092\u958B\u59CB
 slot         Slot Machine\u3092\u958B\u59CB
 refresh      \u30A2\u30AB\u30A6\u30F3\u30C8\u3092\u540C\u671F
 status       \u30CD\u30C3\u30C8\u30EF\u30FC\u30AF\u72B6\u614B\u3092\u78BA\u8A8D
 whoami       \u30ED\u30B0\u30A4\u30F3\u4E2D\u306E\u30E6\u30FC\u30B6\u30FC\u3092\u8868\u793A
 version      \u30AF\u30E9\u30A4\u30A2\u30F3\u30C8\u60C5\u5831\u3092\u8868\u793A
 clear        \u753B\u9762\u3092\u6D88\u53BB
 ettigani     ???
 help         \u3053\u306E\u4E00\u89A7\u3092\u8868\u793A
 exit         Terminal\u3092\u7D42\u4E86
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
  await prompt.question(colorize(COLORS.gray, "\nEnter\u30AD\u30FC\u3067\u30E1\u30CB\u30E5\u30FC\u3078\u623B\u308A\u307E\u3059..."));
}
async function showDisconnectSequence() {
  clearScreen();
  printLogo();
  console.log();
  await typeLine("[SESS] Closing secure session................... OK", 3);
  await (0, import_promises.setTimeout)(120);
  await typeLine("[NET ] Disconnecting from ETTIGANI NETWORK..... OK", 3);
  await (0, import_promises.setTimeout)(120);
  console.log("\n" + colorize(COLORS.cyan, "DISCONNECTED.") + "\n");
}
async function askBet(prompt, account) {
  console.log(` AVAILABLE  ${colorize(COLORS.yellow, `${formatNumber(account.balance)} ettigani$`)}`);
  console.log(colorize(COLORS.gray, ' 0 \u307E\u305F\u306F "back" \u3067Casino\u3092\u7D42\u4E86'));
  console.log();
  const betText = (await prompt.question(colorize(COLORS.cyan, " BET > "))).trim();
  const normalized = betText.toLowerCase();
  if (["0", "back", "exit", "quit"].includes(normalized)) {
    return { cancelled: true, bet: null };
  }
  const bet = Number(betText);
  if (!Number.isSafeInteger(bet) || bet < 1 || bet > 5e7) {
    console.log("\n" + colorize(COLORS.red, "\u30D9\u30C3\u30C8\u984D\u306F1\u4EE5\u4E0A50,000,000\u4EE5\u4E0B\u306E\u6574\u6570\u306B\u3057\u3066\u304F\u3060\u3055\u3044\u3002"));
    return { cancelled: false, bet: null };
  }
  if (bet > account.balance) {
    console.log("\n" + colorize(`${COLORS.red}${COLORS.bold}`, "INSUFFICIENT BALANCE"));
    console.log(`
 BALANCE   ${formatNumber(account.balance)} ettigani$`);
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
  console.log(`
 BALANCE   ${colorize(COLORS.yellow, `${formatNumber(account.balance)} ettigani$`)}`);
  console.log(` BET       ${colorize(COLORS.red, `${formatNumber(bet)} ettigani$`)}`);
  console.log("\n" + colorize(COLORS.gray, "\u73FE\u5728\u306E\u6B8B\u9AD8\u3067\u306F\u540C\u3058BET\u3092\u7D9A\u3051\u3089\u308C\u307E\u305B\u3093\u3002"));
  console.log(colorize(COLORS.gray, "BET\u984D\u3092\u5909\u66F4\u3057\u3066\u304F\u3060\u3055\u3044\u3002"));
  await (0, import_promises.setTimeout)(1200);
  return false;
}
async function askCasinoContinuation(prompt) {
  console.log();
  divider();
  console.log(`
 [1] AGAIN       \u540C\u3058BET\u3067\u3082\u3046\u4E00\u5EA6
 [2] CHANGE BET  BET\u984D\u3092\u5909\u66F4
 [0] EXIT        Casino\u3092\u7D42\u4E86
`);
  divider();
  while (true) {
    const action = (await prompt.question(colorize(COLORS.cyan, " CASINO > "))).trim().toLowerCase();
    if (["1", "again"].includes(action)) return "again";
    if (["2", "change", "bet"].includes(action)) return "change";
    if (["0", "exit", "quit", "back"].includes(action)) return "exit";
    console.log("\n" + colorize(COLORS.red, "1\u30012\u30010\u306E\u3044\u305A\u308C\u304B\u3092\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044\u3002"));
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
    "\u2554\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2557",
    "\u2551                 COIN FLIP                  \u2551",
    "\u255A\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u255D"
  ].join("\n")));
  console.log(`
 WAGER     ${formatNumber(bet)} ettigani$`);
  console.log(` CHOICE    ${choice === "heads" ? "HEADS" : "TAILS"}`);
  console.log("\n" + colorize(COLORS.gray, " FLIPPING COIN..."));
  for (const frame of ["?", "\u25CB", "\u25C9", "\u25CB", "?"]) {
    process.stdout.write(`\r                 ${frame}`);
    await (0, import_promises.setTimeout)(180);
  }
  process.stdout.write("\r                         \r");
  const outcome = result.outcome === "heads" ? "HEADS" : "TAILS";
  console.log(colorize(COLORS.yellow, `               ${outcome}`));
  console.log();
  const won = result.payout > 0;
  console.log(won ? colorize(`${COLORS.green}${COLORS.bold}`, "        \u2554\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2557\n        \u2551       WIN        \u2551\n        \u255A\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u255D") : colorize(COLORS.red, "        \u2554\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2557\n        \u2551       LOSE       \u2551\n        \u255A\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u255D"));
  console.log();
  console.log(` PAYOUT    ${colorize(won ? COLORS.green : COLORS.gray, `${formatNumber(result.payout)} ettigani$`)}`);
  console.log(` BALANCE   ${colorize(COLORS.yellow, `${formatNumber(result.balance)} ettigani$`)}`);
}
function slotFrame(symbols) {
  const values = symbols.map((symbol) => String(symbol).padEnd(3, " "));
  return [
    "        \u250C\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u252C\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u252C\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2510",
    `        \u2502  ${values[0]}  \u2502  ${values[1]}  \u2502  ${values[2]}  \u2502`,
    "        \u2514\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2534\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2534\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2518"
  ].join("\n");
}
function printSlotHeader(bet) {
  console.log(colorize(COLORS.cyan, [
    "\u2554\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2557",
    "\u2551          ETTIGANI SLOT SYSTEM              \u2551",
    "\u255A\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u255D"
  ].join("\n")));
  console.log(`
 WAGER     ${formatNumber(bet)} ettigani$
`);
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
    await (0, import_promises.setTimeout)(index === stages.length - 1 ? 300 : 450);
  }
  console.log();
  const won = result.payout > 0;
  console.log(won ? colorize(`${COLORS.green}${COLORS.bold}`, "                  \u2605 WIN \u2605") : colorize(COLORS.red, "                   LOSE"));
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
      "\u2554\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2557",
      "\u2551                 COIN FLIP                  \u2551",
      "\u255A\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u255D"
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
    if (!await ensureBetAvailable(currentAccount, bet)) {
      bet = null;
      continue;
    }
    console.log("\n [1] HEADS\n [2] TAILS\n [0] BACK\n");
    const side = (await prompt.question(colorize(COLORS.cyan, " SELECT > "))).trim();
    if (side === "0") return currentAccount;
    if (side !== "1" && side !== "2") {
      console.log("\n" + colorize(COLORS.red, "HEADS\u307E\u305F\u306FTAILS\u3092\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044\u3002"));
      await (0, import_promises.setTimeout)(800);
      continue;
    }
    const choice = side === "1" ? "heads" : "tails";
    const body = { game: "coinflip", bet, choice, requestId: (0, import_node_crypto.randomUUID)() };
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
    if (!await ensureBetAvailable(currentAccount, bet)) bet = null;
  }
}
async function runSlot(base, token, account, prompt) {
  let currentAccount = account;
  let bet = null;
  while (true) {
    clearScreen();
    console.log(colorize(COLORS.cyan, [
      "\u2554\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2557",
      "\u2551          ETTIGANI SLOT SYSTEM              \u2551",
      "\u255A\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u255D"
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
    if (!await ensureBetAvailable(currentAccount, bet)) {
      bet = null;
      continue;
    }
    const body = { game: "slot", bet, requestId: (0, import_node_crypto.randomUUID)() };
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
    if (!await ensureBetAvailable(currentAccount, bet)) bet = null;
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
    console.log(`
BALANCE: ${colorize(COLORS.yellow, `${formatNumber(updated.balance)} ettigani$`)}`);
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
    console.log(`
${accountName(account)}
${account.user.id}`);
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
async function main() {
  const base = getApiBase();
  await bootSequence();
  const session = await authenticate(base);
  const token = session.accessToken;
  let account = await apiRequest(base, "/account", { token });
  await showAccessGranted(account);
  const prompt = (0, import_promises2.createInterface)({ input: import_node_process.stdin, output: import_node_process.stdout });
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
        console.log("\n" + colorize(COLORS.red, `Terminal\u30A8\u30E9\u30FC: ${error.message}`));
        await pause(prompt);
        if (error instanceof ApiError && [401, 403].includes(error.status)) break;
      }
    }
  } finally {
    prompt.close();
  }
  await showDisconnectSequence();
}
main().catch((error) => {
  console.error(colorize(COLORS.red, `Terminal\u30A8\u30E9\u30FC: ${error.message}`));
  process.exitCode = 1;
});
