import { randomInt, randomUUID } from "node:crypto";
import {
    finishBlackjackGame,
    getBalance,
    getPendingBlackjackGames,
    refundExpiredBlackjackGames,
    reserveBlackjackGame,
    updateBlackjackGame
} from "../src/casinoStore.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from "discord.js";
import { logCasinoEvent } from "../src/casinoLogger.js";

const MAXIMUM_BET = 50_000_000;
const GAME_TIMEOUT_MS = 120_000;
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
    return deck.splice(randomInt(deck.length), 1)[0];
}

function getHandValue(hand) {
    let value = hand.reduce((total, card) => total + card.value, 0);
    let aces = hand.filter(card => card.isAce).length;
    while (value > 21 && aces > 0) {
        value -= 10;
        aces--;
    }
    return value;
}

function isBlackjack(hand) {
    return hand.length === 2 && getHandValue(hand) === 21;
}

function formatHand(hand) {
    return hand.map(card => card.label).join(" ");
}

function createButtons(userId, gameId, disabled = false) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`blackjack:hit:${userId}:${gameId}`)
            .setLabel("ヒット")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(disabled),
        new ButtonBuilder()
            .setCustomId(`blackjack:stand:${userId}:${gameId}`)
            .setLabel("スタンド")
            .setStyle(ButtonStyle.Success)
            .setDisabled(disabled)
    );
}

function createContinueButton(userId, gameId, disabled = false) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`blackjack:continue:${userId}:${gameId}`)
            .setLabel("続ける")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(disabled)
    );
}

export const data = {
    name: "blackjack",
    description: "ettigani$を賭けてブラックジャックをします",
    options: [
        {
            name: "bet",
            description: "賭けるettigani$",
            type: 4,
            required: true,
            min_value: 1,
            max_value: MAXIMUM_BET
        }
    ]
};

function settleRound(game) {
    while (getHandValue(game.dealer) < 17) game.dealer.push(drawCard(game.deck));
    const playerValue = getHandValue(game.player);
    const dealerValue = getHandValue(game.dealer);

    if (isBlackjack(game.dealer)) {
        return { status: "settled", payout: 0, result: "ディーラーのブラックジャック。はずれだよ。" };
    }
    if (dealerValue > 21 || playerValue > dealerValue) {
        return {
            status: "settled",
            payout: game.bet * 2,
            result: `🎉 勝利！ **${game.bet * 2} ettigani$** を獲得！`
        };
    }
    if (playerValue === dealerValue) {
        return { status: "settled", payout: game.bet, result: "引き分けなのでベットを返却したよ。" };
    }
    return { status: "settled", payout: 0, result: "ディーラーの勝ち。はずれだよ。" };
}

function settlementResult(game) {
    const playerBlackjack = isBlackjack(game.player);
    const dealerBlackjack = isBlackjack(game.dealer);
    if (playerBlackjack || dealerBlackjack) {
        const payout = playerBlackjack && !dealerBlackjack
            ? Math.floor(game.bet * 2.5)
            : playerBlackjack ? game.bet : 0;
        const result = playerBlackjack && !dealerBlackjack
            ? `🎉 ブラックジャック！ **${payout} ettigani$** を獲得！`
            : playerBlackjack
                ? "お互いブラックジャックなのでベットを返却したよ。"
                : "ディーラーのブラックジャック。はずれだよ。";
        return { status: "settled", payout, result };
    }
    return null;
}

function gameContent(game, result, balance) {
    return `🃏 あなた: ${formatHand(game.player)}（${getHandValue(game.player)}）\n` +
        `ディーラー: ${formatHand(game.dealer)}（${getHandValue(game.dealer)}）\n` +
        `${result}\n残高: **${balance} ettigani$**`;
}

function logSettlement(interaction, game, result, payout, balance) {
    try {
        logCasinoEvent(interaction, "blackjack", {
            ベット: `${game.bet} ettigani$`,
            プレイヤー: `${formatHand(game.player)} (${getHandValue(game.player)})`,
            ディーラー: `${formatHand(game.dealer)} (${getHandValue(game.dealer)})`,
            結果: result,
            配当: `${payout} ettigani$`,
            残高: `${balance} ettigani$`
        });
    } catch (error) {
        console.error("ブラックジャックのログ記録に失敗しました:", error);
    }
}

