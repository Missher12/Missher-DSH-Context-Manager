import { createRequire } from 'node:module'
import * as session from '@deepseek-ai/dsh-session'
import type { EpochHeader } from '@deepseek-ai/dsh-session/types'
import type { SessionEvent, SessionMessageProjection, SurfaceFoldResult } from '@deepseek-ai/dsh-session'

interface StoreHelpers {
  canonicalHeader(header: EpochHeader): EpochHeader
  foldSurface(events: readonly SessionEvent[], projections?: readonly SessionMessageProjection[]): SurfaceFoldResult
}

// 0.3 split implementations out of the Session contract. Resolve only the
// installed host's implementation, never a second copy of the session store.
export const splitSessionStore = !('canonicalHeader' in session && 'foldSurface' in session)
const helpers: StoreHelpers = !splitSessionStore
  ? session as typeof session & StoreHelpers
  : createRequire(import.meta.url)('@deepseek-ai/dsh-session-store')
export const { canonicalHeader, foldSurface } = helpers
