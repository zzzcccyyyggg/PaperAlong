// The owner header binds an open tab to the account it loaded. It never grants
// access: the server still validates the current cookie and platform session.
export const sessionRejected = 'paperalong:session-rejected';
export const sessionRestored = 'paperalong:session-restored';
export function checkSession(response: Response, owner?: string) {
  if (typeof window !== 'undefined' && owner && [401, 403].includes(response.status))
    window.dispatchEvent(new CustomEvent(sessionRejected, { detail: owner }));
}