async function showSettled(message, game, result, payout, balance, interaction) {
    if (interaction) logSettlement(interaction, game, result, payout, balance);
    await message.edit({
        content: gameContent(game, result, balance),
        components: [createContinueButton(game.userId, game.gameId)]
    });
    attachContinueCollector(message, game);
}

async function timeoutGame(message, game) {
    const outcome = await finishBlackjackGame(game.userId, game.gameId, {
        payout: game.bet,
        status: "refunded",
        result: "timeout"
    });
    if (outcome.status !== "refunded") return;
    await message.edit({
        content: `時間切れ。ベット **${game.bet} ettigani$** を返却したよ。\n残高: **${outcome.balance} ettigani$**`,
        components: [createContinueButton(game.userId, game.gameId)]
    });
    attachContinueCollector(message, game);
}

function attachContinueCollector(message, game) {
    const collector = message.createMessageComponentCollector({
        time: GAME_TIMEOUT_MS,
        filter: component => component.customId === `blackjack:continue:${game.userId}:${game.gameId}`
    });

    collector.on("collect", async component => {
        if (component.user.id !== game.userId) {
            await component.reply({
                content: "このブラックジャックは実行した本人だけ続けられます。",
                flags: MessageFlags.Ephemeral
            });
            return;
        }
        await component.deferUpdate();
        collector.stop("continued");
        await startGame(component.message, game.guildId, game.userId, game.bet, component);
    });

    collector.on("end", async (_, reason) => {
        if (reason === "time") {
            await message.edit({ components: [createContinueButton(game.userId, game.gameId, true)] }).catch(error => {
                console.error("ブラックジャックの続行ボタンを更新できません:", error.message);
            });
        }
    });
}

function renderActiveGame(message, game) {
    return message.edit({
        content: `🃏 あなた: ${formatHand(game.player)}（${getHandValue(game.player)}）\n` +
            `ディーラー: ${game.dealer[0].label} ?\nヒットかスタンドを選んでね。`,
        components: [createButtons(game.userId, game.gameId)]
    });
}

