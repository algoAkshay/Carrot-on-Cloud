export function normalizeContestResultRow(row) {
    return {
        ...row,
        percentile:
            row.percentile == null
                ? null
                : Number(row.percentile)
    };
}

export function filterContestData(
    contestId,
    contestData,
    userList
) {
    const requestedUsers =
        new Set(userList);

    return contestData
        .filter(
            user =>
                requestedUsers.has(
                    user.handle
                )
        )
        .map(user => ({
            contest_id:
                contestId,

            handle:
                user.handle,

            performance:
                user.performance,

            delta:
                user.delta,

            rating:
                user.rating,

            percentile:
                user.percentile == null
                    ? null
                    : Number(user.percentile)
        }));
}
