# idea-links

Open local files from chat. Every mention of a local file renders as:

    [name](https://idea.local/open?file=<absolute path>[&line=<n>])

Clicking the link opens the file in the IDE (the app that registers the
`idea` scheme — Android Studio on this machine). No browser window, tab, or
dialog appears.

## How it works

- The client half installs a capture-phase click listener on `document`,
  which runs before the GUI's own link handling. Clicks on `idea.local/open`
  links are cancelled and turned into a same-origin fetch to the host route.
- The host route (`GET /idea-links/open?file=<abs>[&line=<n>]`) runs
  `open idea://open?file=…`; LaunchServices routes the scheme to the IDE,
  so no browser protocol dialog is involved.
- The host half injects the system-prompt section that mandates the link
  format for the model.

## Install

Folder plugin — install like the other `dshplugins` entries (link or copy).
No dependencies. Reload the GUI page after install so the client half loads.