function attachGameCollector(message, game) {
    const remaining = game.expiresAt - Date.now();
    if (remaining <= 0) {
        void timeoutGame(message, game).catch(error => {
            console.error("ブラックジャックの期限切れ返金に失敗しました:", error);
        });
        return;
    }
    const collector = message.createMessageComponentCollector({
        time: remaining,
        filter: component => component.customId.startsWith(`blackjack:`)
    });

    collector.on("collect", async component => {
        const [prefix, action, targetUserId, targetGameId] = component.customId.split(":");
        if (prefix !== "blackjack" || !["hit", "stand"].includes(action) ||
            targetUserId !== game.userId || targetGameId !== game.gameId) return;
        if (component.user.id !== game.userId) {
            await component.reply({
                content: "このブラックジャックは実行した本人だけ操作できます。",
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        await component.deferUpdate();
        let outcome;
        try {
            outcome = await updateBlackjackGame(game.userId, game.gameId, component.id, current => {
                if (current.expiresAt <= Date.now()) {
                    return { status: "refunded", payout: current.bet, result: "timeout" };
                }
                if (action === "hit") current.player.push(drawCard(current.deck));
                if (action === "hit" && getHandValue(current.player) > 21) {
                    return { status: "settled", payout: 0, result: "💥 バースト。はずれだよ。" };
                }
                if (action === "hit" && getHandValue(current.player) < 21) return { status: "active" };
                return settleRound(current);
            });
        } catch (error) {
            console.error(`ブラックジャックの操作を保存できませんでした (${game.gameId}):`, error);
            await message.edit({
                content: "ゲーム状態を保存できなかったため、この操作は反映されていません。もう一度試してください。",
                components: [createButtons(game.userId, game.gameId)]
            }).catch(editError => {
                console.error("ブラックジャックの保存エラーを表示できません:", editError.message);
            });
            return;
        }

        if (outcome.status === "active") {
            await renderActiveGame(message, outcome.game);
            return;
        }
        if (outcome.status === "settled") {
            collector.stop("finished");
            await showSettled(message, outcome.game, outcome.result, outcome.payout, outcome.balance, component);
            return;
        }
        if (outcome.status === "refunded") {
            collector.stop("finished");
            await message.edit({
                content: `時間切れ。ベット **${game.bet} ettigani$** を返却したよ。\n残高: **${outcome.balance} ettigani$**`,
                components: [createContinueButton(game.userId, game.gameId)]
            });
            attachContinueCollector(message, game);
        }
    });

    collector.on("end", async (_, reason) => {
        if (reason === "time") await timeoutGame(message, game).catch(error => {
            console.error("ブラックジャックの期限切れ返金に失敗しました:", error);
        });
    });
}

async function startGame(message, guildId, userId, bet, interaction) {
    const deck = createDeck();
    const game = {
        gameId: randomUUID(),
        userId,
        guildId,
        channelId: message.channelId,
        messageId: message.id,
        bet,
        deck,
        player: [drawCard(deck), drawCard(deck)],
        dealer: [drawCard(deck), drawCard(deck)],
        expiresAt: Date.now() + GAME_TIMEOUT_MS
    };

    try {
        await reserveBlackjackGame(userId, bet, game);
    } catch (error) {
        if (error.message !== "INSUFFICIENT_BALANCE") throw error;
        await message.edit({
            content: "コインが足りないよ。",
            components: [createContinueButton(userId, game.gameId, true)]
        });
        return;
    }

    const immediate = settlementResult(game);
    if (immediate) {
        try {
            const outcome = await updateBlackjackGame(userId, game.gameId, `initial:${game.gameId}`, () => immediate);
            await showSettled(message, outcome.game, outcome.result, outcome.payout, outcome.balance, interaction);
        } catch (error) {
            console.error(`ブラックジャックの初期決済に失敗しました (${game.gameId}):`, error);
            await message.edit({
                content: "決済を保存できませんでした。操作を再試行するか、期限切れ後にベットが返金されます。",
                components: [createButtons(userId, game.gameId)]
            });
            attachGameCollector(message, game);
        }
        return;
    }

    attachGameCollector(message, game);
    await renderActiveGame(message, game);
}

export async function recoverBlackjackGames(client) {
    const expired = await refundExpiredBlackjackGames();
    const notify = async ({ userId, game }) => {
        try {
            const channel = await client.channels.fetch(game.channelId);
            const message = await channel?.messages?.fetch(game.messageId);
            if (message) {
                const balance = await getBalance(game.guildId, userId);
                await message.edit({
                    content: `時間切れ。ベット **${game.bet} ettigani$** を返却したよ。\n残高: **${balance} ettigani$**`,
                    components: [createContinueButton(userId, game.gameId)]
                });
                attachContinueCollector(message, { ...game, userId });
            }
        } catch (error) {
            console.error(`ブラックジャックの返金通知に失敗しました (${game.gameId}):`, error.message);
        }
    };
    for (const item of expired) await notify(item);

    for (const game of await getPendingBlackjackGames()) {
        if (game.expiresAt <= Date.now()) {
            const refunded = await finishBlackjackGame(game.userId, game.gameId, {
                payout: game.bet,
                status: "refunded",
                result: "timeout"
            });
            if (refunded.status === "refunded") await notify({ userId: game.userId, game });
            continue;
        }
        try {
            const channel = await client.channels.fetch(game.channelId);
            const message = await channel?.messages?.fetch(game.messageId);
            if (!message) throw new Error("Blackjack message is unavailable");
            await renderActiveGame(message, game);
            attachGameCollector(message, game);
        } catch (error) {
            console.error(`ブラックジャックの復旧に失敗しました (${game.gameId}):`, error.message);
            const refunded = await finishBlackjackGame(game.userId, game.gameId, {
                payout: game.bet,
                status: "refunded",
                result: "recovery-failed"
            });
            if (refunded.status === "refunded") await notify({ userId: game.userId, game });
        }
    }
}

export async function execute(interaction) {
    const bet = interaction.options.getInteger("bet");
    const userId = interaction.user.id;
    const guildId = interaction.guildId;

    if (!Number.isSafeInteger(bet) || bet < 1 || bet > MAXIMUM_BET) {
        await interaction.reply({
            content: "ベット額は1以上5,000万以下の整数にしてね。",
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    await interaction.reply({ content: "🃏 ブラックジャックを準備しています..." });
    const message = await interaction.fetchReply();
    await startGame(message, guildId, userId, bet, interaction);
}
