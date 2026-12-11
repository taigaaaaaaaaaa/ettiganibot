import { randomUUID } from "node:crypto";
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle
} from "discord.js";
import {
    applyDuelAction as applyDuelGameAction,
    createDuelGame,
    getDuelPlayer,
    getHandValue
} from "./duelGame.js";
import {
    acceptDuelMatch,
    applyDuelAction as persistDuelAction,
    beginDuelSettlementForCompletedGame,
    cancelDuelMatchForRecovery,
    completeDuelRefund,
    createDuelMatch,
    expireDuelMatches,
    getDuelMatch,
    getDuelMatchesNeedingMessageSync,
    getOpenDuelMatches,
    markDuelMessagePublished,
    refundDuelMatchForRecovery,
    resolveDuelInvite,
    settleDuelMatch,
    setDuelMessage,
    startAcceptedDuelMatch,
    DUEL_MAXIMUM_BET
} from "./duelStore.js";

let sweepRunning = false;
const publicMessageQueues = new Map();

function button(customId, label, style) {
    return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);
}

function mentions(match) {
    return { users: [match.playerAId, match.playerBId], parse: [] };
}

function invitationContent(match) {
    return [
        "⚔️ ETTIGANI DUEL",
        "",
        `<@${match.playerAId}> が <@${match.playerBId}> に勝負を申し込みました！`,
        "",
        "🃏 BLACKJACK",
        `<@${match.playerAId}>`,
        `RATE ${match.preMatchRating.playerA.toLocaleString("ja-JP")}`,
        "",
        "      VS",
        "",
        `<@${match.playerBId}>`,
        `RATE ${match.preMatchRating.playerB.toLocaleString("ja-JP")}`,
        "",
        "💰 BET",
        `${match.bet.toLocaleString("ja-JP")} ettigani$（双方）`,
        "",
        "🏆 POT",
        `${match.pot.toLocaleString("ja-JP")} ettigani$`,
        "",
        "対戦の有効期限は60秒です。承諾時に双方の残高を再確認します。"
    ].join("\n");
}

function invitationComponents(match) {
    return [
        new ActionRowBuilder().addComponents(
            button(`duel:invite:accept:${match.matchId}`, "⚔️ 対戦を受ける", ButtonStyle.Success),
            button(`duel:invite:decline:${match.matchId}`, "❌ 拒否", ButtonStyle.Secondary)
        ),
        new ActionRowBuilder().addComponents(
            button(`duel:invite:cancel:${match.matchId}`, "🗑️ 申し込みを取り消す", ButtonStyle.Danger)
        )
    ];
}

function publicGameContent(match) {
    return [
        "⚔️ ETTIGANI DUEL — BLACKJACK",
        "",
        `<@${match.playerAId}> VS <@${match.playerBId}>`,
        `BET ${match.bet.toLocaleString("ja-JP")} ettigani$ each  •  POT ${match.pot.toLocaleString("ja-JP")} ettigani$`,
        "",
        "各プレイヤーが独立して操作します。相手の手札・操作状況は公開されません。",
        "両者の操作完了後に結果を公開します。下のボタンから自分の手札を確認してください。"
    ].join("\n");
}

function publicGameComponents(match) {
    return [new ActionRowBuilder().addComponents(
        button(`duel:view:${match.matchId}`, "🃏 自分の手札を見る", ButtonStyle.Primary)
    )];
}

function formatHand(hand) {
    return hand.map(card => card.label).join(" ");
}

function privatePlayerContent(match, userId) {
    const player = getDuelPlayer(match.game, userId);
    if (!player) throw new Error("UNAUTHORIZED_DUEL_ACTION");
    const dealerUpCard = match.game.dealer[0]?.label ?? "?";
    const status = player.finished
        ? "あなたの操作は完了しました。相手の完了を待っています。"
        : "あなたの判断で操作できます。相手の手札・操作状況は非公開です。";
    return [
        "🃏 ETTIGANI DUEL — あなた専用",
        "",
        `あなた: ${formatHand(player.hand)}（${getHandValue(player.hand)}）`,
        `ディーラー: ${dealerUpCard} ?`,
        "",
        status
    ].join("\n");
}

