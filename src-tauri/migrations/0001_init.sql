-- 0001_init: Phase 0 基盤。
-- ID規約: すべてのIDはUUID v7（TEXT）。作品単位のデータは project_id で紐づける（Phase 1以降）。
-- 時刻規約: INTEGER（UNIXエポックからのミリ秒、UTC）。

CREATE TABLE projects (
    id          TEXT    PRIMARY KEY NOT NULL,
    name        TEXT    NOT NULL CHECK (length(trim(name)) > 0),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE INDEX idx_projects_created_at ON projects (created_at);
