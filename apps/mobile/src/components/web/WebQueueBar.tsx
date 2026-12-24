// 14-B B2 (ruling R21; W-1): the Queue's web-only second header row (Refresh; B4 adds Sign out). Native build: nothing
// (Android keeps pull-to-refresh and the More sheet's Sign out; the Queue header and its style stay untouched).
export function WebQueueBar(_props: { onRefresh: () => void; onSignOut?: () => void }) {
  return null;
}
