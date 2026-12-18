-- 0006_entity_snapshots: HISTORY（設定＝人物・場所・組織・世界設定のスナップショット）
--
-- 設計メモ
-- * entity_snapshots は「その時点の名前・概要・属性」を丸ごと保存する（差分ではない）。
--   種類（kind）はEntityの作成後に変更できないので、履歴には持たず、復元でも変えない。
-- * kind（履歴の種類）は scene_snapshots と同じ：auto=自動 / manual=手動（メモ付き）/ before_restore=復元の直前の状態。
--   自動分だけ、1件のEntityあたり直近の一定件数を超えたら古いものから削除する（Rust側）。
-- * (entity_id, project_id) の複合外部キーで、別の作品のEntityを指せないことを保証する。
--   Entity（作品）を削除すると、履歴も連鎖して削除される。

CREATE TABLE entity_snapshots (
    id          TEXT    PRIMARY KEY NOT NULL,
    project_id  TEXT    NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    entity_id   TEXT    NOT NULL,
    kind        TEXT    NOT NULL CHECK (kind IN ('auto', 'manual', 'before_restore')),
    label       TEXT    NOT NULL DEFAULT '',
    name        TEXT    NOT NULL,
    summary     TEXT    NOT NULL DEFAULT '',
    attributes  TEXT    NOT NULL DEFAULT '{}',
    created_at  INTEGER NOT NULL,
    FOREIGN KEY (entity_id, project_id) REFERENCES entities (id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_entity_snapshots_entity_created ON entity_snapshots (entity_id, created_at);
CREATE INDEX idx_entity_snapshots_project ON entity_snapshots (project_id);
