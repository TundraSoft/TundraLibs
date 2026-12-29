/**
 * @fileoverview Barrel for the internal utils — the pure, individually
 * tested functions the framework composes. Package-internal: this
 * folder is NOT a package export; consumers reach behaviour through
 * the Application/context surface.
 *
 * @module
 */

export {
  type ApiSurface,
  normalizeApiSurface,
  normalizeHostname,
  requestHostname,
  resolveSurface,
  stripApiPrefix,
} from './apiSurface.ts';
export { buildExporter } from './buildExporter.ts';
export { buildState, type StateMode } from './buildState.ts';
export { isSwap, type SwapOptions } from './isSwap.ts';
export { createRequestIdSequence } from './requestId.ts';
export {
  CSRF_TOKEN,
  mark,
  markOf,
  SESSION_ISSUED,
  STATIC_SERVED,
} from './requestMarks.ts';
export { isTemplate, normalizeRouteTemplate } from './routeTemplate.ts';
export { compose } from './compose.ts';
export { maskToken, unmaskToken } from './csrfMask.ts';
export {
  assertCookieAttributes,
  assertCookieConfig,
  type CookieOptions,
  isToken,
  parseCookies,
  serializeCookie,
  signValue,
  verifySignedValue,
} from './cookies.ts';
export { detachJSON } from './detachJSON.ts';
export { djb2 } from './hash.ts';
export { ifNoneMatch } from './ifNoneMatch.ts';
export { isThenable } from './isThenable.ts';
export { negotiate } from './negotiate.ts';
export { attachContainer, currentContainer } from './requestContainer.ts';
export {
  normalizeStaticConfig,
  serveStaticFile,
  type StaticMount,
} from './staticFiles.ts';
export { validated } from './validated.ts';
export {
  accessGuard,
  type AccessHost,
  authPrelude,
  enforceAccess,
} from './access.ts';
export {
  assertBindable,
  assertBoundParams,
  buildInvoker,
  checkReturned,
  extractBind,
} from './bindings.ts';
export {
  assertAccess,
  assertMiddlewareList,
  joinPaths,
  mergeOptions,
  pathSlug,
  splitChain,
} from './registration.ts';
export {
  assertRouteCache,
  cached,
  type CacheHost,
  describeCache,
  invalidateRoute,
  storableReply,
} from './cache.ts';
export { errorMapping, mapError } from './mapError.ts';
export { memoryStore } from './memoryStore.ts';
export {
  chosenParts,
  COMPOSE_DEFAULTS,
  type ComposeLimits,
  type ComposePlan,
  type ComposePlanPart,
  type ComposeRun,
  partsFragment,
  planCompose,
  runCompose,
  selectParts,
} from './composer.ts';
export {
  bodyCapFor,
  parseBody,
  parseBodyBytes,
  type ParseBodyOptions,
  type ParseBodyResult,
  readCapped,
} from './parseBody.ts';
export {
  type PagingCandidates,
  pagingFromHeaders,
  pagingFromQuery,
  pagingFromRecord,
  parsePaging,
  type ParsePagingOptions,
} from './parsePaging.ts';
export {
  parseQueryFilters,
  type ParseQueryOptions,
} from './parseQueryFilters.ts';
export {
  resolveClientAddress,
  type ResolvedClientAddress,
} from './resolveClientAddress.ts';
export { runHandler } from './runHandler.ts';
export { serializeResponse } from './serializeResponse.ts';
export {
  frameSseEvent,
  isStreamBody,
  type SseEvent,
  sseStream,
  type StreamBody,
  toReadableStream,
} from './streams.ts';
export { type SocketErrorEnvelope, socketOutcome } from './socketOutcome.ts';
export {
  escapeRegExp,
  resolveVersion,
  type VersioningConfig,
} from './resolveVersion.ts';
export { Meter, type MeterSample } from './Meter.ts';
export {
  assertSecuritySchemes,
  buildOpenApi,
  type OpenApiInfo,
  type OpenApiOAuthFlow,
  type OpenApiOAuthFlows,
  type OpenApiSecurityScheme,
  type OpenApiSecuritySchemes,
  type OpenApiServer,
  toOpenApiPath,
} from './buildOpenApi.ts';
export { pickEncoding } from './pickEncoding.ts';
export { assertRedirectTarget } from './redirectTarget.ts';
export { isSocketOriginAllowed } from './socketOrigin.ts';
