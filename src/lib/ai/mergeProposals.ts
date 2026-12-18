/**
 * 複数のシーンから抽出した提案を、名前ごとに1件にまとめる。
 * 画面に依存しない純粋な処理だけを置く（テストできるようにするため）。
 *
 * ルール：
 * - 同じ名前（前後の空白を除く）は1件にまとめ、種類は最初の提案のものを使う。
 * - 概要は、最初に出てきた（空でない）ものを使う。属性は項目ごとに、最初に出てきた値を使う（後から違う値が出ても変えない）。
 * - 出てきたシーンは、重複なく順に集める（追加するとき、そのすべてのシーンに関連付ける）。
 * - 表記ゆれ（別の呼び方）は、同じ人物でも別の項目になる。確認画面で、利用者が取捨する。
 */
import type { EntityProposal } from "./drafts";
import { PROPOSAL_LIMITS } from "./drafts";

/** 1つのシーンから抽出した提案。 */
export interface SceneProposals {
  sceneId: string;
  sceneTitle: string;
  proposals: readonly EntityProposal[];
}

/** 複数のシーンから集めた1件ぶん。`scenes` は、この項目が出てきたシーン（出てきた順）。 */
export interface MergedProposal extends EntityProposal {
  scenes: Array<{ id: string; title: string }>;
}

export function mergeSceneProposals(results: readonly SceneProposals[]): MergedProposal[] {
  const merged = new Map<string, MergedProposal>();
  for (const result of results) {
    for (const proposal of result.proposals) {
      const name = proposal.name.trim();
      if (name === "") continue;
      let target = merged.get(name);
      if (!target) {
        target = {
          name,
          kind: proposal.kind,
          summary: proposal.summary,
          attributes: { ...proposal.attributes },
          scenes: [],
        };
        merged.set(name, target);
      } else {
        if (target.summary.trim() === "" && proposal.summary.trim() !== "") target.summary = proposal.summary;
        for (const [key, value] of Object.entries(proposal.attributes)) {
          if (Object.keys(target.attributes).length >= PROPOSAL_LIMITS.attributeCount) break;
          if (Object.prototype.hasOwnProperty.call(target.attributes, key)) continue;
          target.attributes[key] = value;
        }
      }
      if (!target.scenes.some((s) => s.id === result.sceneId)) {
        target.scenes.push({ id: result.sceneId, title: result.sceneTitle });
      }
    }
  }
  return [...merged.values()];
}
