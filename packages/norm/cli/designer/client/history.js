// Undo and redo over whole states. A state is any value; the page keeps
// `{ design, raw }`. Designs are never changed in place (model.js), so a
// step holds a reference and costs only what changed.

/** How many steps back are kept. */
export const HISTORY_LIMIT = 100;

export const emptyHistory = () => ({ past: [], future: [] });

/** `history` after a change that left the state `before`. */
export const record = (history, before) => ({
  past: [...history.past, before].slice(-HISTORY_LIMIT),
  future: [],
});

/** One step back from `now`: `{ state, history }`, or undefined. */
export const undo = ({ past, future }, now) =>
  past.length === 0 ? undefined : {
    state: past.at(-1),
    history: { past: past.slice(0, -1), future: [now, ...future] },
  };

/** One step forward from `now`: `{ state, history }`, or undefined. */
export const redo = ({ past, future }, now) =>
  future.length === 0 ? undefined : {
    state: future[0],
    history: { past: [...past, now], future: future.slice(1) },
  };

/** Whether both designs give the same file. */
export const sameDesign = (a, b) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The entity to show after stepping from one design to another: one the
 * step brought back, else `selected` when it is still there and it
 * changed or nothing else did, else the first that changed.
 */
export function entityToShow(from, to, selected) {
  const before = new Map(from.entities.map((e) => [e.key, e]));
  const back = to.entities.filter((e) => !before.has(e.key));
  if (back.length === 1) return back[0].key;
  const stays = to.entities.some((e) => e.key === selected);
  if (back.length > 1) return stays ? selected : undefined;
  const changed = to.entities.filter((e) => !sameDesign(before.get(e.key), e));
  if (
    stays && (changed.length === 0 || changed.some((e) => e.key === selected))
  ) {
    return selected;
  }
  return changed[0]?.key;
}