function privatePlayerComponents(match, userId) {
    const player = getDuelPlayer(match.game, userId);
    if (!player || player.finished) return [];
    const components = [
        button(`duel:action:hit:${match.matchId}`, "HIT", ButtonStyle.Primary),
        button(`duel:action:stand:${match.matchId}`, "STAND", ButtonStyle.Success)
    ];
    if (player.hand.length === 2 && player.actions === 0) {
        components.push(button(`duel:action:double:${match.matchId}`, "DOUBLE HIT", ButtonStyle.Secondary));
    }
    return [new ActionRowBuilder().addComponents(components)];
}

function signed(value) {
    return value > 0 ? `+${value}` : String(value);
}

function finalContent(match) {
    const { result } = match;
    if (!result?.playerA || !result?.playerB || !result?.dealer || !result.result) {
        return "⚔️ DUELは返金で終了しました。RATEの変動はありません。";
    }
    const outcomeText = result.result.draw
        ? "🤝 DRAW"
        : `🏆 WINNER: <@${match.winnerId}>`;
    return [
        "⚔️ ETTIGANI DUEL — RESULT",
        "",
        `<@${match.playerAId}>: ${formatHand(result.playerA.hand)}（${result.result.playerA.value}）`,
        `<@${match.playerBId}>: ${formatHand(result.playerB.hand)}（${result.result.playerB.value}）`,
        `Dealer: ${formatHand(result.dealer.hand)}（${result.result.dealer.value}）`,
        "",
        `A: ${result.result.playerA.dealerResult}${result.result.playerA.natural ? " / NATURAL BLACKJACK" : ""}${result.result.playerA.bust ? " / BUST" : ""}`,
        `B: ${result.result.playerB.dealerResult}${result.result.playerB.natural ? " / NATURAL BLACKJACK" : ""}${result.result.playerB.bust ? " / BUST" : ""}`,
        outcomeText,
        "",
        `BET ${match.bet.toLocaleString("ja-JP")} each  •  POT ${match.pot.toLocaleString("ja-JP")} ettigani$`,
        `RATE: A ${match.preMatchRating.playerA} → ${match.postMatchRating.playerA} (${signed(match.ratingChange.playerA)})  |  B ${match.preMatchRating.playerB} → ${match.postMatchRating.playerB} (${signed(match.ratingChange.playerB)})`
    ].join("\n");
}

function refundedContent(match) {
    const reason = {
        timeout: "120秒間操作がなかったため",
        "invalid-game-state": "ゲーム状態を復旧できなかったため",
        "recovery-failed": "Bot再起動後にゲームを復旧できなかったため"
    }[match.refundReason] ?? "ゲームを正常に終了できなかったため";
    return [
        "⚔️ ETTIGANI DUEL — REFUNDED",
        "",
        `理由: ${reason}`,
        `双方へBET ${match.bet.toLocaleString("ja-JP")} ettigani$を返金しました。`,
        "RATEの変動はありません。"
    ].join("\n");
}

function cancelledContent(match) {
    const messages = {
        expired: "申し込みの有効期限が切れました。DUELは開始されていません。",
        declined: "対戦相手が申し込みを拒否しました。",
        "requester-cancelled": "申し込み者がDUELを取り消しました。",
        "insufficient-balance": "承諾時に残高不足が確認されたため、DUELをキャンセルしました。残高の引き落としはありません。",
        "recovery-failed": "Bot再起動後に申し込みを復旧できなかったため、DUELをキャンセルしました。",
        "invalid-invite-state": "申し込み状態を確認できなかったため、DUELをキャンセルしました。"
    };
    return `⚔️ ETTIGANI DUEL — CANCELLED\n\n${messages[match.cancelReason] ?? "DUELはキャンセルされました。"}`;
}

function resultComponents(match) {
    return [
        new ActionRowBuilder().addComponents(
            button(`duel:rematch:same:${match.matchId}`, "🔥 同額で再戦", ButtonStyle.Danger),
            button(`duel:rematch:change:${match.matchId}`, "💰 BETを変更して再戦", ButtonStyle.Primary),
            button(`duel:rematch:end:${match.matchId}`, "終了", ButtonStyle.Secondary)
        )
    ];
}

