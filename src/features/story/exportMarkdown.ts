import { save } from "@tauri-apps/plugin-dialog";
import { exportMarkdownFile } from "../../lib/api/export";
import { getScene, listChapters, listScenes } from "../../lib/api/knowledge";
import { flushAllAutosavers } from "../../lib/editor/autosave";
import { buildManuscript, sceneToMarkdown, type ManuscriptChapter } from "../../lib/editor/markdown";

function toFileName(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|]/g, "_").trim();
  return cleaned === "" ? "untitled" : cleaned;
}

/** 保存ダイアログで保存先を選んでもらう。キャンセルなら null。 */
async function chooseDestination(defaultName: string): Promise<string | null> {
  return save({
    defaultPath: `${toFileName(defaultName)}.md`,
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
}

/** 書き出す直前に、編集中の内容をすべて保存する。保存できなければ書き出さない。 */
async function ensureSaved(): Promise<void> {
  const ok = await flushAllAutosavers();
  if (!ok) throw new Error("本文の保存に失敗しているため、書き出しを中止しました。");
}

/** 1シーンをMarkdownで書き出す。書き出したパス（キャンセル時は null）を返す。 */
export async function exportSceneMarkdown(sceneId: string, sceneTitle: string): Promise<string | null> {
  const path = await chooseDestination(sceneTitle);
  if (!path) return null;
  await ensureSaved();
  const scene = await getScene(sceneId);
  await exportMarkdownFile(path, sceneToMarkdown(scene.title, scene.content));
  return path;
}

/** 作品全体（章・シーンの順）をMarkdown 1ファイルで書き出す。 */
export async function exportProjectMarkdown(projectId: string, projectName: string): Promise<string | null> {
  const path = await chooseDestination(projectName);
  if (!path) return null;
  await ensureSaved();

  const chapters = await listChapters(projectId);
  const manuscriptChapters: ManuscriptChapter[] = [];
  for (const chapter of chapters) {
    const items = await listScenes(chapter.id);
    const scenes = await Promise.all(items.map((item) => getScene(item.id)));
    manuscriptChapters.push({
      title: chapter.title,
      scenes: scenes.map((s) => ({ title: s.title, content: s.content })),
    });
  }

  await exportMarkdownFile(path, buildManuscript({ title: projectName, chapters: manuscriptChapters }));
  return path;
}
