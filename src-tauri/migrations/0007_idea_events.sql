-- 0007_idea_events: HISTORY（アイデアの変遷：作成・状態変更・編集の記録）
--
-- 設計メモ
-- * idea_events は「いつ・何が・どう変わったか」の記録。アイデアの本文などの中身は持たない（ideas は最新の状態だけを持つ）。
-- * kind: created=作成 / status_changed=状態変更（from_status → to_status）/ edited=編集（変わった項目が fields に入る）。
-- * fields は編集で変わった項目の、カンマ区切りの一覧（title, body, category, scene, entity）。それ以外の種類では空文字。
-- * 編集は自動保存で頻繁に起きるため、直前のイベントが「編集」で一定時間内なら、Rust側で新しい行を作らず
--   fields を足して updated_at を更新する（統合）。それ以外では created_at = updated_at。
-- * title は、そのイベントの時点のアイデアのタイトル（表示用）。
-- * (idea_id, project_id) の複合外部キーで、別の作品のアイデアを指せないことを保証する。
--   アイデア（作品）を削除すると、イベントも連鎖して削除される。
-- * イベントの記録はアイデアの変更と同じトランザクションで行う（Rust側）。

CREATE TABLE idea_events (
    id           TEXT    PRIMARY KEY NOT NULL,
    project_id   TEXT    NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    idea_id      TEXT    NOT NULL,
    kind         TEXT    NOT NULL CHECK (kind IN ('created', 'status_changed', 'edited')),
    from_status  TEXT    CHECK (from_status IS NULL OR from_status IN ('new', 'adopted', 'on_hold', 'rejected')),
    to_status    TEXT    CHECK (to_status IS NULL OR to_status IN ('new', 'adopted', 'on_hold', 'rejected')),
    fields       TEXT    NOT NULL DEFAULT '',
    title        TEXT    NOT NULL,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    CHECK (kind <> 'status_changed' OR (from_status IS NOT NULL AND to_status IS NOT NULL AND from_status <> to_status)),
    FOREIGN KEY (idea_id, project_id) REFERENCES ideas (id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_idea_events_idea_updated ON idea_events (idea_id, updated_at);
CREATE INDEX idx_idea_events_project ON idea_events (project_id);
