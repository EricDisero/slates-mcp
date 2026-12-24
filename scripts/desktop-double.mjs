// The desktop client's capability question and quote call, for a check's fake desktop: spread
// `clientCalls` into the fake beside its own requireCapability, get and post.
//   hasCapability answers as the fake's requireCapability does (refused = the desktop lacks it).
//   quote reads the request from the query, as the client calls a desktop before 'quote-post'.
// The real client's own choice between body and query is proven in quote-ops-check.mjs.
export const clientCalls = {
  async hasCapability(cap) {
    try { await this.requireCapability(cap, ''); return true } catch { return false }
  },
  quote(path, field, request) {
    return this.get(path, { [field]: JSON.stringify(request) })
  },
}

// A signed-in app answers an account read with the server's own reply; `registry` stands in for the server. With no path it
// says whose sign-in it is (`registry.account`, unnamed unless a check names it).
export const accountRead = (registry) => async ({ path } = {}) => path === undefined ? { signedIn: true, account: registry.account === undefined ? 'mark-one' : registry.account } : ({ signedIn: true, status: 200, body: await registry.get(path) })
/** `ctx.cloud` on a computer with no key: the real client refuses to be made. (Not imported: the package fixes its
 *  ~/.slates path as it loads, and some checks set their temporary home after this file is.) */
export const noKey = () => { throw Object.assign(new Error('No Slates account to use here: run `slates login` for a cloud key.'), { code: 'CLOUD_TOKEN_MISSING' }) }
/** One MCP connection that has read every guide: it remembers the account of its last quote. */
export const connection = () => Object.assign(new Set(), { has: () => true })
/** A context whose prices come through the signed-in app: `cloud` answers the app's account reads, and the agent holds no key. */
export const throughApp = ({ desktop, cloud, ...rest }) => ({
  ...rest,
  cloud: noKey,
  desktop: () => {
    const app = desktop()
    const signedIn = {
      ...app,
      payingAs: () => signedIn,
      hasCapability: async (cap) => cap === 'account-read' || app.hasCapability(cap),
      get: (path, query) => (path === '/agent/account/read' ? accountRead(cloud())(query) : app.get(path, query)),
    }
    return signedIn
  },
})
