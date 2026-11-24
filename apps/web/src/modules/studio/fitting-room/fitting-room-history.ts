import { emptyFittingDraft, type FittingDraft } from "./fitting-room-state";

type Update = (draft: FittingDraft) => FittingDraft;
export type FittingHistoryAction =
  | { kind: "edit"; update: Update }
  | { kind: "restore"; draft: FittingDraft }
  | { kind: "saved"; outfit: NonNullable<FittingDraft["outfit"]>; name: string }
  | { kind: "undo" | "redo" };

interface History {
  past: FittingDraft[];
  present: FittingDraft;
  future: FittingDraft[];
}
export const initialHistory: History = {
  past: [],
  present: emptyFittingDraft,
  future: [],
};

export function fittingHistory(
  state: History,
  action: FittingHistoryAction,
): History {
  switch (action.kind) {
    case "restore":
      return { past: [], present: action.draft, future: [] };
    case "saved": {
      // The server version advances even when the designer later undoes a local edit.
      const refresh = (draft: FittingDraft) =>
        draft.outfit?.id === action.outfit.id
          ? { ...draft, outfit: action.outfit }
          : draft;
      return {
        past: state.past.map(refresh),
        future: state.future.map(refresh),
        present: { ...state.present, outfit: action.outfit, name: action.name },
      };
    }
    case "undo": {
      const prior = state.past.at(-1);
      return prior
        ? {
            past: state.past.slice(0, -1),
            present: prior,
            future: [state.present, ...state.future],
          }
        : state;
    }
    case "redo": {
      const next = state.future[0];
      return next
        ? {
            past: [...state.past, state.present],
            present: next,
            future: state.future.slice(1),
          }
        : state;
    }
    case "edit": {
      const next = action.update(state.present);
      if (
        next === state.present ||
        JSON.stringify(next) === JSON.stringify(state.present)
      )
        return state;
      return {
        past: [...state.past.slice(-39), state.present],
        present: next,
        future: [],
      };
    }
  }
}
