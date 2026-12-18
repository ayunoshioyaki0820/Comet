-- 0003_ai: AI設定とAI実行履歴
--
-- settings: アプリ共通の設定（キーと値）。AI関連のキーは "ai." で始める。
-- ai_runs : AIへの1回の問い合わせの記録。何を聞き、どの情報を渡し、何が返ったかを残す。
--           AIは作品データを書き換えない。ここに残るのは「やり取りの記録」だけ。

CREATE TABLE settings (
    key         TEXT    PRIMARY KEY NOT NULL,
    value       TEXT    NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE TABLE ai_runs (
    id                 TEXT    PRIMARY KEY NOT NULL,
    project_id         TEXT    NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    kind               TEXT    NOT NULL,
    model              TEXT    NOT NULL,
    status             TEXT    NOT NULL CHECK (status IN ('running', 'completed', 'cancelled', 'failed')),
    prompt             TEXT    NOT NULL,
    response           TEXT    NOT NULL DEFAULT '',
    -- AIに渡した作品情報の参照元（種類・ID・名前）の配列
    context_refs       TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(context_refs)),
    context_chars      INTEGER NOT NULL DEFAULT 0,
    error              TEXT,
    prompt_tokens      INTEGER,
    completion_tokens  INTEGER,
    started_at         INTEGER NOT NULL,
    finished_at        INTEGER
);
CREATE INDEX idx_ai_runs_project_started ON ai_runs (project_id, started_at DESC);
