-- 0005_scene_snapshots: HISTORY（シーン本文のスナップショット）
--
-- 設計メモ
-- * scene_snapshots は「その時点の本文」を丸ごと保存する（差分ではない）。title は表示用の控えで、復元では本文だけを戻す。
-- * kind: auto=自動 / manual=手動（メモ付き）/ before_restore=復元の直前の状態（復元を取り消せるようにするため）。
--   自動分だけ、1シーンあたり直近の一定件数を超えたら古いものから削除する（Rust側）。手動・復元前は削除しない。
-- * (scene_id, project_id) の複合外部キーで、別の作品のシーンを指せないことを保証する。
--   シーン（章・作品）を削除すると、履歴も連鎖して削除される。
-- * 設定（Entity）の履歴・アイデアの変遷は、以降のマイグレーションで別テーブルとして追加する。

CREATE TABLE scene_snapshots (
    id            TEXT    PRIMARY KEY NOT NULL,
    project_id    TEXT    NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    scene_id      TEXT    NOT NULL,
    kind          TEXT    NOT NULL CHECK (kind IN ('auto', 'manual', 'before_restore')),
    label         TEXT    NOT NULL DEFAULT '',
    title         TEXT    NOT NULL,
    content       TEXT    NOT NULL,
    content_text  TEXT    NOT NULL,
    char_count    INTEGER NOT NULL CHECK (char_count >= 0),
    created_at    INTEGER NOT NULL,
    FOREIGN KEY (scene_id, project_id) REFERENCES scenes (id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_scene_snapshots_scene_created ON scene_snapshots (scene_id, created_at);
CREATE INDEX idx_scene_snapshots_project ON scene_snapshots (project_id);
