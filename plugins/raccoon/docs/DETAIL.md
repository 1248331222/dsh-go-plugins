---
description: "Sign in to SenseTime 小浣熊 (xiaohuanxiong.com) by QR code from dsh-go, check your credits, claim the login reward, and use its models straight from the model picker."
---

# Raccoon · dsh-go plugin

Brings your SenseTime 小浣熊 ([xiaohuanxiong.com](https://xiaohuanxiong.com)) account into the native interface of the **dsh-go** phone app — no web UI needed.

## What it does

### Tap the capsule, scan to sign in

A「小浣熊」capsule sits above the composer. Open it and tap **Sign in by QR**: the QR code is drawn **inside the panel**. Scan it with WeChat and confirm on your phone.

The credential goes into the DSH credential store, never into the plugin directory. The token refreshes itself afterwards; you only sign in again if it expires.

> The QR code is on your phone's own screen, so screenshot it and use WeChat's "Scan › Album", or scan it from another device.

### See where your credits come from

The panel shows **available credits** and breaks them down the way the site does:

| Pool | Meaning |
| --- | --- |
| Reward | One-off bonuses from events and invites |
| Daily | The allowance granted each day |
| Member | Credits bundled with a subscription |
| Top-up | Credits you paid for |

A separate line shows today's grant.

### Claim the login reward

New accounts get a **one-time login reward**. The plugin reads the task state and only shows **Claim reward** while it is genuinely unclaimed; once claimed the button disappears instead of sitting there doing nothing.

### Point history

**Point history** lists recent consumption: time, event, points. Faster than digging through the website to see where the credits went.

### Live balance in the status strip

The strip above the composer shows your balance, e.g. `Raccoon 9331 pts`, refreshed once a minute. You can switch this surface off in the plugin details.

### Models, ready to use

After signing in, the 小浣熊 models appear in the DSH model picker under the「小浣熊」group — enabled and switched exactly like any other provider.

## About "daily check-in"

小浣熊 has **no daily check-in that pays credits**. This was verified, not skipped:

| Endpoint | Result |
| --- | --- |
| `/api/web/points/v1/tasks` | Only invite and new-user tasks |
| `/api/web/points/v1/checkin` | 404 |
| `/api/web/points/v1/sign` | 404 |
| `/api/web/points/v1/daily` | 404 |
| `/api/web/desktop/v1/checkin` | 404 |

Credits actually come from the **login reward, invites, and the daily allowance**. The daily allowance is granted server-side — there is nothing to tap — so the plugin simply displays it.

A fake check-in button would be worse than none.

## Install

Requires the dsh-go on-device engine, DSH `^0.3.0-rc.2`.

```sh
git clone https://github.com/1248331222/dsh-go-plugins.git
dsh plugin --profile web add "link:$PWD/dsh-go-plugins/plugins/raccoon"
```

If the capsule does not appear, restart the engine once under `Settings › Engine`.

## Data and privacy

- The credential lives in the DSH credential store (`dsh-raccoon-connect/account`), not in the plugin directory.
- The model catalog snapshot and enabled-model settings go to `<profile>/.dsh-raccoon-connect/state/`.
- Chat requests pass through the plugin's own loopback forwarding service, which is not exposed to the network.
- The plugin never reads, records or uploads your password; token-shaped content is replaced with `[token]` before any error text is shown.

## Known limits

- On-device dsh-go engine only; the native surfaces are absent over DSH Remote.
- Catalog caches are created after the first sign-in, so a fresh install shows placeholders until then.

## Source and licence

Built on [`@jamesguooo/dsh-raccoon-connect`](https://www.npmjs.com/package/@jamesguooo/dsh-raccoon-connect) (MIT):

- Fixed a bug where the upstream `cordis.patch.yml` inserted an unscoped bundle name, so the DSH loader could not resolve the package and the plugin silently never loaded
- Added the dsh-go native interface: capsule, status strip, sign-in panel, credits and reward

Both the original project and these changes are MIT licensed.
