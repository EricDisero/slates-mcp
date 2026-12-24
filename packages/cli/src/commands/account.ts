import { SlatesAccount, SlatesCloudClient, SlatesDesktopClient, type SlatesUserInfo } from '@slatesvideo/shared'

/** The account an agent on this computer uses: the one signed in to the app, else the cloud key's. */
export const slatesAccount = (): SlatesAccount =>
  new SlatesAccount({ desktop: () => new SlatesDesktopClient(), cloud: () => new SlatesCloudClient() })

export async function readAccount(): Promise<{ me: SlatesUserInfo; credits: number; via: string }> {
  const account = slatesAccount()
  const me = await account.get<SlatesUserInfo>('/api/agent/me')
  return {
    me,
    // Credits since the 2026-07-07 re-denomination (credit_balance_cents is a legacy alias carrying the same value).
    credits: me.user.credit_balance ?? me.user.credit_balance_cents ?? 0,
    via: account.credentialKey === null ? 'signed in to the Slates app' : "this computer's cloud key",
  }
}
