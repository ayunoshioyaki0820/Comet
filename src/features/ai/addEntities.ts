import { planMerge, BEFORE_APPLY_LABEL, type ExistingMode } from "../../lib/ai/proposalMerge";
import type { EntityProposal } from "../../lib/ai/drafts";
import { toErrorMessage } from "../../lib/api/errors";
import * as historyApi from "../../lib/api/history";
import * as api from "../../lib/api/knowledge";
import { flushAllAutosavers } from "../../lib/editor/autosave";
import { useEntityHistoryStore } from "../../stores/entityHistoryStore";
import { useSceneLinkStore } from "../../stores/sceneLinkStore";
import { useWorldStore } from "../../stores/worldStore";
import type { Entity } from "../../types/knowledge";

export interface AddEntitiesResult {
  /** WORLDに新しく作成した項目の名前 */
  created: string[];
  /** すでにWORLDにあった項目を、このシーンに関連付けた名前（新規作成はしていない） */
  linkedExisting: string[];
  /** すでにこのシーンに関連付けられていたため、関連付けは何もしなかった名前 */
  alreadyLinked: string[];
  /** すでにWORLDにあった項目の概要・属性を、提案の内容で更新した名前（更新前の内容は履歴に残してある） */
  updated: string[];
  failed: Array<{ name: string; reason: string }>;
}

/**
 * 追加すう1件。`sceneIds` は、追加した項目を関連付けるシーン（複数可。空なら関連付けない）。
 * `onExisting` は、同じ名前の項目がすでにWORLDにあるときの扱い（省略すると上書きしない）。
 */
export interface ProposalToAdd extends EntityProposal {
  sceneIds: readonly string[];
  onExisting?: ExistingMode;
}

const UNSAVED_MESSAGE =
  "編集中の内容を保存できなかったため、上書きを中止しました。保存できてから、もう一度お試しください。";

/** 属性を保存する形に整える（項目名・内容の前後の空白を除き、どちらかが空の項目は落とす）。 */
function cleanAttributes(attributes: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(attributes)) {
    const k = key.trim();
    const v = value.trim();
    if (k !== "" && v !== "") result[k] = v;
  }
  return result;
}

/**
 * 登録済みの項目に、提案の概要・属性を反映する。変更があれば更新後の項目を、無ければ null を返す。
 * 最新の内容をDBから読み直して計画を作り、更新の直前に手動の履歴（更新前の内容）を残す。
 * 履歴の自動作成は更新「後」の内容を残すため、更新前の内容を残すには、この手動の履歴が必要。
 */
async function overwriteExisting(
  entityId: string,
  proposal: EntityProposal,
  mode: ExistingMode,
): Promise<Entity | null> {
  const latest = await api.getEntity(entityId);
  const plan = planMerge(latest, proposal, mode);
  if (plan.unchanged) return null;
  await historyApi.createEntitySnapshot(entityId, BEFORE_APPLY_LABEL);
  const updated = await api.updateEntity(entityId, latest.name, plan.summary, plan.attributes);
  useWorldStore.getState().applyEntity(updated);
  return updated;
}

/**
 * AIが提案した項目（名前・種類・概要・属性）を、WORLDに追加し、`sceneIds` のシーンに関連付ける。種類は人物・場所・組織・世界設定のどれでもよい。
 * 新しく作るときは、createEntity に属性も渡し、1回で作成する。
 * 同じ名前の項目がすでにWORLDにあるときは、新しく作らず（種類も変えず）、シーンへの関連付けを行う。
 * その概要・属性は、`onExisting` で選ばれたときだけ更新する（既定は更新しない）。
 * 更新するときは、先に編集中のフォームの内容を保存し、更新前の内容を履歴に残し、更新後は開いている編集フォームを作り直す。
 * 1件が失敗しても、残りは続けて処理し、失敗した項目の理由を結果に入れる。
 * 作成した項目を「選択中」にはしない（まとめて追加するとき、WORLDの選択が動かないように）。
 * 編集中の内容を保存できなかったときは、何も変えずに例外を投げる。
 */
export async function addEntitiesToWorld(
  projectId: string,
  proposals: readonly ProposalToAdd[],
): Promise<AddEntitiesResult> {
  const result: AddEntitiesResult = { created: [], linkedExisting: [], alreadyLinked: [], updated: [], failed: [] };

  const known = new Map(useWorldStore.getState().entities.map((e) => [e.name.trim(), e]));

  const willOverwrite = proposals.some(
    (p) => p.onExisting !== undefined && p.onExisting !== "link" && known.has(p.name.trim()),
  );
  // 開いている編集フォームの下書きを先に保存する（古い下書きが、あとで上書きし直さないように）
  if (willOverwrite && !(await flushAllAutosavers())) throw new Error(UNSAVED_MESSAGE);

  // シーンごとの「関連付け済みの項目」。対象のシーンだけ、最初に1回取得する
  const sceneIds = [...new Set(proposals.flatMap((p) => p.sceneIds))];
  const linked = new Map<string, Set<string>>();
  for (const sceneId of sceneIds) {
    try {
      linked.set(sceneId, new Set((await api.listSceneEntities(sceneId)).map((e) => e.id)));
    } catch {
      // 取得できなくても続ける（関連付けの重複は、Rust側で扱われる）
      linked.set(sceneId, new Set());
    }
  }

  for (const proposal of proposals) {
    const name = proposal.name.trim();
    if (name === "") continue;
    try {
      let entity = known.get(name);
      const isNew = entity === undefined;
      if (!entity) {
        const created = await api.createEntity(
          projectId,
          proposal.kind,
          name,
          proposal.summary.trim(),
          cleanAttributes(proposal.attributes),
        );
        entity = created;
        known.set(name, created);
        useWorldStore.setState((s) => ({ entities: [...s.entities, created] }));
        result.created.push(name);
      } else if (proposal.onExisting !== undefined && proposal.onExisting !== "link") {
        const updated = await overwriteExisting(entity.id, proposal, proposal.onExisting);
        if (updated) {
          entity = updated;
          known.set(name, updated);
          result.updated.push(name);
        }
      }
      // 指定されたすべてのシーンに関連付ける（すでに関連付け済みのシーンは飛ばす）
      let newLinks = 0;
      for (const sceneId of proposal.sceneIds) {
        const set = linked.get(sceneId) ?? new Set<string>();
        linked.set(sceneId, set);
        if (set.has(entity.id)) continue;
        await api.linkSceneEntity(sceneId, entity.id);
        set.add(entity.id);
        newLinks += 1;
      }
      if (!isNew && proposal.sceneIds.length > 0) {
        if (newLinks > 0) result.linkedExisting.push(name);
        else result.alreadyLinked.push(name);
      }
    } catch (e) {
      result.failed.push({ name, reason: toErrorMessage(e) });
    }
  }

  if (result.updated.length > 0) {
    // 開いている編集フォームを、更新後の内容で作り直す。履歴パネルの一覧も、新しい履歴を含めて取得し直す
    useEntityHistoryStore.getState().requestReload();
    await useEntityHistoryStore.getState().refresh();
  }

  // 右パネルの「関連する人物・場所」が、関連付けを変えたシーンを表示しているなら、最新の関連付けに更新する
  const shownSceneId = useSceneLinkStore.getState().sceneId;
  if (shownSceneId && sceneIds.includes(shownSceneId)) await useSceneLinkStore.getState().load(shownSceneId);
  return result;
}
