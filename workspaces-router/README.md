# WorkSpaces Router

A small macOS app that lets you stay signed in to more than one Amazon WorkSpaces
client at a time when the directories use SAML sign-in.

## The problem

The WorkSpaces client for macOS can run as several instances
(`open -n -a WorkSpaces`), one per WorkSpace. With SAML, each instance sends you
to the browser to sign in, and the browser hands the result back through a
`workspaces://` link. macOS gives that link to any one running instance, not
necessarily the one that asked for it. The wrong instance then fails the sign-in,
or drops the session it already had.

## What the router does

The router registers itself as the handler for `workspaces://` links and passes
each sign-in link to the right client:

- The sign-in link does not say which directory it belongs to, so the router
  reads each running client's log to see which one is waiting at the sign-in
  screen, and sends the link there.
- If more than one client is waiting, it asks which window the sign-in is for.
  Signing in to one window at a time avoids the question.
- Any other `workspaces://` link, such as one carrying a registration code, opens
  a new client.

## Requirements

- macOS 13 or later, Apple Silicon or Intel
- The Amazon WorkSpaces client
- Apple's command line tools, to build: `xcode-select --install`

## Install

```bash
./build.sh
~/Applications/WorkSpaces\ Router.app/Contents/MacOS/workspaces-router --install
```

`build.sh` puts the app in `~/Applications`. Build it on the Mac that will run it:
the app is not signed with a Developer ID, so a copy downloaded from elsewhere is
blocked by Gatekeeper.

The first sign-in afterwards brings up two one-time prompts: the browser asking to
open WorkSpaces Router, and macOS asking to let the router control WorkSpaces.
Allow both.

To hand `workspaces://` links back to the WorkSpaces client:

```bash
~/Applications/WorkSpaces\ Router.app/Contents/MacOS/workspaces-router --uninstall
```

## Opening several WorkSpaces

Start one client per WorkSpace, passing its registration code:

```bash
open -n -a WorkSpaces 'workspaces://@SLiad+ABC123'
open -n -a WorkSpaces 'workspaces://@SLiad+XYZ789'
```

## Naming your WorkSpaces

When the router has to ask, it shows registration codes. To show names instead,
create `~/.config/workspaces-router/labels.json`:

```json
{
  "SLiad+ABC123": "production",
  "SLiad+XYZ789": "staging"
}
```

## Troubleshooting

```bash
router=~/Applications/WorkSpaces\ Router.app/Contents/MacOS/workspaces-router
"$router" --status          # running clients and what the router sees
"$router" --dry-run '<url>' # where a link would go, without sending it
```

Each routing decision is written to `~/Library/Logs/workspaces-router.log`. The
sign-in code in the link is never logged.

The router depends on the wording of the WorkSpaces client's log, so a client
update can break it. It was written against client 5.33.
