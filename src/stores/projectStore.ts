import { create } from "zustand";
import { toErrorMessage } from "../lib/api/errors";
import { createProject, deleteProject, listProjects, renameProject } from "../lib/api/projects";
import type { Project } from "../types/project";

type Status = "idle" | "loading" | "error";

interface ProjectState {
  projects: Project[];
  status: Status;
  error: string | null;
  load: () => Promise<void>;
  /** 作成に成功したら、作成した作品を返す。失敗時は null（error に理由が入る）。 */
  add: (name: string) => Promise<Project | null>;
  rename: (id: string, name: string) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  projects: [],
  status: "idle",
  error: null,

  async load() {
    set({ status: "loading", error: null });
    try {
      const projects = await listProjects();
      set({ projects, status: "idle" });
    } catch (e) {
      set({ status: "error", error: toErrorMessage(e) });
    }
  },

  async add(name) {
    set({ status: "idle", error: null });
    try {
      const project = await createProject(name);
      set({ projects: [project, ...get().projects] });
      return project;
    } catch (e) {
      set({ status: "error", error: toErrorMessage(e) });
      return null;
    }
  },

  async rename(id, name) {
    set({ error: null });
    try {
      const updated = await renameProject(id, name);
      set({ projects: get().projects.map((p) => (p.id === id ? updated : p)) });
      return true;
    } catch (e) {
      set({ status: "error", error: toErrorMessage(e) });
      return false;
    }
  },

  async remove(id) {
    set({ error: null });
    try {
      await deleteProject(id);
      set({ projects: get().projects.filter((p) => p.id !== id) });
      return true;
    } catch (e) {
      set({ status: "error", error: toErrorMessage(e) });
      return false;
    }
  },
}));
