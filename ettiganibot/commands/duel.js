import { MessageFlags } from "discord.js";
import { createDuelChallenge } from "../src/duelInteraction.js";
import { DUEL_MAXIMUM_BET } from "../src/duelStore.js";

export const data = {
    name: "duel",
    description: "ユーザー同士でettigani$を賭けてブラックジャック対戦を申し込みます",
    options: [
        {
            name: "opponent",
            description: "対戦を申し込むユーザー",
            type: 6,
            required: true
        },
        {
            name: "bet",
            description: "双方が賭けるettigani$額",
            type: 4,
            required: true,
            min_value: 1,
            max_value: DUEL_MAXIMUM_BET
        }
    ]
};

function messageFor(error) {
    if (error?.message === "INSUFFICIENT_BALANCE") {
        return "あなたか対戦相手のettigani$残高が不足しています。";
    }
    if (error?.message === "USER_ALREADY_IN_DUEL") {
        return "あなたか対戦相手は、すでに別のDUEL申し込みまたは対戦に参加しています。";
    }
    if (error?.message === "INVALID_BET") {
        return "BETは1以上50,000,000以下の整数にしてください。";
    }
    return null;
}

export async function execute(interaction) {
    if (!interaction.guildId) {
        await interaction.reply({
            content: "/duelはサーバー内で使用してください。",
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    const opponent = interaction.options.getUser("opponent", true);
    const bet = interaction.options.getInteger("bet", true);
    if (opponent.id === interaction.user.id) {
        await interaction.reply({
            content: "自分自身にはDUELを申し込めません。",
            flags: MessageFlags.Ephemeral
        });
        return;
    }
    if (opponent.bot) {
        await interaction.reply({
            content: "BotにはDUELを申し込めません。",
            flags: MessageFlags.Ephemeral
        });
        return;
    }
    if (!Number.isSafeInteger(bet) || bet < 1 || bet > DUEL_MAXIMUM_BET) {
        await interaction.reply({
            content: "BETは1以上50,000,000以下の整数にしてください。",
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    try {
        await createDuelChallenge(interaction, opponent.id, bet);
    } catch (error) {
        const message = messageFor(error);
        if (message) {
            await interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
            return;
        }
        console.error("DUEL申し込みの作成に失敗しました:", error);
        throw error;
    }
}
