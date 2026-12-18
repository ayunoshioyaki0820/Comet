-- 0002_knowledge_core: Creative Knowledge Core（章・シーン・Entity・Relation・全文検索）
--
-- 設計メモ
-- * すべてのIDはUUID v7（TEXT）、時刻はUNIXミリ秒（UTC）。
-- * (id, project_id) の複合外部キーで「別の作品のデータを参照できない」ことをDB側で保証する。
-- * Entityの種類（kind）はRust側で検証する。種類を増やしてもテーブル変更は不要。
-- * 本文の正本は scenes.content（Tiptap JSON）。content_text は検索・文字数用のプレーンテキスト。

CREATE TABLE chapters (
    id          TEXT    PRIMARY KEY NOT NULL,
    project_id  TEXT    NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    title       TEXT    NOT NULL CHECK (length(trim(title)) > 0),
    summary     TEXT    NOT NULL DEFAULT '',
    position    INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    UNIQUE (id, project_id)
);
CREATE INDEX idx_chapters_project_position ON chapters (project_id, position);

CREATE TABLE scenes (
    id            TEXT    PRIMARY KEY NOT NULL,
    project_id    TEXT    NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    chapter_id    TEXT    NOT NULL,
    title         TEXT    NOT NULL CHECK (length(trim(title)) > 0),
    summary       TEXT    NOT NULL DEFAULT '',
    content       TEXT    NOT NULL DEFAULT '',
    content_text  TEXT    NOT NULL DEFAULT '',
    position      INTEGER NOT NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    UNIQUE (id, project_id),
    FOREIGN KEY (chapter_id, project_id) REFERENCES chapters (id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_scenes_chapter_position ON scenes (chapter_id, position);
CREATE INDEX idx_scenes_project ON scenes (project_id);

CREATE TABLE entities (
    id          TEXT    PRIMARY KEY NOT NULL,
    project_id  TEXT    NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    kind        TEXT    NOT NULL CHECK (length(kind) > 0),
    name        TEXT    NOT NULL CHECK (length(trim(name)) > 0),
    summary     TEXT    NOT NULL DEFAULT '',
    attributes  TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(attributes)),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    UNIQUE (id, project_id)
);
CREATE INDEX idx_entities_project_kind ON entities (project_id, kind);

-- Entity同士の関係（人物-人物、人物-組織 など）
CREATE TABLE relations (
    id                TEXT    PRIMARY KEY NOT NULL,
    project_id        TEXT    NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    source_entity_id  TEXT    NOT NULL,
    target_entity_id  TEXT    NOT NULL,
    relation_type     TEXT    NOT NULL CHECK (length(trim(relation_type)) > 0),
    description       TEXT    NOT NULL DEFAULT '',
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL,
    CHECK (source_entity_id <> target_entity_id),
    UNIQUE (source_entity_id, target_entity_id, relation_type),
    FOREIGN KEY (source_entity_id, project_id) REFERENCES entities (id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (target_entity_id, project_id) REFERENCES entities (id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_relations_project ON relations (project_id);
CREATE INDEX idx_relations_target ON relations (target_entity_id);

-- シーンと人物・場所・組織・設定の関連付け
CREATE TABLE scene_entities (
    scene_id    TEXT    NOT NULL,
    entity_id   TEXT    NOT NULL,
    project_id  TEXT    NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (scene_id, entity_id),
    FOREIGN KEY (scene_id, project_id)  REFERENCES scenes (id, project_id)   ON DELETE CASCADE,
    FOREIGN KEY (entity_id, project_id) REFERENCES entities (id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_scene_entities_entity ON scene_entities (entity_id);

-- ---------------------------------------------------------------------------
-- 全文検索（FTS5）
-- trigram: 日本語（空白区切りのない文章）の部分一致検索用。3文字以上の語が対象。
-- 3文字未満の語はアプリ側で LIKE 検索に切り替える。
-- search_docs は (kind, ref_id) と FTS の rowid を結びつける対応表。
-- ---------------------------------------------------------------------------
CREATE TABLE search_docs (
    doc_id  INTEGER PRIMARY KEY AUTOINCREMENT,
    kind    TEXT NOT NULL,
    ref_id  TEXT NOT NULL,
    UNIQUE (kind, ref_id)
);

CREATE VIRTUAL TABLE search_index USING fts5(
    project_id UNINDEXED,
    kind UNINDEXED,
    ref_id UNINDEXED,
    title,
    body,
    tokenize = 'trigram'
);

-- chapters
CREATE TRIGGER chapters_search_ai AFTER INSERT ON chapters BEGIN
    INSERT INTO search_docs (kind, ref_id) VALUES ('chapter', NEW.id);
    INSERT INTO search_index (rowid, project_id, kind, ref_id, title, body)
    VALUES (
        (SELECT doc_id FROM search_docs WHERE kind = 'chapter' AND ref_id = NEW.id),
        NEW.project_id, 'chapter', NEW.id, NEW.title, NEW.summary
    );
END;
CREATE TRIGGER chapters_search_au AFTER UPDATE OF title, summary ON chapters BEGIN
    UPDATE search_index SET title = NEW.title, body = NEW.summary
    WHERE rowid = (SELECT doc_id FROM search_docs WHERE kind = 'chapter' AND ref_id = NEW.id);
END;
CREATE TRIGGER chapters_search_ad AFTER DELETE ON chapters BEGIN
    DELETE FROM search_index
    WHERE rowid = (SELECT doc_id FROM search_docs WHERE kind = 'chapter' AND ref_id = OLD.id);
    DELETE FROM search_docs WHERE kind = 'chapter' AND ref_id = OLD.id;
END;

-- scenes（本文は content_text を索引化）
CREATE TRIGGER scenes_search_ai AFTER INSERT ON scenes BEGIN
    INSERT INTO search_docs (kind, ref_id) VALUES ('scene', NEW.id);
    INSERT INTO search_index (rowid, project_id, kind, ref_id, title, body)
    VALUES (
        (SELECT doc_id FROM search_docs WHERE kind = 'scene' AND ref_id = NEW.id),
        NEW.project_id, 'scene', NEW.id, NEW.title, NEW.summary || char(10) || NEW.content_text
    );
END;
CREATE TRIGGER scenes_search_au AFTER UPDATE OF title, summary, content_text ON scenes BEGIN
    UPDATE search_index
    SET title = NEW.title, body = NEW.summary || char(10) || NEW.content_text
    WHERE rowid = (SELECT doc_id FROM search_docs WHERE kind = 'scene' AND ref_id = NEW.id);
END;
CREATE TRIGGER scenes_search_ad AFTER DELETE ON scenes BEGIN
    DELETE FROM search_index
    WHERE rowid = (SELECT doc_id FROM search_docs WHERE kind = 'scene' AND ref_id = OLD.id);
    DELETE FROM search_docs WHERE kind = 'scene' AND ref_id = OLD.id;
END;

-- entities（名前と概要を索引化）
CREATE TRIGGER entities_search_ai AFTER INSERT ON entities BEGIN
    INSERT INTO search_docs (kind, ref_id) VALUES ('entity', NEW.id);
    INSERT INTO search_index (rowid, project_id, kind, ref_id, title, body)
    VALUES (
        (SELECT doc_id FROM search_docs WHERE kind = 'entity' AND ref_id = NEW.id),
        NEW.project_id, 'entity', NEW.id, NEW.name, NEW.summary
    );
END;
CREATE TRIGGER entities_search_au AFTER UPDATE OF name, summary ON entities BEGIN
    UPDATE search_index SET title = NEW.name, body = NEW.summary
    WHERE rowid = (SELECT doc_id FROM search_docs WHERE kind = 'entity' AND ref_id = NEW.id);
END;
CREATE TRIGGER entities_search_ad AFTER DELETE ON entities BEGIN
    DELETE FROM search_index
    WHERE rowid = (SELECT doc_id FROM search_docs WHERE kind = 'entity' AND ref_id = OLD.id);
    DELETE FROM search_docs WHERE kind = 'entity' AND ref_id = OLD.id;
END;
