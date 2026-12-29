/**
 * @fileoverview Barrel re-exporting the public rapid type definitions.
 * Subfolders namespace by subsystem (`application/`, `context/`) — the
 * file name drops the folder-implied prefix, the exported identifier
 * keeps it. Transport-facing signatures (the Rapid-prefixed ones) and
 * registration entries live at the root under the package namespace.
 *
 * @module
 */

export type { RapidApplicationEvents } from './application/Events.ts';
export type { RapidApplicationExporterConfig } from './application/ExporterConfig.ts';
export type { RapidApplicationFactoryOptions } from './application/FactoryOptions.ts';
export type { RapidApplicationFetchInfo } from './application/FetchInfo.ts';
export type { RapidApplicationOptions } from './application/Options.ts';
export type { RapidApplicationPagingOptions } from './application/PagingOptions.ts';
export type { RapidApplicationSocketData } from './application/SocketData.ts';
export type { RapidApplicationQueryOptions } from './application/QueryOptions.ts';
export type { RapidAccessLogOptions } from './application/AccessLogOptions.ts';
export type { RapidApplicationHeaderOptions } from './application/HeaderOptions.ts';
export type { RapidApplicationMetricsOptions } from './application/MetricsOptions.ts';
export type { RapidApplicationServerOptions } from './application/ServerOptions.ts';
export type { RapidApplicationStaticConfig } from './application/StaticConfig.ts';
export type { RapidApplicationStaticEntry } from './application/StaticEntry.ts';
export type { RapidApplicationUploadOptions } from './application/UploadOptions.ts';
export type { RapidChannelOptions } from './ChannelOptions.ts';
export type { RapidClusterMember } from './cluster/Member.ts';
export type { RapidClusterSnapshot } from './cluster/Snapshot.ts';
export type { RapidAccessReportRow } from './AccessReportRow.ts';
export type { RapidAuthBinding } from './AuthBinding.ts';
export type { RapidCacheStore } from './CacheStore.ts';
export type { RapidRouteCache } from './RouteCache.ts';
export type { RapidComposeOptions } from './ComposeOptions.ts';
export type { RapidComposePart } from './ComposePart.ts';
export type { RapidComposeSlot } from './ComposeSlot.ts';
export type { RapidUiComposeOptions } from './UiComposeOptions.ts';
export type { RapidBinder, RapidBinderSource } from './Binder.ts';
export type { RapidBinds } from './Binds.ts';
export type { RapidBoundHandler } from './BoundHandler.ts';
export type { RapidBoundReply } from './BoundReply.ts';
export type { RapidBoundRouteOptions } from './BoundRouteOptions.ts';
export type { RapidBoundSocketOptions } from './BoundSocketOptions.ts';
export type { RapidErrorHandler } from './ErrorHandler.ts';
export type { RapidErrorMapper } from './ErrorMapper.ts';
export type { RapidFinishContext } from './FinishContext.ts';
export type { RapidFinishHook } from './FinishHook.ts';
export type { RapidFinishHTTPContext } from './FinishHTTPContext.ts';
export type { RapidFinishInfo } from './FinishInfo.ts';
export type { RapidFinishReply } from './FinishReply.ts';
export type { RapidFinishSOCKETContext } from './FinishSOCKETContext.ts';
export type { RapidNotice } from './Notice.ts';
export type { RapidContextArgs } from './context/Args.ts';
export type { RapidContextPaging } from './context/Paging.ts';
export type { RapidContextQuery } from './context/Query.ts';
export type { RapidContextQueryFilter } from './context/QueryFilter.ts';
export type { RapidContextQuerySort } from './context/QuerySort.ts';
export type { RapidContextResponse } from './context/Response.ts';
export type { RapidContextState } from './context/State.ts';
export type { RapidContextSurface } from './context/Surface.ts';
export type { RapidSurfacePayload } from './SurfacePayload.ts';
export type { RapidContextType } from './context/Type.ts';
export type { RapidContext } from './Context.ts';
export type { RapidCoreData } from './CoreData.ts';
export type { RapidLayoutData } from './LayoutData.ts';
export type { RapidErrorTemplates } from './ErrorTemplates.ts';
export type { RapidFormError } from './FormError.ts';
export type { RapidFormResult } from './FormResult.ts';
export type {
  RapidHTTPRequestBody,
  RapidUploadedFile,
} from './HTTPRequestBody.ts';
export type { RapidHTTPHandler } from './HTTPHandler.ts';
export type { RapidHTTPMiddleware } from './HTTPMiddleware.ts';
export type { RapidMiddleware } from './Middleware.ts';
export type { RapidSOCKETHandler } from './SOCKETHandler.ts';
export type { RapidSOCKETMiddleware } from './SOCKETMiddleware.ts';
export type { RapidRouteEntry } from './RouteEntry.ts';
export type { RapidRouteOpenApi } from './RouteOpenApi.ts';
export type {
  RapidRouteResponse,
  RapidRouteResponseKind,
} from './RouteResponse.ts';
export type { RapidRouteGroup } from './RouteGroup.ts';
export type { RapidRouteGroupOptions } from './RouteGroupOptions.ts';
export type { RapidRouteVerb } from './RouteVerb.ts';
export type { RapidRouteOptions } from './RouteOptions.ts';
export type { RapidRouteTemplate } from './RouteTemplate.ts';
export type { RapidSchema } from './Schema.ts';
export type { RapidSocketOptions } from './SocketOptions.ts';
export type { RapidSocketEntry } from './SocketEntry.ts';
export type { RapidTemplate } from './Template.ts';
export type { RapidUiConfigOptions } from './UiConfigOptions.ts';
export type { RapidUiOptions } from './UiOptions.ts';
export type { RapidUiTemplateOptions } from './UiTemplateOptions.ts';
export type { RapidView } from './View.ts';
