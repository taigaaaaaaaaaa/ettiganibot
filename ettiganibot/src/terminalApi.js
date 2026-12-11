import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import fs from "node:fs";
import express from "express";
import { dataPath } from "./dataPaths.js";
import { getBalance, getTerminalGameResult, playTerminalCasinoGame } from "./casinoStore.js";
import { consumePersistentRateLimit } from "./rateLimitStore.js";
import { jsonSafeValue } from "./losslessJson.js";

const SESSION_TTL_MS = 60 * 60 * 1000;
const AUTH_FLOW_TTL_MS = 5 * 60 * 1000;
const EXCHANGE_CODE_TTL_MS = 60 * 1000;
const GAME_WINDOW_MS = 60 * 1000;
const GAME_LIMIT = 10;
const GAME_COOLDOWN_MS = 1000;

function hash(value) {
    return createHash("sha256").update(value).digest("hex");
}

function normalizeIp(value) {
    if (typeof value !== "string") return null;
    const ip = value.trim().replace(/^::ffff:/i, "");
    return isIP(ip) ? ip : null;
}

function getClientIp(req, trustedProxyIps) {
    const peer = normalizeIp(req.socket.remoteAddress);
    if (peer && trustedProxyIps.has(peer)) {
        const forwardedIp = normalizeIp(req.get("x-real-ip"));
        if (forwardedIp) return forwardedIp;
    }
    return peer || "unknown";
}

function isLoopbackCallback(value) {
    try {
        const url = new URL(value);
        return url.protocol === "http:" &&
            url.hostname === "127.0.0.1" &&
            Boolean(url.port) &&
            url.pathname === "/callback" &&
            !url.username &&
            !url.password &&
            !url.search &&
            !url.hash;
    } catch {
        return false;
    }
}

function readUserTotal(userId) {
    const file = dataPath("total.json");
    let data;
    try {
        data = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
        if (error.code === "ENOENT") return 0;
        throw new Error(`えっちがに数データを読み込めません: ${error.message}`);
    }

    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("えっちがに数データの形式が不正です。");
    }
    const total = data[userId] ?? 0;
    if (!Number.isSafeInteger(total) || total < 0) {
        throw new Error("えっちがに数データの値が不正です。");
    }
    return total;
}

