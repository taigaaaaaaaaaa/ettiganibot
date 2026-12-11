import { MessageFlags } from "discord.js";
import { createPayRequest } from "../src/payInteraction.js";

export const data = {
    name: "pay",
    description: "ユーザーへettigani$を送金します",
    options: [
        {
            name: "user",
            description: "送金先のユーザー",
            type: 6,
            required: true
        },
        {
            name: "amount",
            description: "送金するettigani$額（1以上の整数）",
            type: 3,
            required: true,
            min_length: 1
        }
    ]
};

export async function execute(interaction) {
    const recipient = interaction.options.getUser("user", true);
    const amountText = interaction.options.getString("amount", true);

    if (recipient.id === interaction.user.id) {
        await interaction.reply({
            content: "❌ 自分自身には送金できません。",
            flags: MessageFlags.Ephemeral
        });
        return;
    }
    if (recipient.bot) {
        await interaction.reply({
            content: "❌ Botユーザーには送金できません。",
            flags: MessageFlags.Ephemeral
        });
        return;
    }
    if (typeof amountText !== "string" || !/^[0-9]+$/.test(amountText)) {
        await interaction.reply({
            content: "❌ 送金額は半角数字のみの正の整数にしてください。カンマや小数点は使えません。",
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    const amount = BigInt(amountText);
    if (amount < 1n) {
        await interaction.reply({
            content: "❌ 送金額は1以上にしてください。",
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    await createPayRequest(interaction, recipient, amount);
}
