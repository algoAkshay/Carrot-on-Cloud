
(() => {
    const RANK_TIERS = [
        { minRating: -Infinity, title: "Newbie", short: "N", className: "newbie" },
        { minRating: 1200, title: "Pupil", short: "P", className: "pupil" },
        { minRating: 1400, title: "Specialist", short: "S", className: "specialist" },
        { minRating: 1600, title: "Expert", short: "E", className: "expert" },
        { minRating: 1900, title: "Candidate Master", short: "CM", className: "candidate-master" },
        { minRating: 2100, title: "Master", short: "M", className: "master" },
        { minRating: 2300, title: "International Master", short: "IM", className: "international-master" },
        { minRating: 2400, title: "Grandmaster", short: "GM", className: "grandmaster" },
        { minRating: 2600, title: "International Grandmaster", short: "IGM", className: "international-grandmaster" },
        { minRating: 3000, title: "Legendary Grandmaster", short: "LGM", className: "legendary-grandmaster" }
    ];

    function getRankClass(rating) {
        for (let i = RANK_TIERS.length - 1; i >= 0; i--) {
            if (rating >= RANK_TIERS[i].minRating) {
                return RANK_TIERS[i].className;
            }
        }
        return RANK_TIERS[0].className;
    }

    function getNextTitleInfo(rating, delta, isUnrated = false) {
        if (isUnrated) {
            return { text: "—", className: null, tooltip: null };
        }
        if (rating == null || delta == null) {
            return { text: "—", className: null, tooltip: null };
        }
        const currentRating = Number(rating);
        const numericDelta = Number(delta);
        if (!Number.isFinite(currentRating) || !Number.isFinite(numericDelta)) {
            return { text: "—", className: null, tooltip: null };
        }

        const nextTier = RANK_TIERS.find(tier => tier.minRating > currentRating);
        if (!nextTier) {
            return { text: "—", className: null, tooltip: null };
        }

        const newRating = currentRating + numericDelta;
        if (newRating >= nextTier.minRating) {
            let reached = RANK_TIERS[0];
            for (let i = RANK_TIERS.length - 1; i >= 0; i--) {
                if (newRating >= RANK_TIERS[i].minRating) {
                    reached = RANK_TIERS[i];
                    break;
                }
            }
            return {
                text: `Reaches ${reached.short}`,
                className: reached.className,
                tooltip: `Predicted to reach ${reached.title}`
            };
        }

        const points = nextTier.minRating - currentRating;
        return {
            text: `${points} to ${nextTier.short}`,
            className: nextTier.className,
            tooltip: `${points} rating to ${nextTier.title}`
        };
    }

    function formatPercentile(percentile) {
        if (percentile === null || percentile === undefined || percentile === "") {
            return "—";
        }
        const num = Number(percentile);
        if (!Number.isFinite(num)) {
            return "—";
        }
        return `${num.toFixed(1)}%`;
    }

    function extractHandleName(handleCell) {
        return handleCell.textContent.replace(/[ *#]/g, "").trim();
    }

    function isUnratedHandleCell(handleCell) {
        return Boolean(
            handleCell.classList?.contains("user-black")
            || handleCell.querySelector?.(".user-black")
        );
    }

    function updatePage(res) {
        if (document.querySelector(".carrot-performance-header")) {
            return;
        }

        const headerRow = document.querySelector(".standings tr");
        if (!headerRow) {
            return;
        }

        const data = Object.create(null);
        for (const user of res) {
            data[user.handle] = {
                delta: user.delta,
                performance: user.performance,
                rating: user.rating,
                percentile: user.percentile
            };
        }

        const prefHeader = document.createElement("th");
        const deltaHeader = document.createElement("th");
        const percentileHeader = document.createElement("th");
        const nextTitleHeader = document.createElement("th");

        prefHeader.classList.add("carrot-performance-header");
        deltaHeader.classList.add("carrot-delta-header");
        percentileHeader.classList.add("carrot-percentile-header");
        nextTitleHeader.classList.add("carrot-next-title-header");

        prefHeader.textContent = "Performance";
        deltaHeader.textContent = "Delta";
        percentileHeader.textContent = "Percentile";
        nextTitleHeader.textContent = "Next Title";

        const headers = [prefHeader, deltaHeader, percentileHeader, nextTitleHeader];
        const prevLastTh = headerRow.lastElementChild;
        const headerHasTop = Boolean(prevLastTh?.classList?.contains("top") || headerRow.querySelector("th.top"));
        const headerHadRight = Boolean(prevLastTh?.classList?.contains("right"));

        if (headerHadRight) {
            prevLastTh.classList.remove("right");
            nextTitleHeader.classList.add("right");
        }
        if (headerHasTop) {
            for (const header of headers) {
                header.classList.add("top");
            }
        }

        headerRow.append(...headers);

        const rows = document.querySelectorAll(".standings tbody tr, .standings tfoot tr");
        const tableUsesCfDark = Boolean(
            document.querySelector(".standings tbody td.dark, .standings tbody tr.dark, .standings tfoot td.dark, .standings tfoot tr.dark")
        );

        let bodyRowIndex = 0;
        let hasUnratedStar = false;
        let hasUnavailable = false;

        for (const row of rows) {
            if (row === headerRow || (row.querySelector("th") && !row.querySelector("td"))) {
                continue;
            }

            const prefCell = document.createElement("td");
            const deltaCell = document.createElement("td");
            const percentileCell = document.createElement("td");
            const nextTitleCell = document.createElement("td");

            percentileCell.classList.add("carrot-percentile");
            nextTitleCell.classList.add("carrot-next-title");

            const addedCells = [prefCell, deltaCell, percentileCell, nextTitleCell];
            const handleCell = row.querySelector(".contestant-cell");

            if (handleCell) {
                const userName = extractHandleName(handleCell);
                const userData = data[userName];

                if (userData !== undefined) {
                    const userPref = userData.performance;
                    const userDelta = userData.delta;
                    const isUnrated = isUnratedHandleCell(handleCell);

                    prefCell.textContent = userPref;
                    prefCell.style.fontWeight = "bold";
                    if (userPref != null && Number.isFinite(Number(userPref))) {
                        prefCell.classList.add(getRankClass(Number(userPref)));
                    }

                    if (userDelta > 0) {
                        deltaCell.classList.add("carrot-delta-positive");
                        deltaCell.textContent = `+${userDelta}`;
                    } else if (userDelta < 0) {
                        deltaCell.classList.add("carrot-delta-negative");
                        deltaCell.textContent = `${userDelta}`;
                    } else {
                        deltaCell.classList.add("carrot-delta-zero");
                        deltaCell.textContent = `${userDelta}`;
                    }
                    if (isUnrated) {
                        deltaCell.textContent = `${deltaCell.textContent}*`;
                        deltaCell.title = "Estimate for unrated user";
                        hasUnratedStar = true;
                    }

                    percentileCell.textContent = formatPercentile(userData.percentile);

                    const nextTitle = getNextTitleInfo(userData.rating, userDelta, isUnrated);
                    nextTitleCell.textContent = nextTitle.text;
                    if (nextTitle.className) {
                        nextTitleCell.classList.add(nextTitle.className);
                        nextTitleCell.style.fontWeight = "bold";
                    }
                    if (nextTitle.tooltip) {
                        nextTitleCell.title = nextTitle.tooltip;
                    }
                } else {
                    for (const cell of addedCells) {
                        cell.textContent = "N/A";
                        cell.classList.add("carrot-delta-zero");
                        cell.title = "No prediction available for this user";
                    }
                    hasUnavailable = true;
                }
            }

            const prevLastTd = row.lastElementChild;
            const rowHadRight = Boolean(prevLastTd?.classList?.contains("right"));
            const rowHasBottom = Boolean(prevLastTd?.classList?.contains("bottom") || row.querySelector("td.bottom"));
            const rowHasCfDark = Boolean(row.classList?.contains("dark") || row.querySelector("td.dark"));
            const isShaded = tableUsesCfDark ? rowHasCfDark : bodyRowIndex % 2 === 1;

            if (rowHadRight) {
                prevLastTd.classList.remove("right");
                nextTitleCell.classList.add("right");
            }

            for (const cell of addedCells) {
                if (isShaded) {
                    if (rowHasCfDark) {
                        cell.classList.add("dark");
                    }
                    cell.classList.add("carrot-dark");
                }
                if (rowHasBottom) {
                    cell.classList.add("bottom");
                }
            }

            row.append(...addedCells);
            bodyRowIndex++;
        }

        const legendNotes = [];
        if (hasUnratedStar) {
            legendNotes.push("* Estimate for an unrated user (starting rating assumed).");
        }
        if (hasUnavailable) {
            legendNotes.push("N/A: no prediction available for this user.");
        }

        if (legendNotes.length > 0) {
            const standingsTable = document.querySelector(".standings");
            const existingLegend = document.getElementById?.("carrot-legend") ?? document.querySelector("#carrot-legend");
            if (standingsTable?.parentNode && !existingLegend) {
                const legend = document.createElement("div");
                legend.id = "carrot-legend";
                for (const note of legendNotes) {
                    const line = document.createElement("div");
                    line.textContent = note;
                    legend.appendChild(line);
                }
                standingsTable.parentNode.insertBefore(legend, standingsTable.nextSibling);
            }
        }
    }

    globalThis.CARROT_EXTENSION = {
        RANK_TIERS,
        getRankClass,
        getNextTitleInfo,
        formatPercentile,
        updatePage
    };

    if (globalThis.__CARROT_CONTENT_LOADED__) {
        return;
    }
    globalThis.__CARROT_CONTENT_LOADED__ = true;

    const contestTitle = document.querySelector(".contest-name a")?.href ?? globalThis.location?.href ?? "";
    const contestMatch = contestTitle.match(/\/contest\/(\d+)/);
    const contestId = contestMatch ? Number(contestMatch[1]) : 0;

    const userList = new Set();
    const contestantCells = document.querySelectorAll(".standings tbody .contestant-cell");
    for (const cell of contestantCells) {
        const name = extractHandleName(cell);
        if (name) {
            userList.add(name);
        }
    }
    const queryData = { contestId, userList: [...userList] };

    const apiURL = `${globalThis.CARROT_CONFIG.API_BASE_URL}/contest`;
    const MAX_RETRIES = 10;
    const RETRY_DELAY_MS = 3000;

    function showStatusBanner(message) {
        const standingsTable = document.querySelector(".standings");
        if (!standingsTable || !standingsTable.parentNode) {
            return;
        }

        let banner = document.querySelector(".carrot-status-banner");
        if (!banner) {
            banner = document.createElement("div");
            banner.className = "carrot-status-banner";
            banner.style.cssText = "margin-bottom:6px;font-size:12px;font-weight:bold;color:#555;";
            standingsTable.parentNode.insertBefore(banner, standingsTable);
        }
        banner.textContent = message;
    }

    function removeStatusBanner() {
        document.querySelector(".carrot-status-banner")?.remove();
    }

    function fetchContestResults(attempt = 0) {
        fetch(apiURL, {
            method: "POST",
            headers: {
                "Content-Type": "application/json", // Indicate the content type
            },
            body: JSON.stringify(queryData),
        }).then(async res => {
            if (res.status === 202) {
                if (attempt < MAX_RETRIES) {
                    showStatusBanner("calculating...");
                    setTimeout(() => fetchContestResults(attempt + 1), RETRY_DELAY_MS);
                } else {
                    showStatusBanner("still calculating, refresh the page in a minute");
                }
                return null;
            }
            if (res.status === 503) {
                showStatusBanner("temporarily unavailable");
                return null;
            }
            if (res.status === 400) {
                showStatusBanner("Could not request predictions for this page");
                return null;
            }
            if (res.status === 429) {
                showStatusBanner("Too many requests, try again in a minute");
                return null;
            }
            if (res.status === 500) {
                showStatusBanner("Server error, try again later");
                return null;
            }
            if (!res.ok) {
                showStatusBanner(
                    res.status >= 500
                        ? "Server error, try again later"
                        : "Could not request predictions for this page"
                );
                return null;
            }
            return res.json();
        }).then((res) => {
            if (res === null) {
                return;
            }
            const rows = Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : null);
            if (!rows) {
                throw new Error("Backend response is not a list");
            }
            if (!Array.isArray(res) && res?.stale === true) {
                showStatusBanner("Showing cached predictions. Recalculating in the background; reload in a minute for the latest.");
            } else {
                removeStatusBanner();
            }
            updatePage(rows);
        }).catch(error => {
            showStatusBanner("Could not reach the prediction server");
            console.error("Error fetching data:", error); // Handle network errors
        });
    }

    if (contestId > 0 && queryData.userList.length > 0 && typeof fetch === "function") {
        fetchContestResults();
    }
})();

