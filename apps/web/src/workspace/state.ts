import { createStore } from "zustand/vanilla";
import type { CitationRecord } from "@repo/shared/types";
import type { Inspector, WorkspaceSource } from "./types";

export type Pane = "sources" | "chat" | "studio";

interface WorkspaceState {
  pane: Pane;
  strictGrounding: boolean;
  activeSourceIds: Set<string>;
  seenReadyIds: Set<string>;
  inspector: Inspector;
  activeArtifactId: string | null;
  draft: string;
  setPane(pane: Pane): void;
  setGrounding(value: boolean): void;
  syncSources(sources: readonly WorkspaceSource[]): void;
  toggleSource(id: string): void;
  toggleAll(ids: readonly string[]): void;
  inspect(id: string, citation?: CitationRecord): void;
  closeInspector(): void;
  openArtifact(id: string | null): void;
  ask(question: string): void;
  setDraft(question: string): void;
}

export function createWorkspaceState() {
  let visit = 0;
  return createStore<WorkspaceState>()((set) => ({
    pane: "chat",
    strictGrounding: true,
    activeSourceIds: new Set(),
    seenReadyIds: new Set(),
    inspector: { mode: "list" },
    activeArtifactId: null,
    draft: "",
    setPane: (pane) => set({ pane }),
    setGrounding: (strictGrounding) => set({ strictGrounding }),
    syncSources: (sources) =>
      set((current) => {
        const ready = new Set(
          sources
            .filter(({ status }) => status === "ready")
            .map(({ id }) => id),
        );
        const seenReadyIds = new Set(current.seenReadyIds);
        const activeSourceIds = new Set(
          [...current.activeSourceIds].filter((id) => ready.has(id)),
        );
        for (const id of ready) {
          if (!seenReadyIds.has(id)) activeSourceIds.add(id);
          seenReadyIds.add(id);
        }
        return { activeSourceIds, seenReadyIds };
      }),
    toggleSource: (id) =>
      set((current) => {
        const activeSourceIds = new Set(current.activeSourceIds);
        if (activeSourceIds.has(id)) activeSourceIds.delete(id);
        else activeSourceIds.add(id);
        return { activeSourceIds };
      }),
    toggleAll: (ids) =>
      set((current) => ({
        activeSourceIds: new Set(
          ids.every((id) => current.activeSourceIds.has(id)) ? [] : ids,
        ),
      })),
    inspect: (sourceId, citation) =>
      set({
        pane: "sources",
        inspector: {
          mode: "viewer",
          sourceId,
          visit: ++visit,
          ...(citation ? { citation } : {}),
        },
      }),
    closeInspector: () => set({ inspector: { mode: "list" } }),
    openArtifact: (activeArtifactId) => set({ activeArtifactId }),
    ask: (draft) => set({ draft, pane: "chat" }),
    setDraft: (draft) => set({ draft }),
  }));
}

export type WorkspaceStore = ReturnType<typeof createWorkspaceState>;
