import { Button } from "../../components/ui/Button";
import { CloseIcon, PlusIcon } from "../../components/ui/icons";
import { MAX_ALIAS_CHARS, MAX_ALIASES, redundantAliases } from "../../lib/world/aliases";

interface AliasEditorProps {
  /** 現在の名前。名前と同じ別名の注意に使う。 */
  name: string;
  /** 編集中の別名（入力途中の空の行を含む）。保存時に整える（cleanAliases）。 */
  aliases: string[];
  onChange: (next: string[]) => void;
}

/**
 * 別名・呼称（愛称・苗字だけ・旧姓・略称・異名など）の編集。1行1別名で、追加・編集・削除ができる。
 * 保存は呼び出し側（EntityEditor の自動保存）が行う。
 */
export function AliasEditor({ name, aliases, onChange }: AliasEditorProps) {
  const redundant = redundantAliases(name, aliases);
  const full = aliases.length >= MAX_ALIASES;

  return (
    <section aria-label="別名・呼称" className="space-y-2">
      <h3 className="text-small font-medium">別名・呼称</h3>
      <p className="text-small text-ink-muted">
        愛称・苗字だけの呼び方・旧姓・略称・異名など。検索やAIの文脈で、名前と同じように扱われます。
      </p>

      {aliases.length === 0 ? (
        <p className="text-small text-ink-muted">別名はまだありません。下のボタンから追加できます。</p>
      ) : (
        <ul className="space-y-2">
          {aliases.map((alias, index) => (
            <li key={index} className="flex items-center gap-2">
              <input
                value={alias}
                maxLength={MAX_ALIAS_CHARS}
                autoFocus={alias === "" && index === aliases.length - 1}
                onChange={(e) => onChange(aliases.map((a, i) => (i === index ? e.target.value : a)))}
                placeholder="例：あっくん"
                aria-label={`別名 ${index + 1}`}
                className="c-input c-input--sm min-w-0 flex-1"
              />
              <button
                type="button"
                aria-label={`別名 ${index + 1} を削除`}
                title="この別名を削除"
                onClick={() => onChange(aliases.filter((_, i) => i !== index))}
                className="c-icon-btn"
              >
                <CloseIcon />
              </button>
            </li>
          ))}
        </ul>
      )}

      {redundant.length > 0 && (
        <p className="border-l-2 border-warning pl-3 text-small">
          名前と同じ、または重複している別名があります（{redundant.join("、")}）。保存時に1つにまとめられます。
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button onClick={() => onChange([...aliases, ""])} disabled={full}>
          <PlusIcon />
          別名を追加
        </Button>
        {full && <span className="text-small text-ink-muted">別名は{MAX_ALIASES}件までです。</span>}
      </div>
    </section>
  );
}
