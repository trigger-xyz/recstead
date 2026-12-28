# Security policy

## Supported versions

Fixes are released for the latest version only.

## Report a vulnerability

Report it privately through GitHub: open the repository's Security tab and choose "Report a vulnerability", or go to <https://github.com/trigger-xyz/recstead/security/advisories/new>. Do not open a public issue for it.

Include the package version, the browser and operating system, the sequence of commands, and what an attacker gains. Use generated audio. Do not attach personal recordings, tokens or account identifiers.

Recstead is maintained by one person. There is no guaranteed response time.

## Scope

In scope:

- The published `recstead` package, for example a microphone left open after a session ends, a recording delivered to the wrong session, or a retained recording that outlives `cancel()`, `reset()` or `dispose()`.
- What people copy from this repository into their own: the components, the transcription routes and the voice notes app in `templates/`, for example a request that gets past its password.

Out of scope: the example applications and their local server, which are demonstrations and not hardened services, and what the browser itself does with microphone permission.