function renderMatch(match) {
    if (match.status === "pending") {
        return { content: invitationContent(match), components: invitationComponents(match) };
    }
    if (match.status === "playing") {
        return { content: publicGameContent(match), components: publicGameComponents(match) };
    }
    if (match.status === "settled") {
        return { content: finalContent(match), components: resultComponents(match) };
    }
    if (match.status === "refunded") {
        return { content: refundedContent(match), components: [] };
    }
    if (match.status === "expired") {
        return { content: cancelledContent({ ...match, cancelReason: "expired" }), components: [] };
    }
    return { content: cancelledContent(match), components: [] };
}

async function resumeMatch(matchId) {
    let match = await getDuelMatch(matchId);
    if (!match) return null;
    if (match.status === "accepted") {
        match = (await startAcceptedDuelMatch(matchId)).match;
    }
    if (match?.status === "playing" && match.game?.completed) {
        match = (await beginDuelSettlementForCompletedGame(matchId)).match;
    }
    if (match?.status === "settling") {
        match = (await settleDuelMatch(matchId)).match;
    } else if (match?.status === "refunding") {
        match = (await completeDuelRefund(matchId)).match;
    }
    return match;
}

async function fetchPublicMessage(client, match) {
    if (!match.channelId || !match.messageId) throw new Error("DUEL_MESSAGE_UNAVAILABLE");
    const channel = await client.channels.fetch(match.channelId);
    const message = await channel?.messages?.fetch(match.messageId);
    if (!message) throw new Error("DUEL_MESSAGE_UNAVAILABLE");
    return message;
}

async function editPublicMessage(client, matchOrId) {
    const matchId = typeof matchOrId === "string" ? matchOrId : matchOrId.matchId;
    const previous = publicMessageQueues.get(matchId) ?? Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
        const match = await getDuelMatch(matchId);
        if (!match) throw new Error("DUEL_MATCH_UNAVAILABLE");
        const message = await fetchPublicMessage(client, match);
        await message.edit({ ...renderMatch(match), allowedMentions: mentions(match) });
        await markDuelMessagePublished(matchId, match.revision);
    });
    publicMessageQueues.set(matchId, operation);
    try {
        await operation;
    } finally {
        if (publicMessageQueues.get(matchId) === operation) publicMessageQueues.delete(matchId);
    }
}

function errorText(error) {
    const messages = {
        INSUFFICIENT_BALANCE: "どちらかのettigani$残高が不足しています。",
        USER_ALREADY_IN_DUEL: "あなたか対戦相手は、すでに別のDUEL申し込みまたは対戦に参加しています。",
        UNAUTHORIZED_DUEL_ACTION: "このDUELの操作権限がありません。",
        PLAYER_ALREADY_FINISHED: "あなたの操作はすでに完了しています。",
        DOUBLE_NOT_AVAILABLE: "DOUBLE HITは最初の2枚の手番だけ使用できます。",
        INVALID_BET: "BETは1以上50,000,000以下の整数にしてください。",
        INVALID_DUEL_STATE: "DUELの状態を確認できませんでした。操作は反映されていません。"
    };
    return messages[error?.message] ?? "DUELの処理に失敗しました。賭け金の状態を確認してから再試行してください。";
}

async function replyEphemeral(interaction, content) {
    if (interaction.deferred) {
        await interaction.editReply({ content, components: [] });
    } else if (interaction.replied) {
        await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    } else {
        await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    }
}

async function createInvitation(interaction, playerBId, bet) {
    const created = await createDuelMatch({
        matchId: randomUUID(),
        interactionId: interaction.id,
        playerAId: interaction.user.id,
        playerBId,
        bet,
        channelId: interaction.channelId
    });
    if (created.replayed) {
        await replyEphemeral(interaction, "このDUEL申し込みはすでに作成されています。");
        return;
    }

    try {
        await interaction.reply({
            ...renderMatch(created.match),
            allowedMentions: mentions(created.match)
        });
        const message = await interaction.fetchReply();
        await setDuelMessage(created.match.matchId, message.id, created.match.revision);
    } catch (error) {
        try {
            await resolveDuelInvite(
                created.match.matchId,
                interaction.user.id,
                `${interaction.id}:publish-failed`,
                "cancel"
            );
        } catch (cancelError) {
            console.error(`DUEL申し込みの公開失敗後に状態を戻せません (${created.match.matchId}):`, cancelError);
        }
        throw error;
    }
}