export function createTerminalRouter({
    env = process.env,
    fetchImpl = fetch,
    timeoutSignal = timeout => AbortSignal.timeout(timeout),
    now = Date.now,
    getUserTotal = readUserTotal,
    getUserBalance = userId => getBalance(null, userId),
    playGame = playTerminalCasinoGame,
    findPreviousGame = getTerminalGameResult,
    consumeRateLimit = consumePersistentRateLimit
} = {}) {
    const router = express.Router();
    const oauthStates = new Map();
    const exchangeCodes = new Map();
    const sessions = new Map();
    const trustedProxyIps = new Set(
        (env.TERMINAL_TRUSTED_PROXY_IPS || "")
            .split(",")
            .map(normalizeIp)
            .filter(Boolean)
    );

    function rateKey(scope, value) {
        return `${scope}:${hash(value)}`;
    }

    function oauthConfig() {
        const clientId = env.TERMINAL_DISCORD_CLIENT_ID;
        const clientSecret = env.TERMINAL_DISCORD_CLIENT_SECRET;
        const redirectUri = env.TERMINAL_DISCORD_REDIRECT_URI;
        if (!clientId || !clientSecret || !redirectUri) return null;

        try {
            const callback = new URL(redirectUri);
            if (
                callback.protocol !== "https:" &&
                !(callback.protocol === "http:" && ["localhost", "127.0.0.1"].includes(callback.hostname))
            ) {
                return null;
            }
            return { clientId, clientSecret, redirectUri };
        } catch {
            return null;
        }
    }

    function redirectToLocal(res, flow, params) {
        const callback = new URL(flow.redirectUri);
        callback.searchParams.set("state", flow.state);
        for (const [key, value] of Object.entries(params)) callback.searchParams.set(key, value);
        return res.redirect(302, callback.toString());
    }

    function cleanupExpired(nowValue) {
        for (const [key, value] of oauthStates) {
            if (value.expiresAt <= nowValue) oauthStates.delete(key);
        }
        for (const [key, value] of exchangeCodes) {
            if (value.expiresAt <= nowValue) exchangeCodes.delete(key);
        }
        for (const [key, value] of sessions) {
            if (value.expiresAt <= nowValue) sessions.delete(key);
        }
    }

    router.get("/oauth/start", async (req, res) => {
        const config = oauthConfig();
        if (!config) return res.status(503).json({ error: "OAUTH_NOT_CONFIGURED" });

        const state = req.query.state;
        const redirectUri = req.query.redirect_uri;
        if (
            typeof state !== "string" ||
            !/^[A-Za-z0-9_-]{32,128}$/.test(state) ||
            typeof redirectUri !== "string" ||
            !isLoopbackCallback(redirectUri)
        ) {
            return res.status(400).json({ error: "INVALID_AUTH_REQUEST" });
        }

        const nowValue = now();
        let retryAfter;
        try {
            retryAfter = await consumeRateLimit(
                rateKey("oauth-start", getClientIp(req, trustedProxyIps)),
                { limit: 20, windowMs: 10 * 60 * 1000, now: nowValue }
            );
        } catch (error) {
            console.error("Terminal OAuth rate-limit check failed:", error.message);
            return res.status(503).json({ error: "RATE_LIMIT_UNAVAILABLE" });
        }
        if (retryAfter) {
            res.set("Retry-After", String(retryAfter));
            return res.status(429).json({ error: "RATE_LIMITED" });
        }

        cleanupExpired(nowValue);
        oauthStates.set(hash(state), {
            state,
            redirectUri,
            expiresAt: nowValue + AUTH_FLOW_TTL_MS
        });

        const authorizeUrl = new URL("https://discord.com/oauth2/authorize");
        authorizeUrl.searchParams.set("client_id", config.clientId);
        authorizeUrl.searchParams.set("redirect_uri", config.redirectUri);
        authorizeUrl.searchParams.set("response_type", "code");
        authorizeUrl.searchParams.set("scope", "identify");
        authorizeUrl.searchParams.set("state", state);
        return res.redirect(302, authorizeUrl.toString());
    });

    router.get("/oauth/callback", async (req, res) => {
        const config = oauthConfig();
        if (!config) return res.status(503).send("Terminal OAuth is not configured.");

        const returnedState = req.query.state;
        if (typeof returnedState !== "string") {
            return res.status(400).send("Invalid OAuth state.");
        }
        const stateKey = hash(returnedState);
        const flow = oauthStates.get(stateKey);
        oauthStates.delete(stateKey);
        if (!flow || flow.expiresAt <= now()) return res.status(400).send("Expired or invalid OAuth state.");
        if (typeof req.query.error === "string") {
            return redirectToLocal(res, flow, { error: "DISCORD_AUTH_DENIED" });
        }
        if (typeof req.query.code !== "string" || !req.query.code) {
            return redirectToLocal(res, flow, { error: "OAUTH_CODE_MISSING" });
        }

        try {
            const tokenResponse = await fetchImpl("https://discord.com/api/v10/oauth2/token", {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({
                    client_id: config.clientId,
                    client_secret: config.clientSecret,
                    grant_type: "authorization_code",
                    code: req.query.code,
                    redirect_uri: config.redirectUri
                }),
                cache: "no-store",
                signal: timeoutSignal(12_000)
            });
            if (!tokenResponse.ok) {
                console.error(`Terminal OAuth token exchange failed: HTTP ${tokenResponse.status}`);
                return redirectToLocal(res, flow, { error: "OAUTH_EXCHANGE_FAILED" });
            }

            const tokenData = await tokenResponse.json();
            const userResponse = await fetchImpl("https://discord.com/api/v10/users/@me", {
                headers: { Authorization: `Bearer ${tokenData.access_token}` },
                cache: "no-store",
                signal: timeoutSignal(12_000)
            });
            if (!userResponse.ok) {
                console.error(`Terminal OAuth user lookup failed: HTTP ${userResponse.status}`);
                return redirectToLocal(res, flow, { error: "OAUTH_USER_LOOKUP_FAILED" });
            }

            const user = await userResponse.json();
            if (!/^\d{17,20}$/.test(user.id || "")) {
                return redirectToLocal(res, flow, { error: "OAUTH_USER_INVALID" });
            }

            const exchangeCode = randomBytes(32).toString("base64url");
            exchangeCodes.set(hash(exchangeCode), {
                user: { id: user.id, username: user.global_name || user.username },
                expiresAt: now() + EXCHANGE_CODE_TTL_MS
            });
            return redirectToLocal(res, flow, { code: exchangeCode });
        } catch (error) {
            console.error("Terminal OAuth callback failed:", error.message);
            return redirectToLocal(res, flow, { error: "OAUTH_CALLBACK_FAILED" });
        }
    });

    router.post("/oauth/exchange", async (req, res) => {
        const nowValue = now();
        cleanupExpired(nowValue);
        let retryAfter;
        try {
            retryAfter = await consumeRateLimit(
                rateKey("oauth-exchange", getClientIp(req, trustedProxyIps)),
                { limit: 30, windowMs: 10 * 60 * 1000, now: nowValue }
            );
        } catch (error) {
            console.error("Terminal OAuth rate-limit check failed:", error.message);
            return res.status(503).json({ error: "RATE_LIMIT_UNAVAILABLE" });
        }
        if (retryAfter) {
            res.set("Retry-After", String(retryAfter));
            return res.status(429).json({ error: "RATE_LIMITED" });
        }

        const code = req.body?.code;
        if (typeof code !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(code)) {
            return res.status(400).json({ error: "INVALID_EXCHANGE_CODE" });
        }
        const codeHash = hash(code);
        const exchange = exchangeCodes.get(codeHash);
        exchangeCodes.delete(codeHash);
        if (!exchange || exchange.expiresAt <= nowValue) {
            return res.status(401).json({ error: "EXCHANGE_CODE_EXPIRED_OR_USED" });
        }

        const accessToken = randomBytes(32).toString("base64url");
        sessions.set(hash(accessToken), {
            user: exchange.user,
            expiresAt: nowValue + SESSION_TTL_MS
        });
        return res.json({
            accessToken,
            expiresIn: SESSION_TTL_MS / 1000,
            user: exchange.user
        });
    });

    router.use((req, res, next) => {
        const authorization = req.get("authorization") || "";
        const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(authorization);
        if (!match) return res.status(401).json({ error: "AUTHENTICATION_REQUIRED" });

        const tokenHash = hash(match[1]);
        const session = sessions.get(tokenHash);
        if (!session || session.expiresAt <= now()) {
            sessions.delete(tokenHash);
            return res.status(401).json({ error: "SESSION_EXPIRED" });
        }
        req.terminalUser = session.user;
        next();
    });

    router.get("/account", async (req, res) => {
        try {
            return res.json(jsonSafeValue({
                user: req.terminalUser,
                totalCount: getUserTotal(req.terminalUser.id),
                balance: await getUserBalance(req.terminalUser.id)
            }));
        } catch (error) {
            console.error("Terminal account lookup failed:", error.message);
            return res.status(503).json({ error: "ACCOUNT_DATA_UNAVAILABLE" });
        }
    });

    router.post("/casino", async (req, res) => {
        const { game, bet, choice, requestId } = req.body || {};
        if (
            (game !== "coinflip" && game !== "slot") ||
            !Number.isSafeInteger(bet) ||
            bet < 1 ||
            bet > 50_000_000 ||
            (game === "coinflip" && choice !== "heads" && choice !== "tails") ||
            (game === "slot" && choice !== undefined) ||
            typeof requestId !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
        ) {
            return res.status(400).json({ error: "INVALID_GAME_REQUEST" });
        }

        try {
            const previous = await findPreviousGame(req.terminalUser.id, { game, bet, choice, requestId });
            if (previous) return res.json(jsonSafeValue(previous));
        } catch (error) {
            if (error.message === "IDEMPOTENCY_CONFLICT") {
                return res.status(409).json({ error: "REQUEST_ID_REUSED" });
            }
            console.error("Terminal casino idempotency lookup failed:", error.message);
            return res.status(503).json({ error: "CASINO_TRANSACTION_FAILED" });
        }

        let retryAfter;
        try {
            retryAfter = await consumeRateLimit(
                rateKey("casino-user", req.terminalUser.id),
                { limit: GAME_LIMIT, windowMs: GAME_WINDOW_MS, cooldownMs: GAME_COOLDOWN_MS, now: now() }
            );
        } catch (error) {
            console.error("Terminal casino rate-limit check failed:", error.message);
            return res.status(503).json({ error: "RATE_LIMIT_UNAVAILABLE" });
        }
        if (retryAfter) {
            res.set("Retry-After", String(retryAfter));
            return res.status(429).json({ error: "GAME_RATE_LIMITED" });
        }

        try {
            const result = await playGame(req.terminalUser.id, { game, bet, choice, requestId });
            return res.json(jsonSafeValue(result));
        } catch (error) {
            if (error.message === "INSUFFICIENT_BALANCE") {
                return res.status(409).json({ error: "INSUFFICIENT_BALANCE" });
            }
            if (error.message === "IDEMPOTENCY_CONFLICT") {
                return res.status(409).json({ error: "REQUEST_ID_REUSED" });
            }
            if (["INVALID_BET", "INVALID_GAME", "INVALID_CHOICE", "INVALID_REQUEST_ID"].includes(error.message)) {
                return res.status(400).json({ error: "INVALID_GAME_REQUEST" });
            }
            console.error("Terminal casino transaction failed:", error.message);
            return res.status(503).json({ error: "CASINO_TRANSACTION_FAILED" });
        }
    });

    return router;
}
