import { invoke } from "@tauri-apps/api/core";
import type { Project } from "../../types/project";

/** Rustコマンド呼び出しの薄いラッパー。コマンド名と引数はここに集約する。 */
export function createProject(name: string): Promise<Project> {
  return invoke<Project>("create_project", { name });
}

export function listProjects(): Promise<Project[]> {
  return invoke<Project[]>("list_projects");
}

export function renameProject(id: string, name: string): Promise<Project> {
  return invoke<Project>("rename_project", { id, name });
}

/** 作品と、配下の章・シーン・人物・関係をすべて削除する。 */
export function deleteProject(id: string): Promise<void> {
  return invoke<void>("delete_project", { id });
}
