import './global.web-auto-imports.js'
import './apollo/typeOverrides.js'
import './config.js'

export { FatalErrorBoundary } from './components/FatalErrorBoundary.js'

export {
  FetchConfigProvider,
  useFetchConfig,
} from './components/FetchConfigProvider.js'
export { useNewVersionAvailable } from './components/useNewVersionAvailable.js'
export type { UseNewVersionAvailableOptions } from './components/useNewVersionAvailable.js'
export { useQuery, useMutation, useSubscription } from '@apollo/client/react'
export { useFragment } from './apollo/fragmentRegistry.js'
export type {
  FragmentHookOptions,
  FragmentHookResult,
} from './apollo/fragmentRegistry.js'

export * from './components/cell/CellCacheContext.js'

export { useCellPolling } from './components/cell/useCellPolling.js'
export { useCellRefetch } from './components/cell/CellRefetchContext.js'
export type { UseCellRefetchResult } from './components/cell/CellRefetchContext.js'

export { createCell } from './components/cell/createCell.js'
export { createFragmentCell } from './components/cell/createFragmentCell.js'

export type {
  CellProps,
  CellFailureProps,
  CellLoadingProps,
  CellSuccessProps,
  CellSuccessData,
  CellBeforeQueryOptions,
  CellBeforeQueryResult,
  DataObject,
} from './components/cell/cellTypes.js'

export type {
  FragmentCellData,
  WithFragments,
} from './components/cell/fragmentTypes.js'

export * from './graphql.js'

export * from './components/CedarProvider.js'

export * from './components/MetaTags.js'
export * from './components/Metadata.js'
import { Helmet } from '@dr.pogodin/react-helmet'
export { Helmet as Head, Helmet }

export * from './components/htmlTags.js'
export * from './routeHooks.types.js'

export * from './components/ServerInject.js'

export type { TypedDocumentNode } from '@apollo/client'

import { registerPreloadErrorReload } from './reloadOnPreloadError.js'

// Runs once per page load, when the app first imports `@cedarjs/web`, so
// every Cedar app recovers from stale chunks after a deploy without changes
// to its own code
registerPreloadErrorReload()
