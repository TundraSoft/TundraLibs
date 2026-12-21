/**
 * @fileoverview The designer behind `norm design`: a local web server
 * that serves a schema designer page over one design file.
 * @module
 */
export {
  type DesignerOptions,
  type Listen,
  type Listening,
  type RunningDesigner,
  startDesigner,
} from './server.ts';
export type { FetchLike, UiKitFile } from './uiKit.ts';