export async function createDuelChallenge(interaction, playerBId, bet) {
    await createInvitation(interaction, playerBId, bet);
}

async function handleInviteButton(interaction, action, matchId) {
    const match = await getDuelMatch(matchId);
    if (!match) {
        await replyEphemeral(interaction, "このDUELは見つからないか、すでに終了しています。");
        return;
    }
    if (action === "accept" && interaction.user.id !== match.playerBId) {
        await replyEphemeral(interaction, "このDUELはあなた宛てではありません。");
        return;
    }
    if (action === "decline" && interaction.user.id !== match.playerBId) {
        await replyEphemeral(interaction, "このDUELを拒否できるのは指定された対戦相手だけです。");
        return;
    }
    if (action === "cancel" && interaction.user.id !== match.playerAId) {
        await replyEphemeral(interaction, "このDUELを取り消せるのは申し込み者だけです。");
        return;
    }

    if (action === "accept") {
        const { game, initialStatus } = createDuelGame(match.playerAId, match.playerBId);
        await acceptDuelMatch(
            matchId,
            interaction.user.id,
            interaction.id,
            game,
            initialStatus
        );
        const updated = await resumeMatch(matchId) ?? match;
        if (updated.status === "playing" || updated.status === "settled" || updated.status === "refunded") {
            await interaction.update({ ...renderMatch(updated), allowedMentions: mentions(updated) });
            await markDuelMessagePublished(matchId, updated.revision);
            await interaction.followUp({
                content: updated.status === "playing"
                    ? privatePlayerContent(updated, interaction.user.id)
                    : "DUELが終了しました。結果は対戦メッセージを確認してください。",
                components: updated.status === "playing" ? privatePlayerComponents(updated, interaction.user.id) : [],
                flags: MessageFlags.Ephemeral
            });
            return;
        }
        await interaction.update({ ...renderMatch(updated), allowedMentions: mentions(updated) });
        await markDuelMessagePublished(matchId, updated.revision);
        return;
    }

    const outcome = await resolveDuelInvite(
        matchId,
        interaction.user.id,
        interaction.id,
        action === "decline" ? "decline" : "cancel"
    );
    const updated = outcome.match ?? match;
    await interaction.update({ ...renderMatch(updated), allowedMentions: mentions(updated) });
    await markDuelMessagePublished(matchId, updated.revision);
}

async function handleViewButton(interaction, matchId) {
    const match = await resumeMatch(matchId);
    if (!match || match.status !== "playing") {
        await replyEphemeral(interaction, "このDUELは現在進行中ではありません。");
        return;
    }
    if (interaction.user.id !== match.playerAId && interaction.user.id !== match.playerBId) {
        await replyEphemeral(interaction, "このDUELはあなた宛てではありません。");
        return;
    }
    await interaction.reply({
        content: privatePlayerContent(match, interaction.user.id),
        components: privatePlayerComponents(match, interaction.user.id),
        flags: MessageFlags.Ephemeral
    });
}

async function handleActionButton(interaction, action, matchId) {
    await persistDuelAction(
        matchId,
        interaction.user.id,
        interaction.id,
        game => {
            const result = applyDuelGameAction(game, interaction.user.id, action);
            return result;
        }
    );
    const match = await resumeMatch(matchId);
    if (!match) {
        await replyEphemeral(interaction, "このDUELは見つからないか、すでに終了しています。");
        return;
    }
    if (!["playing", "settled", "refunded"].includes(match.status)) {
        await replyEphemeral(interaction, "このDUELでは現在その操作を受け付けていません。");
        return;
    }
    if (match.status === "playing") {
        await interaction.update({
            content: privatePlayerContent(match, interaction.user.id),
            components: privatePlayerComponents(match, interaction.user.id)
        });
        await editPublicMessage(interaction.client, matchId).catch(error => {
            console.error(`DUELの公開状態更新に失敗しました (${matchId}):`, error);
        });
        return;
    }
    await interaction.update({
        content: match.status === "settled"
            ? "対戦が終了しました。最終結果は公開メッセージに表示されています。"
            : match.status === "refunded" ? refundedContent(match) : cancelledContent(match),
        components: []
    });
    await editPublicMessage(interaction.client, matchId).catch(error => {
        console.error(`DUELの終了状態更新に失敗しました (${matchId}):`, error);
    });
}

