ALTER TABLE contest_results
    MODIFY COLUMN performance INT NOT NULL,
    MODIFY COLUMN delta INT NOT NULL;

CREATE TABLE IF NOT EXISTS rating_import
(
    id              INT       NOT NULL PRIMARY KEY,
    last_success_at TIMESTAMP NOT NULL,
    row_count       INT       NOT NULL
);
