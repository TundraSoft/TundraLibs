/**
 * @fileoverview `@tundralibs/modulator/tools` — a host's commands as tools
 * for an agent: describe those a caller may run, and run one by name. It
 * speaks no protocol itself.
 *
 * @module
 */

export { callTool } from './callTool.ts';
export { describeTools } from './describeTools.ts';
export type {
  ModuleTool,
  ModuleToolCallOptions,
  ModuleToolContent,
  ModuleToolResult,
} from '../types/mod.ts';