async function startRematch(interaction, previous, bet) {
    const opponentId = interaction.user.id === previous.playerAId
        ? previous.playerBId
        : previous.playerAId;
    const created = await createDuelMatch({
        matchId: randomUUID(),
        interactionId: interaction.id,
        playerAId: interaction.user.id,
        playerBId: opponentId,
        bet,
        channelId: interaction.channelId
    });
    if (created.replayed) throw new Error("USER_ALREADY_IN_DUEL");

    try {
        const message = await interaction.channel.send({
            ...renderMatch(created.match),
            allowedMentions: mentions(created.match)
        });
        await setDuelMessage(created.match.matchId, message.id, created.match.revision);
        return created.match;
    } catch (error) {
        await resolveDuelInvite(
            created.match.matchId,
            interaction.user.id,
            `${interaction.id}:publish-failed`,
            "cancel"
        ).catch(cancelError => {
            console.error(`再戦申し込みの公開失敗後に状態を戻せません (${created.match.matchId}):`, cancelError);
        });
        throw error;
    }
}

async function handleRematchButton(interaction, action, matchId) {
    const previous = await getDuelMatch(matchId);
    if (!previous || previous.status !== "settled") {
        await replyEphemeral(interaction, "再戦を作成できるのは正常終了したDUELだけです。");
        return;
    }
    if (interaction.user.id !== previous.playerAId && interaction.user.id !== previous.playerBId) {
        await replyEphemeral(interaction, "このDUELはあなた宛てではありません。");
        return;
    }
    if (action === "end") {
        await interaction.update({ components: [] });
        return;
    }
    if (action === "change") {
        const modal = new ModalBuilder()
            .setCustomId(`duel:bet:${matchId}`)
            .setTitle("BETを変更して再戦")
            .addComponents(new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId("bet")
                    .setLabel(`BET（1〜${DUEL_MAXIMUM_BET.toLocaleString("ja-JP")}）`)
                    .setStyle(TextInputStyle.Short)
                    .setMinLength(1)
                    .setMaxLength(8)
                    .setRequired(true)
                    .setPlaceholder(String(previous.bet))
            ));
        await interaction.showModal(modal);
        return;
    }

    await interaction.deferUpdate();
    try {
        await startRematch(interaction, previous, previous.bet);
        await interaction.followUp({
            content: "同額の再戦申し込みを送りました。相手の承諾後に開始します。",
            flags: MessageFlags.Ephemeral
        });
    } catch (error) {
        await interaction.followUp({ content: errorText(error), flags: MessageFlags.Ephemeral });
    }
}

async function handleBetModal(interaction, matchId) {
    const previous = await getDuelMatch(matchId);
    if (!previous || previous.status !== "settled" ||
        (interaction.user.id !== previous.playerAId && interaction.user.id !== previous.playerBId)) {
        await replyEphemeral(interaction, "このDUELから再戦を作成できません。");
        return;
    }
    const rawBet = interaction.fields.getTextInputValue("bet").trim();
    if (!/^\d+$/.test(rawBet)) {
        await replyEphemeral(interaction, "BETは正の整数で入力してください。");
        return;
    }
    const bet = Number(rawBet);
    if (!Number.isSafeInteger(bet) || bet < 1 || bet > DUEL_MAXIMUM_BET) {
        await replyEphemeral(interaction, "BETは1以上50,000,000以下の整数にしてください。");
        return;
    }
    await interaction.reply({
        content: "BETを変更した再戦申し込みを作成しています。",
        flags: MessageFlags.Ephemeral
    });
    try {
        await startRematch(interaction, previous, bet);
        await interaction.editReply("新しいBETの再戦申し込みを送りました。相手の承諾後に開始します。");
    } catch (error) {
        await interaction.editReply(errorText(error));
    }
}

