CREATE TABLE IF NOT EXISTS contest_results
(
    contest_id  INT                                 NOT NULL,
    handle      VARCHAR(100)                        NOT NULL,
    performance INT                                 NOT NULL,
    delta       INT                                 NOT NULL,
    rating      INT                                 NOT NULL,
    percentile  DECIMAL(5, 1)                       NULL,
    is_final    TINYINT(1) DEFAULT 0                NOT NULL,
    created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT contest_results_pk
        PRIMARY KEY (contest_id, handle),
    INDEX contest_results_handle_contest_id_index (handle, contest_id)
);

CREATE TABLE IF NOT EXISTS ratingtable
(
    handle VARCHAR(100) NOT NULL PRIMARY KEY,
    rating INT          NOT NULL
);

CREATE TABLE IF NOT EXISTS rating_import
(
    id              INT       NOT NULL PRIMARY KEY,
    last_success_at TIMESTAMP NOT NULL,
    row_count       INT       NOT NULL
);

CREATE TABLE IF NOT EXISTS contests
(
    contest_id      INT                                                NOT NULL PRIMARY KEY,
    phase           VARCHAR(20)                                        NULL,
    is_final        TINYINT(1) DEFAULT 0                               NOT NULL,
    refreshed_at    TIMESTAMP                                          NULL,
    last_attempt_at TIMESTAMP                                          NULL,
    status          ENUM ('idle', 'computing', 'failed') DEFAULT 'idle' NOT NULL
);

SET @has_last_attempt_at := (
    SELECT COUNT(*)
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'contests'
      AND COLUMN_NAME = 'last_attempt_at'
);
SET @add_last_attempt_sql := IF(
    @has_last_attempt_at = 0,
    'ALTER TABLE contests ADD COLUMN last_attempt_at TIMESTAMP NULL AFTER refreshed_at',
    'SELECT 1'
);
PREPARE stmt FROM @add_last_attempt_sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_percentile := (
    SELECT COUNT(*)
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'contest_results'
      AND COLUMN_NAME = 'percentile'
);
SET @add_percentile_sql := IF(
    @has_percentile = 0,
    'ALTER TABLE contest_results ADD COLUMN percentile DECIMAL(5,1) NULL AFTER rating',
    'SELECT 1'
);
PREPARE stmt FROM @add_percentile_sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

INSERT IGNORE INTO contests (contest_id, phase, is_final, refreshed_at, status)
SELECT
    contest_id,
    CASE WHEN MIN(is_final) = 1 THEN 'FINISHED' ELSE NULL END AS phase,
    MIN(is_final) AS is_final,
    MAX(updated_at) AS refreshed_at,
    'idle' AS status
FROM contest_results
GROUP BY contest_id;
