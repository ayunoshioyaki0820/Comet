-- 0004_ideas: LAB（アイデアの保存・分類・状態管理）
--
-- 設計メモ
-- * ideas は「最新の状態」だけを持つ。状態変更・編集の変遷は HISTORY で別テーブル（idea_events など）に追加する。
-- * scene_id / entity_id は (id, project_id) の複合外部キーで「別の作品のシーン・設定を指せない」ことをDB側で保証する。
--   どちらも任意（NULL可）。複合外部キーは列の1つでもNULLなら検査されないので、NULLの場合は project_id だけが残る。
-- * 複合外部キーに ON DELETE SET NULL を付けると project_id まで NULL になってしまう（NOT NULL違反）。
--   そのため、シーン・設定の削除時は BEFORE DELETE トリガーで scene_id / entity_id だけを NULL にする。
--   アイデア自体は削除しない（シーンを消してもアイデアは残す）。
-- * parent_idea_id（展開元）と ai_run_id は、削除時にNULLにする単独の外部キー。同じ作品かどうかはRust側で検証する。
-- * category は自由入力のラベル（空文字＝未分類）。文字数などの検証はRust側で行う。

CREATE TABLE ideas (
    id              TEXT    PRIMARY KEY NOT NULL,
    project_id      TEXT    NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    title           TEXT    NOT NULL CHECK (length(trim(title)) > 0),
    body            TEXT    NOT NULL DEFAULT '',
    category        TEXT    NOT NULL DEFAULT '',
    status          TEXT    NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'adopted', 'on_hold', 'rejected')),
    origin          TEXT    NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'ai')),
    parent_idea_id  TEXT    REFERENCES ideas (id) ON DELETE SET NULL,
    scene_id        TEXT,
    entity_id       TEXT,
    ai_run_id       TEXT    REFERENCES ai_runs (id) ON DELETE SET NULL,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    UNIQUE (id, project_id),
    FOREIGN KEY (scene_id, project_id)  REFERENCES scenes (id, project_id),
    FOREIGN KEY (entity_id, project_id) REFERENCES entities (id, project_id)
);
CREATE INDEX idx_ideas_project_status ON ideas (project_id, status);
CREATE INDEX idx_ideas_project_category ON ideas (project_id, category);
CREATE INDEX idx_ideas_parent ON ideas (parent_idea_id);
CREATE INDEX idx_ideas_scene ON ideas (scene_id);
CREATE INDEX idx_ideas_entity ON ideas (entity_id);

-- シーン・設定を削除しても、アイデアは残して関連だけ外す
CREATE TRIGGER ideas_scene_detach BEFORE DELETE ON scenes BEGIN
    UPDATE ideas SET scene_id = NULL WHERE scene_id = OLD.id;
END;
CREATE TRIGGER ideas_entity_detach BEFORE DELETE ON entities BEGIN
    UPDATE ideas SET entity_id = NULL WHERE entity_id = OLD.id;
END;
