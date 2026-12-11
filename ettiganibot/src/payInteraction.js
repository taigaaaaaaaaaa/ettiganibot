import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags
} from "discord.js";
import {
    cancelPayConfirmation,
    completePayConfirmation,
    createPayConfirmation
} from "./casinoStore.js";

export const PAY_CONFIRMATION_TTL_MS = 60_000;
export const PAY_COOLDOWN_MS = 10_000;

const cooldownUntil = new Map();
const transactionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function button(customId, label, style) {
    return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);
}

function confirmationComponents(transactionId) {
    return [new ActionRowBuilder().addComponents(
        button(`pay:confirm:${transactionId}`, "✅ 送金する", ButtonStyle.Success),
        button(`pay:cancel:${transactionId}`, "❌ キャンセル", ButtonStyle.Secondary)
    )];
}

export function getPayCooldownRemaining(userId, now = Date.now()) {
    const until = cooldownUntil.get(userId) ?? 0;
    if (until <= now) {
        cooldownUntil.delete(userId);
        return 0;
    }
    return until - now;
}

export async function createPayRequest(interaction, recipient, amount) {
    const remaining = getPayCooldownRemaining(interaction.user.id);
    if (remaining > 0) {
        await interaction.reply({
            content: `⏳ 送金のクールダウン中です。\nあと${Math.ceil(remaining / 1000)}秒待ってから、もう一度お試しください。`,
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    const result = await createPayConfirmation({
        senderId: interaction.user.id,
        recipientId: recipient.id,
        amount,
        commandInteractionId: interaction.id,
        guildId: interaction.guildId ?? null,
        channelId: interaction.channelId ?? null
    });

    if (result.status === "pending") {
        if (typeof result.balance === "undefined") {
            await interaction.reply({
                content: "⌛ 既に送金確認が待機中です。先に既存の確認を完了・キャンセルするか、期限切れをお待ちください。",
                flags: MessageFlags.Ephemeral
            });
            return;
        }
        await interaction.reply({
            content: [
                "💸 ettigani$ 送金確認",
                "",
                `送金先：<@${recipient.id}>`,
                `送金額：${amount.toLocaleString("ja-JP")} ettigani$`,
                `現在の残高：${result.balance.toLocaleString("ja-JP")} ettigani$`,
                `送金後の残高：${(BigInt(result.balance) - amount).toLocaleString("ja-JP")} ettigani$`,
                "",
                "⚠️ 送金完了後は取り消せません。",
                "確認画面の有効期限は60秒です。"
            ].join("\n"),
            components: confirmationComponents(result.transaction.transactionId),
            allowedMentions: { parse: [] },
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    if (result.status === "insufficient-balance") {
        await interaction.reply({
            content: `❌ 残高が不足しています。\n\n必要額：${amount.toLocaleString("ja-JP")} ettigani$\n現在残高：${result.balance.toLocaleString("ja-JP")} ettigani$`,
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    throw new Error("INVALID_PAY_CONFIRMATION_RESULT");
}

async function replySafely(interaction, content) {
    try {
        const response = { content, flags: MessageFlags.Ephemeral };
        if (interaction.replied || interaction.deferred) {
            await interaction.followUp(response);
        } else {
            await interaction.reply(response);
        }
    } catch (error) {
        console.error("送金ボタンへのエラー応答に失敗しました:", error?.message ?? error);
    }
}

async function updateSafely(interaction, content) {
    try {
        await interaction.update({ content, components: [], allowedMentions: { parse: [] } });
    } catch (error) {
        console.error("送金確認画面の更新に失敗しました:", error?.message ?? error);
    }
}

async function sendRecipientNotification(client, transaction, recipientBalance) {
    try {
        const recipient = await client.users.fetch(transaction.recipientId);
        await recipient.send([
            "💰 ettigani$を受け取りました！",
            "",
            `<@${transaction.senderId}> からあなたへ`,
            `${transaction.amount.toLocaleString("ja-JP")} ettigani$ が送金されました！`,
            "",
            "現在の残高：",
            `${recipientBalance.toLocaleString("ja-JP")} ettigani$`,
            "",
            "取引ID：",
            transaction.transactionId
        ].join("\n"));
    } catch (error) {
        console.error("送金完了後の受取人DM送信に失敗しました:", error?.message ?? error);
    }
}

function resultMessage(result) {
    const { transaction } = result;
    if (result.status === "completed") {
        return [
            "✅ ettigani$を送金しました！",
            "",
            `送金先：<@${transaction.recipientId}>`,
            `送金額：${transaction.amount.toLocaleString("ja-JP")} ettigani$`,
            `送金後の残高：${result.senderBalance.toLocaleString("ja-JP")} ettigani$`,
            `取引ID：${transaction.transactionId}`,
            "",
            "送金後は取り消せません。"
        ].join("\n");
    }
    if (result.status === "cancelled") return "❌ 送金をキャンセルしました。残高は変更されていません。";
    if (result.status === "expired") return "⌛ この送金確認は期限切れです。";
    if (result.status === "insufficient-balance") {
        return [
            "❌ 残高が不足しています。",
            "",
            `必要額：${transaction.amount.toLocaleString("ja-JP")} ettigani$`,
            `現在残高：${result.balance.toLocaleString("ja-JP")} ettigani$`,
            "",
            "送金は実行されませんでした。"
        ].join("\n");
    }
    if (result.status === "failed") return "❌ 送金を完了できませんでした。残高は変更されていません。";
    return "❌ この送金確認は既に処理されています。";
}

export async function handlePayInteraction(interaction) {
    const match = /^pay:(confirm|cancel):(.+)$/.exec(interaction.customId ?? "");
    if (!match || !transactionIdPattern.test(match[2])) {
        await replySafely(interaction, "❌ この送金確認は無効です。");
        return;
    }

    let result;
    try {
        result = match[1] === "confirm"
            ? await completePayConfirmation(match[2], interaction.user.id, interaction.id)
            : await cancelPayConfirmation(match[2], interaction.user.id, interaction.id);
    } catch (error) {
        console.error("送金処理に失敗しました:", error);
        await replySafely(interaction, "❌ 送金処理に失敗しました。残高は変更されていません。時間をおいて再度お試しください。");
        return;
    }

    if (result.status === "unauthorized") {
        await replySafely(interaction, "❌ この送金確認を操作する権限がありません。");
        return;
    }

    if (result.status === "completed") {
        cooldownUntil.set(result.transaction.senderId, result.transaction.completedAt + PAY_COOLDOWN_MS);
        await sendRecipientNotification(interaction.client, result.transaction, result.recipientBalance);
    }
    await updateSafely(interaction, resultMessage(result));
}