export async function handleDuelInteraction(interaction) {
    const isButton = interaction.isButton();
    const isModal = interaction.isModalSubmit();
    if (!isButton && !isModal) return false;
    if (!interaction.customId?.startsWith("duel:")) return false;

    try {
        const parts = interaction.customId.split(":");
        if (isModal && parts.length === 3 && parts[1] === "bet") {
            await handleBetModal(interaction, parts[2]);
            return true;
        }
        if (!isButton) {
            await replyEphemeral(interaction, "このDUEL操作は無効です。");
            return true;
        }
        if (parts.length === 4 && parts[1] === "invite" &&
            ["accept", "decline", "cancel"].includes(parts[2])) {
            await handleInviteButton(interaction, parts[2], parts[3]);
            return true;
        }
        if (parts.length === 3 && parts[1] === "view") {
            await handleViewButton(interaction, parts[2]);
            return true;
        }
        if (parts.length === 4 && parts[1] === "action" &&
            ["hit", "stand", "double"].includes(parts[2])) {
            await handleActionButton(interaction, parts[2], parts[3]);
            return true;
        }
        if (parts.length === 4 && parts[1] === "rematch" &&
            ["same", "change", "end"].includes(parts[2])) {
            await handleRematchButton(interaction, parts[2], parts[3]);
            return true;
        }
        await replyEphemeral(interaction, "このDUEL操作は無効です。");
    } catch (error) {
        if (![
            "UNAUTHORIZED_DUEL_ACTION",
            "PLAYER_ALREADY_FINISHED",
            "DOUBLE_NOT_AVAILABLE",
            "INVALID_DUEL_ACTION"
        ].includes(error?.message)) {
            console.error(`DUEL interaction failed (${interaction.customId}):`, error);
        }
        const message = errorText(error);
        try {
            await replyEphemeral(interaction, message);
        } catch (replyError) {
            console.error("DUEL interaction error response failed:", replyError);
        }
    }
    return true;
}

export async function sweepDuelMatches(client) {
    if (sweepRunning) return;
    sweepRunning = true;
    try {
        await expireDuelMatches();
        const openMatches = await getOpenDuelMatches();
        for (const match of openMatches) {
            if (!["accepted", "settling", "refunding"].includes(match.status) &&
                !(match.status === "playing" && match.game?.completed)) continue;
            try {
                await resumeMatch(match.matchId);
            } catch (error) {
                console.error(`DUEL transient state recovery failed (${match.matchId}):`, error);
            }
        }
        const needsSync = await getDuelMatchesNeedingMessageSync();
        for (const match of needsSync) {
            try {
                await editPublicMessage(client, match);
            } catch (error) {
                console.error(`DUEL timeout message update failed (${match.matchId}):`, error);
            }
        }
    } finally {
        sweepRunning = false;
    }
}

export async function recoverDuelMatches(client) {
    await sweepDuelMatches(client);
    const openMatches = await getOpenDuelMatches();
    for (const match of openMatches) {
        if (["accepted", "settling", "refunding"].includes(match.status) ||
            (match.status === "playing" && match.game?.completed)) {
            try {
                await resumeMatch(match.matchId);
            } catch (error) {
                console.error(`DUEL state recovery failed (${match.matchId}):`, error);
            }
            continue;
        }
        try {
            await editPublicMessage(client, match);
        } catch (error) {
            console.error(`DUEL message recovery failed (${match.matchId}):`, error);
            let outcome;
            if (match.status === "pending") {
                outcome = await cancelDuelMatchForRecovery(match.matchId, "recovery-failed");
            } else if (["accepted", "playing"].includes(match.status)) {
                outcome = await refundDuelMatchForRecovery(match.matchId, "recovery-failed");
            }
            if (outcome.match) {
                try {
                    await editPublicMessage(client, outcome.match);
                } catch (editError) {
                    console.error(`DUEL recovery status could not be published (${match.matchId}):`, editError);
                }
            }
        }
    }
    const needsSync = await getDuelMatchesNeedingMessageSync();
    for (const match of needsSync) {
        try {
            await editPublicMessage(client, match);
        } catch (error) {
            console.error(`DUEL final message recovery failed (${match.matchId}):`, error);
        }
    }
}
