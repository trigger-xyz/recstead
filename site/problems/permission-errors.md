---
title: getUserMedia fails with NotAllowedError, and what the other errors mean
description: Why a browser refuses the microphone, sometimes without asking. What NotAllowedError, NotFoundError and NotReadableError mean, and what to tell the user.
---

# getUserMedia fails with NotAllowedError

`getUserMedia()` rejects with an error, and its `name` says what went wrong:

| Name | What happened | What to do |
| --- | --- | --- |
| `NotAllowedError` | Somebody said no: the user, your own headers, the page around a frame, or the operating system | [Find out who](#who-said-no) |
| `NotFoundError` | There is no microphone | Ask the user to connect one |
| `NotReadableError` | There is a microphone, but it did not start. Another program may be using it | Ask the user to close that program and try again |
| `OverconstrainedError` | No microphone fits your constraints, for example an `exact` device from last time | Ask again without that constraint |
| `AbortError` | The microphone did not start for some other reason | Try again |
| `SecurityError` | Chromium says this in a [sandboxed frame](#the-page-is-in-a-frame) | Allow it in the frame |
| `TypeError` | You asked for neither `audio` nor `video`, or `navigator.mediaDevices` is [undefined](no-media-devices.md) | Correct the call |

## Who said no

In Chromium the message tells you more than the name:

| Message in Chromium | Who said no |
| --- | --- |
| `Permission denied` | The user, now or on an earlier visit. It can also be [a header](#a-header-forbids-it) or [a frame](#the-page-is-in-a-frame) |
| `Permission dismissed` | The user closed the question without answering |
| `Permission denied by system` | [The operating system](#the-operating-system-forbids-it) does not let the browser use the microphone |

Firefox and WebKit have one message for all of these: "The request is not allowed by the user agent or the platform in the current context". WebKit adds "possibly because the user denied permission", also when nobody was asked.

If the browser never asked, the reason is one of these four.

### The user said no before

The browser remembers that answer, and a page cannot make it ask again. The request fails at once. Chrome also stops asking for a week after the user has closed the question three times, or ignored it four times.

All you can do is explain. In Chrome and Firefox the setting is behind an icon next to the address, in Safari under [Website Settings](https://support.apple.com/guide/safari/customize-settings-per-website-ibrw7f78f7fe/mac).

### A header forbids it

This header turns the microphone off for your own pages. It is part of many lists of security headers, and of [the example in the documentation of Next.js](https://nextjs.org/docs/app/api-reference/config/next-config-js/headers):

```text
Permissions-Policy: camera=(), microphone=(), geolocation=()
```

Chrome obeys it. Firefox 159 and WebKit 27.2 ignore it, so the same page works there. In Chrome the request fails without a question, even if the user has allowed the microphone, and the console says why:

```text
Permissions policy violation: microphone is not allowed in this document.
```

Allow it for your own pages:

```text
Permissions-Policy: camera=(), microphone=(self), geolocation=()
```

### The page is in a frame

A page from another origin gets the microphone only if the page around it agrees. Frames inside frames need this at every level:

```html
<iframe src="https://recorder.example/" allow="microphone"></iframe>
```

- With `sandbox`, the frame also needs `allow-scripts` and `allow-same-origin`.
- If the outer page sends the header above, it has to name the inner one too: `microphone=(self "https://recorder.example")`. The quotes are part of it.

### The operating system forbids it

If the microphone is off in the system's settings, no site can record, whatever the user answers. Both have it under "Privacy & security", "Microphone":

- **macOS** has a switch for each program. The one of the browser has to be on.
- **Windows** has one for all programs that do not come from its store, such as Chrome and Firefox. In Windows 11 it is called "Let desktop apps access your microphone". It has none for [a single one of them](https://support.microsoft.com/en-us/windows/privacy/windows-camera-microphone-and-privacy).

## Look before you ask

All three engines tell you whether they would ask:

```ts
const { state } = await navigator.permissions.query({ name: 'microphone' });
```

(TypeScript before 5.8 does not know the name: write `'microphone' as PermissionName`.)

- `prompt`: the browser will ask. Call `getUserMedia()` when the user presses your record button, so that they know why.
- `granted`: it will not ask again. Recording can still fail, for example because another program uses the microphone.
- `denied`: it will not ask either, and the request fails. Show how to allow the microphone, and not a button that does nothing. A frame from another site gets this answer too if it has no `allow="microphone"`, and in Chrome so does a page with the header above. There the user cannot change it, but you can.

## One message for each case

```ts
export function explain(error: unknown): string {
  switch (error instanceof Error ? error.name : '') {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'The microphone is blocked. Allow it for this site.';
    case 'NotFoundError':
      return 'No microphone was found. Connect one.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The microphone did not start. Close other programs that use it.';
    case 'OverconstrainedError':
      return 'That microphone is not available. Choose another one.';
    default:
      return 'This page cannot record.';
  }
}
```

## With Recstead

A failed `start()` rejects with a code, and the hooks show it as `recorder.error`. The browser's own error is in `error.cause`.

| Code | From the browser |
| --- | --- |
| `PERMISSION_DENIED` | `NotAllowedError`, `SecurityError` |
| `DEVICE_NOT_FOUND` | `NotFoundError` |
| `DEVICE_UNAVAILABLE` | `NotReadableError`, `AbortError` |
| `CONSTRAINTS_UNSATISFIED` | `OverconstrainedError` |
| `INSECURE_CONTEXT`, `UNSUPPORTED_ENVIRONMENT` | `navigator.mediaDevices` or `MediaRecorder` is missing |

If the user allows the microphone after they have closed your dialog, Recstead [releases it at once](microphone-stays-on.md#permission-arrived-after-the-user-left). The [voice recorder](../components/voice-recorder.md) already has a message for each case.
