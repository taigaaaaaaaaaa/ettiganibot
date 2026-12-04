import assert from "node:assert/strict";
import { test } from "node:test";
import {
  containsCrabKeyword,
  generateCrabReply,
  handleCrabAiMessage,
} from "../src/crabAiReply.js";

test("detects crab words and common spelling variations", () => {
  for (const content of [
    "カニが好き",
    "かに食べたい",
    "蟹を見つけた",
    "タラバガニ",
    "がに料理",
    "えっちがに",
    "ｴｯﾁｶﾆ",
  ]) {
    assert.equal(containsCrabKeyword(content), true, content);
  }

  assert.equal(containsCrabKeyword("今日はいい天気"), false);
  assert.equal(containsCrabKeyword(null), false);
});

test("sends a short Japanese prompt to Gemini and returns its reply", async () => {
  let requestUrl;
  let requestOptions;
  const reply = await generateCrabReply("カニの種類を教えて", {
    apiKey: "test-api-key",
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{ text: "ズワイガニやタラバガニが有名だよ。" }],
            },
          }],
        }),
      };
    },
  });

  assert.equal(reply, "ズワイガニやタラバガニが有名だよ。");
  assert.match(requestUrl, /models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(requestOptions.headers["x-goog-api-key"], "test-api-key");
  assert.equal(requestOptions.method, "POST");
  const body = JSON.parse(requestOptions.body);
  assert.match(body.systemInstruction.parts[0].text, /短く/);
  assert.equal(body.contents[0].parts[0].text, "カニの種類を教えて");

  const shortened = await generateCrabReply("カニ", {
    apiKey: "test-api-key",
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        candidates: [{
          content: { parts: [{ text: "か".repeat(150) }] },
        }],
      }),
    }),
  });
  assert.equal(Array.from(shortened).length, 120);
  assert.ok(shortened.endsWith("…"));
});

test("reports Gemini API errors and missing response text", async () => {
  await assert.rejects(
    generateCrabReply("カニ", {
      apiKey: "test-api-key",
      fetchImpl: async () => ({
        ok: false,
        status: 429,
        text: async () => "rate limited",
      }),
    }),
    /Gemini API エラー \(429\): rate limited/,
  );

  await assert.rejects(
    generateCrabReply("カニ", {
      apiKey: "test-api-key",
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ candidates: [] }),
      }),
    }),
    /返信テキストが返されませんでした/,
  );
});

test("replies at most once per guild during the cooldown", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const originalApiKey = process.env.GEMINI_API_KEY;
  let apiCalls = 0;
  process.env.GEMINI_API_KEY = "test-api-key";
  globalThis.fetch = async () => {
    apiCalls += 1;
    return {
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "カニはおいしいよ。" }] } }],
      }),
    };
  };
  console.error = () => {};
  t.after(() => {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    if (originalApiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = originalApiKey;
    }
  });

  const replies = [];
  const makeMessage = (guildId) => ({
    guildId,
    content: "カニってどんな生き物？",
    author: { bot: false },
    reply: async (content) => replies.push(content),
  });

  assert.equal(await handleCrabAiMessage(makeMessage("crab-ai-guild-one")), true);
  assert.equal(await handleCrabAiMessage(makeMessage("crab-ai-guild-one")), false);
  assert.equal(await handleCrabAiMessage(makeMessage("crab-ai-guild-two")), true);
  assert.equal(apiCalls, 2);
  assert.deepEqual(replies, ["カニはおいしいよ。", "カニはおいしいよ。"]);
});
