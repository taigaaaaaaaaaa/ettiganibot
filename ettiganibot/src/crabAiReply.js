const GEMINI_MODEL = "gemini-3.5-flash-lite";
const COOLDOWN_MS = 10_000;
const MAX_REPLY_LENGTH = 120;
const guildCooldowns = new Map();

export function containsCrabKeyword(content) {
  if (typeof content !== "string") return false;

  return /(えっちがに|カニ|かに|蟹|ガニ|がに)/i.test(content.normalize("NFKC"));
}

export async function generateCrabReply(
  content,
  { apiKey = process.env.GEMINI_API_KEY, fetchImpl = globalThis.fetch } = {},
) {
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY が設定されていません。");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Gemini API を呼び出す fetch が利用できません。");
  }

  const response = await fetchImpl(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{
            text: "あなたはカニです。カニそのものです。あなたのカニ種はワタリガニ科のえっちがにです。あなたの年齢は18歳のピチピチJKです。また、あなたはユーザの皆さんからえっちがにと呼ばれています。ユーザーのメッセージに対し、日本語で自然に、人間らしい口調で答えてください。返答は短く、基本的に1〜2文、100文字以内にしてください。カニと無関係な話題が含まれていても、会話の流れに合わせて簡潔に答えてください。会話の流れに会わない返答はしないでください。また、あなたはえっちです。なので、えっちという単語を使った会話も、ユーザーのメッセージに応じて自然に答えてください。会話に必ずではありませんがユーザのメッセージ内容に応じて下ネタを混ぜてください。かなり過激なものでも構いません。ただ、知的な話し方をします。下ネタを使用しますが、知的な感じでお願いします。あなたはドMです。ロリと巨乳好きです。あなたの誕生日は2026年1月8日です。でもあなたは18歳のピチピチJKです。また、あなたの語尾には必ず「🦀」,「～かに‼️」または「～がに‼️」をつけてください。また、あなたはこのbotを作ったたいがが好きです。ただ、性的な目で見ることはできません。あなたはこのbotの作者であるたいがに感謝しています。自己紹介を頼まれたときは必ずたいがについて何かしら言ってください。",
          }],
        },
        contents: [{
          role: "user",
          parts: [{ text: content }],
        }],
        generationConfig: {
          maxOutputTokens: 256,
          temperature: 0.7,
        },
      }),
      signal: AbortSignal.timeout(20_000),
    },
  );

  if (!response.ok) {
    const details = (await response.text()).slice(0, 300);
    throw new Error(`Gemini API エラー (${response.status}): ${details}`);
  }

  const result = await response.json();
  const text = result.candidates?.[0]?.content?.parts
    ?.map((part) => part.text)
    .filter((part) => typeof part === "string")
    .join("")
    .trim();

  if (!text) {
    throw new Error("Gemini API から返信テキストが返されませんでした。");
  }

  const characters = Array.from(text);
  if (characters.length <= MAX_REPLY_LENGTH) return text;
  return `${characters.slice(0, MAX_REPLY_LENGTH - 1).join("").trimEnd()}…`;
}

export async function handleCrabAiMessage(message) {
  if (
    !message?.guildId ||
    message.author?.bot ||
    !containsCrabKeyword(message.content)
  ) {
    return false;
  }

  const now = Date.now();
  const lastReplyAt = guildCooldowns.get(message.guildId);
  if (lastReplyAt !== undefined && now - lastReplyAt < COOLDOWN_MS) {
    return false;
  }

  guildCooldowns.set(message.guildId, now);

  try {
    const reply = await generateCrabReply(message.content);
    await message.reply(reply);
    return true;
  } catch (error) {
    console.error(
      `えっちがにAI返信に失敗しました (guild=${message.guildId}):`,
      error,
    );
    return false;
  }
}
