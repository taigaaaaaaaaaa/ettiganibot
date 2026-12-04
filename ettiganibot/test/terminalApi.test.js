import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, test } from "node:test";
import express from "express";
import { createTerminalRouter } from "../src/terminalApi.js";

const servers = [];

afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise(resolve => {
        server.closeAllConnections();
        server.close(resolve);
    })));
});

async function createApiServer(trustedProxyIps = "") {
    const transactions = new Map();
    const playCalls = [];
    const rateKeys = [];
    const rateEntries = new Map();
    const router = createTerminalRouter({
        env: {
            TERMINAL_DISCORD_CLIENT_ID: "public-client-id",
            TERMINAL_DISCORD_CLIENT_SECRET: "server-only-secret",
            TERMINAL_DISCORD_REDIRECT_URI: "https://terminal.example/api/terminal/oauth/callback",
            TERMINAL_TRUSTED_PROXY_IPS: trustedProxyIps
        },
        timeoutSignal: () => new AbortController().signal,
        fetchImpl: async (url) => {
            if (url.endsWith("/oauth2/token")) {
                return new Response(JSON.stringify({ access_token: "mock-discord-token" }), {
                    status: 200,
                    headers: { "Content-Type": "application/json" }
                });
            }
            assert.equal(url, "https://discord.com/api/v10/users/@me");
            return new Response(JSON.stringify({
                id: "123456789012345678",
                username: "test-user",
                global_name: "Test User"
            }), {
                status: 200,
                headers: { "Content-Type": "application/json" }
            });
        },
        getUserTotal: userId => userId === "123456789012345678" ? 42 : 0,
        getUserBalance: userId => userId === "123456789012345678" ? 1000 : 0,
        findPreviousGame: async (_userId, request) => {
            const previous = transactions.get(request.requestId);
            return previous ? { ...previous, replayed: true } : null;
        },
        consumeRateLimit: async (key, { limit, windowMs, cooldownMs = 0, now }) => {
            rateKeys.push(key);
            const recent = (rateEntries.get(key) || []).filter(timestamp => now - timestamp < windowMs);
            const lastRequest = recent[recent.length - 1];
            const wait = recent.length >= limit
                ? recent[0] + windowMs - now
                : lastRequest && cooldownMs > 0
                    ? lastRequest + cooldownMs - now
                    : 0;
            if (wait > 0) return Math.max(1, Math.ceil(wait / 1000));
            recent.push(now);
            rateEntries.set(key, recent);
            return 0;
        },
        playGame: (userId, request) => {
            playCalls.push(userId);
            const result = {
                game: request.game,
                bet: request.bet,
                outcome: "heads",
                payout: request.bet * 2,
                balance: 1000 + request.bet
            };
            transactions.set(request.requestId, result);
            return { ...result, replayed: false };
        }
    });
    const app = express();
    app.use(express.json());
    app.use("/api/terminal", router);
    const server = await new Promise(resolve => {
        const listeningServer = app.listen(0, "127.0.0.1", () => resolve(listeningServer));
    });
    servers.push(server);
    return {
        baseUrl: `http://127.0.0.1:${server.address().port}/api/terminal`,
        playCalls,
        rateKeys
    };
}

