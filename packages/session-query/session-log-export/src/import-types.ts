/** Import response fields shared by the Host route and the browser request. */

/** Why one archive was not imported. */
export type SessionLogImportFailureReason =
  | 'busy'
  | 'workspace-not-found'
  | 'too-large'
  | 'unreadable-archive'
  | 'not-session-export'
  | 'unsupported-version'
  | 'invalid-log'
  | 'storage-failed'

/** What one import stored. */
export interface SessionLogImportResult {
  /** Newly minted id of the imported conversation. */
  readonly sessionId: string
  /** Subagent Sessions stored with it. */
  readonly subagentCount: number
  /** Attachments the log names that the archive lacks or the Host could not store; their references stay unreadable. */
  readonly missingAttachments: number
}

/** JSON answer of the import route. */
export type SessionLogImportResponse =
  | { readonly ok: true; readonly value: SessionLogImportResult }
  | { readonly ok: false; readonly error: { readonly reason: SessionLogImportFailureReason; readonly message: string } }
