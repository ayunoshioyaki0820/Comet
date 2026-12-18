import { useCompareStore } from "../../stores/compareStore";
import { CompareView } from "./CompareView";
import { ExpandPanel } from "./ExpandPanel";
import { IdeaEditor } from "./IdeaEditor";

/**
 * 中央カラム（LAB）。通常は、選択中のアイデアの編集とその下の「AIで展開」。
 * 比較ビューを開いている間は、横並びの比較だけを表示する（生成中の展開は裏で続き、戻ると結果が見られる）。
 */
export function LabCenter() {
  const comparing = useCompareStore((s) => s.viewing);
  if (comparing) return <CompareView />;
  return (
    <>
      <IdeaEditor />
      <ExpandPanel />
    </>
  );
}