test("OAuth binds a one-use session to the Discord user and casino requests to that session", async () => {
    const { baseUrl, playCalls } = await createApiServer();
    const state = randomBytes(32).toString("base64url");
    const redirectUri = "http://127.0.0.1:45678/callback";
    const startUrl = new URL(`${baseUrl}/oauth/start`);
    startUrl.searchParams.set("state", state);
    startUrl.searchParams.set("redirect_uri", redirectUri);

    const start = await fetch(startUrl, { redirect: "manual" });
    assert.equal(start.status, 302);
    const discordAuthorize = new URL(start.headers.get("location"));
    assert.equal(discordAuthorize.origin, "https://discord.com");
    assert.equal(discordAuthorize.searchParams.get("state"), state);

    const callback = await fetch(
        `${baseUrl}/oauth/callback?state=${encodeURIComponent(state)}&code=mock-code`,
        { redirect: "manual" }
    );
    assert.equal(callback.status, 302);
    const localCallback = new URL(callback.headers.get("location"));
    assert.equal(localCallback.origin, "http://127.0.0.1:45678");
    assert.equal(localCallback.searchParams.get("state"), state);

    const code = localCallback.searchParams.get("code");
    const exchange = await fetch(`${baseUrl}/oauth/exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code })
    });
    assert.equal(exchange.status, 200);
    const session = await exchange.json();
    assert.equal(session.user.id, "123456789012345678");

    const reusedCode = await fetch(`${baseUrl}/oauth/exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code })
    });
    assert.equal(reusedCode.status, 401);

    const unauthenticated = await fetch(`${baseUrl}/account`);
    assert.equal(unauthenticated.status, 401);
    const account = await fetch(`${baseUrl}/account`, {
        headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    assert.deepEqual(await account.json(), {
        user: { id: "123456789012345678", username: "Test User" },
        totalCount: 42,
        balance: 1000
    });

    const invalidBet = await fetch(`${baseUrl}/casino`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${session.accessToken}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ game: "slot", bet: 0, requestId: randomBytes(16).toString("hex") })
    });
    assert.equal(invalidBet.status, 400);
    assert.equal(playCalls.length, 0);

    const requestId = "10e2a04a-62b9-4c64-bb89-820f1d9c0123";
    const gameRequest = {
        game: "coinflip",
        bet: 25,
        choice: "heads",
        requestId,
        userId: "999999999999999999"
    };
    const gameOptions = {
        method: "POST",
        headers: {
            Authorization: `Bearer ${session.accessToken}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(gameRequest)
    };
    const firstGame = await fetch(`${baseUrl}/casino`, gameOptions);
    assert.equal(firstGame.status, 200);
    const repeatedGame = await fetch(`${baseUrl}/casino`, gameOptions);
    assert.equal(repeatedGame.status, 200);
    assert.equal((await repeatedGame.json()).replayed, true);
    assert.deepEqual(playCalls, ["123456789012345678"]);

    const rapidGame = await fetch(`${baseUrl}/casino`, {
        ...gameOptions,
        body: JSON.stringify({ ...gameRequest, requestId: "20e2a04a-62b9-4c64-bb89-820f1d9c0123" })
    });

    test("Terminal rate-limit identity ignores spoofed forwarding headers from an untrusted peer", async () => {
        const { baseUrl, rateKeys } = await createApiServer("203.0.113.10");
        for (const spoofedIp of ["198.51.100.10", "198.51.100.99"]) {
            const startUrl = new URL(`${baseUrl}/oauth/start`);
            startUrl.searchParams.set("state", randomBytes(32).toString("base64url"));
            startUrl.searchParams.set("redirect_uri", "http://127.0.0.1:45678/callback");
            const response = await fetch(startUrl, {
                redirect: "manual",
                headers: { "X-Real-IP": spoofedIp }
            });
            assert.equal(response.status, 302);
        }
        const oauthKeys = rateKeys.filter(key => key.startsWith("oauth-start:"));
        assert.equal(oauthKeys.length, 2);
        assert.equal(oauthKeys[0], oauthKeys[1]);
    });
    assert.equal(rapidGame.status, 429);
});

test("OAuth rejects non-loopback callback URLs and replayed state", async () => {
    const { baseUrl } = await createApiServer();
    const state = randomBytes(32).toString("base64url");
    const invalidStart = new URL(`${baseUrl}/oauth/start`);
    invalidStart.searchParams.set("state", state);
    invalidStart.searchParams.set("redirect_uri", "https://attacker.example/callback");
    assert.equal((await fetch(invalidStart)).status, 400);

    const validStart = new URL(`${baseUrl}/oauth/start`);
    validStart.searchParams.set("state", state);
    validStart.searchParams.set("redirect_uri", "http://127.0.0.1:45678/callback");
    assert.equal((await fetch(validStart, { redirect: "manual" })).status, 302);
    const firstCallback = await fetch(
        `${baseUrl}/oauth/callback?state=${encodeURIComponent(state)}&code=first-code`,
        { redirect: "manual" }
    );
    assert.equal(firstCallback.status, 302);
    const replayedCallback = await fetch(
        `${baseUrl}/oauth/callback?state=${encodeURIComponent(state)}&code=second-code`,
        { redirect: "manual" }
    );
    assert.equal(replayedCallback.status, 400);
});
