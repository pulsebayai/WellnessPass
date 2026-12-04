// D-41: an admin never writes to their own membership. The UI hides the write controls on it; SQL answers
// `forbidden` anyway.
export function isOwnMembership(row: { user_id: string }, viewerId: string): boolean {
  return row.user_id === viewerId;
}
