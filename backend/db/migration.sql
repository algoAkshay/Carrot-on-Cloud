ALTER TABLE contest_results
    MODIFY COLUMN performance INT NOT NULL,
    MODIFY COLUMN delta INT NOT NULL;

CREATE TABLE IF NOT EXISTS rating_import
(
    id              INT       NOT NULL PRIMARY KEY,
    last_success_at TIMESTAMP NOT NULL,
    row_count       INT       NOT NULL
);

CREATE TABLE IF NOT EXISTS contests
(
    contest_id   INT                                                NOT NULL PRIMARY KEY,
    phase        VARCHAR(20)                                        NULL,
    is_final     TINYINT(1) DEFAULT 0                               NOT NULL,
    refreshed_at TIMESTAMP                                          NULL,
    status       ENUM ('idle', 'computing', 'failed') DEFAULT 'idle' NOT NULL
);

INSERT IGNORE INTO contests (contest_id, phase, is_final, refreshed_at, status)
SELECT
    contest_id,
    CASE WHEN MIN(is_final) = 1 THEN 'FINISHED' ELSE NULL END AS phase,
    MIN(is_final) AS is_final,
    MAX(updated_at) AS refreshed_at,
    'idle' AS status
FROM contest_results
GROUP BY contest_id;
