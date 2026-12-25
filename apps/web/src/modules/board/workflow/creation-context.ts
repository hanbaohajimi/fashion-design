import { createContext } from "react";

export const CreationCatalogContext = createContext<{
  visible: boolean;
  toggle: () => void;
} | null>(null);

export const CreationWorkspaceContext = createContext<{
  registerObjects: (open: () => void) => () => void;
  createNode: (kind: "image" | "text" | "video") => void;
  openResources: (tab: "upload" | "existing") => void;
  creating: boolean;
  creationReady: boolean;
  creationUnavailable: boolean;
} | null>(null);
