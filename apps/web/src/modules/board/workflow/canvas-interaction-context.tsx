import { createContext, useContext } from "react";
import type { TLShapeId } from "tldraw";
import type { ArtworkRenameOptions, ArtworkRenameTarget } from "./use-artwork-rename";

interface CanvasArtworkRename extends Pick<ArtworkRenameOptions, "projectId" | "onGraphRefresh"> {
  targets: ReadonlyMap<string, ArtworkRenameTarget>;
}

export const CanvasInteractionContext = createContext<{
  open: (shapeId: TLShapeId) => void;
  artworkRename: CanvasArtworkRename | null;
} | null>(null);
export const useCanvasInteraction = () => useContext(CanvasInteractionContext);
