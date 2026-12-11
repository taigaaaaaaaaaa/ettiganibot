export const DUEL_INITIAL_RATING = 1500;
export const DUEL_ELO_K = 32;

export function calculateDuelRatingChange(ratingA, ratingB, winner) {
    if (!Number.isSafeInteger(ratingA) || !Number.isSafeInteger(ratingB)) {
        throw new Error("INVALID_DUEL_RATING");
    }
    if (winner === "draw") return { playerA: 0, playerB: 0 };
    if (winner !== "A" && winner !== "B") throw new Error("INVALID_DUEL_WINNER");

    const winnerRating = winner === "A" ? ratingA : ratingB;
    const loserRating = winner === "A" ? ratingB : ratingA;
    const expectedWinner = 1 / (1 + (10 ** ((loserRating - winnerRating) / 400)));
    const magnitude = Math.max(1, Math.round(DUEL_ELO_K * (1 - expectedWinner)));
    return winner === "A"
        ? { playerA: magnitude, playerB: -magnitude }
        : { playerA: -magnitude, playerB: magnitude };
}
