import { getBalance, runCasinoGame } from "../src/casinoStore.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from "discord.js";
import { logCasinoEvent } from "../src/casinoLogger.js";
import { drawSlotSymbol, getSlotPayout } from "../src/casinoGames.js";

const MAXIMUM_BET = 50_000_000;

function createContinueButton(userId, gameId, disabled = false) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`slot:continue:${userId}:${gameId}`)
            .setLabel("続ける")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(disabled)
    );
}

const payoutTable =
    "📋 配当表\n" +
    "🍋 2つ: 3倍 / 3つ: 5倍\n" +
    "🍒 2つ: 5倍 / 3つ: 10倍\n" +
    "🔔 2つ: 10倍 / 3つ: 15倍\n" +
    "⭐ 2つ: 15倍 / 3つ: 30倍\n" +
    "7️⃣ 2つ: 30倍 / 3つ: 50倍\n" +
    "🦀 2つ: 50倍 / 3つ: 100倍";

export const data = {
    name: "slot",
    description: "ettigani$を賭けてスロットを回します",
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

export async function execute(interaction) {
    const bet = interaction.options.getInteger("bet");
    const userId = interaction.user.id;
    const guildId = interaction.guildId;

    if (!Number.isSafeInteger(bet) || bet < 1 || bet > MAXIMUM_BET) {
        await interaction.reply({ content: "ベット額は1以上5,000万以下の整数にしてね。", flags: MessageFlags.Ephemeral });
        return;
    }

    const gameId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let message;
    let finished = false;

    const playRound = async () => {
        let round;
        try {
            round = await runCasinoGame(guildId, userId, balance => {
                if (balance < bet) throw new Error("INSUFFICIENT_BALANCE");
                const result = [drawSlotSymbol(), drawSlotSymbol(), drawSlotSymbol()];
                const payout = getSlotPayout(result, bet);
                return {
                    delta: payout.amount - bet,
                    result: { symbols: result, payout }
                };
            });
        } catch (error) {
            if (error.message !== "INSUFFICIENT_BALANCE") throw error;
            finished = true;
            await message.edit({
                content: "コインが足りないよ。",
                components: [createContinueButton(userId, gameId, true)]
            });
            return;
        }

        const { symbols: result, payout, balance } = round;
        logCasinoEvent(interaction, "slot", {
            ベット: `${bet} ettigani$`,
            結果: result.join(" "),
            配当: `${payout.multiplier}倍 (${payout.amount} ettigani$)`,
            残高: `${balance} ettigani$`
        });
        const payoutText = payout.amount > 0
            ? `\n🎉 ${payout.label}！配当 **${payout.multiplier}倍**（**${payout.amount} ettigani$**）！`
            : "\n今回ははずれだよ。配当 **0倍**。";

        await message.edit({
            content: `🎰 ${result.join(" | ")}${payoutText}\n残高: **${balance} ettigani$**`,
            components: [createContinueButton(userId, gameId)]
        });
    };

    const attachCollector = () => {
        const collector = message.createMessageComponentCollector({
            time: 120000,
            filter: component => component.customId.startsWith(`slot:continue:${userId}:`)
        });

        collector.on("collect", async component => {
            if (component.user.id !== userId) {
                await component.reply({ content: "このスロットは実行した本人だけ続けられます。", flags: MessageFlags.Ephemeral });
                return;
            }

            await component.deferUpdate();
            collector.stop("continued");
            await message.edit({
                content: "🎰 スロットを回しています...",
                components: []
            });
            await playRound();
            if (!finished) attachCollector();
        });

        collector.on("end", async (_, reason) => {
            if (reason === "time" && !finished) {
                finished = true;
                await message.edit({ components: [createContinueButton(userId, gameId, true)] }).catch(() => {});
            }
        });
    };

    if (await getBalance(guildId, userId) < bet) {
        await interaction.reply({ content: "コインが足りないよ。", flags: MessageFlags.Ephemeral });
        return;
    }

    await interaction.reply({ content: payoutTable });
    message = await interaction.channel.send({ content: "🎰 スロットを回しています..." });
    await playRound();
    if (!finished) attachCollector();
}
