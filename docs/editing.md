# Editing guide

topo-graph is a graph editor, not a diagram builder. It has no ports, routed edges or sub-flows. Every gesture ends in exactly one `store.apply()` batch, which is one undo step, and every edit reaches `useGraphChanges` / `store.onChange` with user IDs.

| Gesture | Default trigger | Option |
| --- | --- | --- |
| Add node | double-click empty space | `addNodeOn: 'dblclick-empty' \| 'click-empty' \| 'none'`, `createNode(at) => ({ id, position?, color?, size? })` |
| Connect | alt-drag from a node; the preview follows the pointer and snaps to the node under it | `connectModifier`, `isValidConnection(src, dst)`, `connectToNew` (drop on empty space creates node + edge in one step) |
| Move | drag a node (drags the whole selection if the node is selected) | `keepPinOnRelease` |
| Delete | Delete / Backspace after a press in the canvas | `deleteKeys`, `onBeforeDelete(sel) => boolean \| Promise<boolean>` (can cancel) |
| Undo / redo | ⌘/Ctrl+Z, ⇧⌘/Ctrl+Z (or ⌘/Ctrl+Y) | `api.undo()`, `api.redo()`, `useHistory(store)` |
| Lasso select | shift-drag | — |
| Escape | cancels the current gesture and clears the selection | — |

During a drag, positions update visually only (spec F22). On release the original positions are restored silently and a single `move` command is applied, so undo returns to where the drag started.

**Rebalancing.** With a force layout running, an edit heats the touched nodes (heat = 1, spread 0.5 per hop, `incremental.hops`, default 2). Each node moves with `alpha_i = max(heat_i, globalAlpha)`, so nodes far from the edit don't move. Nodes added through the API without a position are placed at the mean of their placed neighbours plus jitter once their edges arrive. Deleting a node heats its neighbours at 0.5 so the hole closes gently. `api.relayout({ scope: 'all' })` reheats everything.

**New elements** pop in over ≤ 200 ms and keep an accent tint for about 3 s.

**HTML overlay.** `overlay={{ max: 200, render: (node) => <Card id={node.id} /> }}` mounts real React components for selected nodes, then pinned nodes, then the largest on screen. They are positioned each frame with CSS transforms, without React re-renders, and fade out below `minRadiusPx`.
