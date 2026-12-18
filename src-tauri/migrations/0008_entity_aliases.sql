-- 0008_entity_aliases: Entityの別名・呼称（愛称・苗字だけ・旧姓・略称・異名など）
--
-- 設計メモ
-- * 別名は正規化テーブル entity_aliases に1行1別名で持つ（position は表示順）。
-- * (entity_id, project_id) の複合外部キーで、別の作品のEntityに別名を付けられないことをDB側で保証する。
--   Entity（または作品）を削除すると、別名も連鎖して削除される。
-- * 全文検索（search_index）は、Entityの body を「概要 + 改行 + 別名（' / ' 区切り）」にして、別名でもヒットさせる。
--   別名が無いEntityの body は従来どおり概要だけ（既存データは変更不要）。
--   - entities の更新トリガーを、別名を含めた body で作り直す（0002 のトリガーは編集せず、ここで置き換える）。
--   - entity_aliases の追加・更新・削除トリガーで、そのEntityの body を作り直す。
-- * 別名の正規化（前後空白・空文字・重複・名前と同じもの・件数・文字数）はRust側で行う。

CREATE TABLE entity_aliases (
    entity_id   TEXT    NOT NULL,
    project_id  TEXT    NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    alias       TEXT    NOT NULL CHECK (length(trim(alias)) > 0),
    position    INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (entity_id, alias),
    FOREIGN KEY (entity_id, project_id) REFERENCES entities (id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_entity_aliases_project ON entity_aliases (project_id);

-- entities の更新トリガー：名前・概要が変わっても、別名を含めた body を保つ。
DROP TRIGGER entities_search_au;
CREATE TRIGGER entities_search_au AFTER UPDATE OF name, summary ON entities BEGIN
    UPDATE search_index
    SET title = NEW.name,
        body = NEW.summary || COALESCE(
            char(10) || (
                SELECT group_concat(a.alias, ' / ')
                FROM (SELECT alias FROM entity_aliases WHERE entity_id = NEW.id ORDER BY position) AS a
            ),
            ''
        )
    WHERE rowid = (SELECT doc_id FROM search_docs WHERE kind = 'entity' AND ref_id = NEW.id);
END;

-- 別名の追加・更新・削除のたびに、そのEntityの索引（body）を作り直す。
-- Entityごと削除されたとき（連鎖削除）は、Entityが無いので何もしない。
CREATE TRIGGER entity_aliases_search_ai AFTER INSERT ON entity_aliases BEGIN
    UPDATE search_index
    SET body = (
        SELECT e.summary || COALESCE(
            char(10) || (
                SELECT group_concat(a.alias, ' / ')
                FROM (SELECT alias FROM entity_aliases WHERE entity_id = NEW.entity_id ORDER BY position) AS a
            ),
            ''
        )
        FROM entities e WHERE e.id = NEW.entity_id
    )
    WHERE rowid = (SELECT doc_id FROM search_docs WHERE kind = 'entity' AND ref_id = NEW.entity_id)
      AND EXISTS (SELECT 1 FROM entities WHERE id = NEW.entity_id);
END;

CREATE TRIGGER entity_aliases_search_au AFTER UPDATE OF alias, position ON entity_aliases BEGIN
    UPDATE search_index
    SET body = (
        SELECT e.summary || COALESCE(
            char(10) || (
                SELECT group_concat(a.alias, ' / ')
                FROM (SELECT alias FROM entity_aliases WHERE entity_id = NEW.entity_id ORDER BY position) AS a
            ),
            ''
        )
        FROM entities e WHERE e.id = NEW.entity_id
    )
    WHERE rowid = (SELECT doc_id FROM search_docs WHERE kind = 'entity' AND ref_id = NEW.entity_id)
      AND EXISTS (SELECT 1 FROM entities WHERE id = NEW.entity_id);
END;

CREATE TRIGGER entity_aliases_search_ad AFTER DELETE ON entity_aliases BEGIN
    UPDATE search_index
    SET body = (
        SELECT e.summary || COALESCE(
            char(10) || (
                SELECT group_concat(a.alias, ' / ')
                FROM (SELECT alias FROM entity_aliases WHERE entity_id = OLD.entity_id ORDER BY position) AS a
            ),
            ''
        )
        FROM entities e WHERE e.id = OLD.entity_id
    )
    WHERE rowid = (SELECT doc_id FROM search_docs WHERE kind = 'entity' AND ref_id = OLD.entity_id)
      AND EXISTS (SELECT 1 FROM entities WHERE id = OLD.entity_id);
END;
