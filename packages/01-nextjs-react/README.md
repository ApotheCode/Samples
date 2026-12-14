# @portfolio/nextjs-react

A small Next.js 16 App Router application (React 19, TypeScript, Tailwind CSS v4,
next-themes). It has four routes: a home page, `/book`, which embeds a third-party
scheduling widget, `/thank-you`, which renders optional booking details from the query
string, and the generated not-found page. All content is synthetic.

## Engineering problem

The work is to integrate a third-party, cross-origin booking widget into a server-rendered
React application, and to keep the surrounding UI correct across SSR, hydration and React
StrictMode:

- Load an external script lazily and initialise it exactly once, including when the
  script is already present.
- Trust `postMessage` events only from the widget's exact origin, and only when they have
  the expected shape.
- Run a timed redirect after a booking that navigates exactly once.
- Render untrusted query parameters on a server-rendered confirmation page.
- Keep theme switching and the scroll-aware header free of hydration mismatches, and make
  the header correct from mount or hydration without waiting for a scroll event.

## Implementation approach

| Area | Implementation |
| --- | --- |
| Widget embed | `CalendlyInlineEmbed` loads `widget.js` with `next/script` (`lazyOnload`). `initWidget` is a `useCallback` guarded by a ref; it runs from `onLoad` and from an effect that covers an already-loaded script. |
| Message handling | A window `message` listener accepts only `e.origin === 'https://calendly.com'` and data that passes the `isCalendlyScheduledEvent(data: unknown)` type guard. The sender (`e.source`) is not compared with the widget's iframe, so a message from any `https://calendly.com` window or frame is accepted. |
| Countdown and redirect | The interval applies a pure updater (`Math.max(prev - 1, 0)`). A separate effect navigates when `countdown === 0`. All navigation goes through `navigateOnce`, which clears the timer and issues at most one `router.push`. `redirectTo` and `homeHref` are props. |
| Booking URL | `/book` reads `NEXT_PUBLIC_CALENDLY_URL` (inlined at build time) and validates it with `validateBookingUrl`: https only, host exactly `calendly.com`, a non-root path, no non-default port and no non-empty username or password. The page embeds the returned normalised URL, which never carries a port or credentials. Without a valid URL the page renders a notice; there is no fallback URL. `CalendlyInlineEmbed` runs the same check on its `url` prop before it initialises the widget and passes the normalised URL on; a rejected URL leaves the region empty. The widget script, not this code, creates the iframe from that URL, and the script itself is loaded from the fixed `https://assets.calendly.com/assets/external/widget.js` (no subresource integrity hash). |
| Confirmation page | An async Server Component with `searchParams: Promise<…>`. The pure helpers in `src/lib/bookingDetails.ts` accept string values only (arrays are rejected). Values are trimmed, blank values dropped, and anything over 200 characters rejected. The email must pass a simple shape check. The start time must be an ISO 8601 date-time with an explicit `Z` or `±hh:mm` offset; it is formatted with `Intl.DateTimeFormat` in UTC (`en-US`), so the output does not depend on the host's time zone. Missing, offset-less, non-ISO or invalid values yield `null`. The page metadata sets `referrer: 'no-referrer'`, and `src/proxy.ts` sends a `Referrer-Policy: no-referrer` response header for this route. |
| Header | `Navbar` reads `window.scrollY > 20` through `useSyncExternalStore`, which subscribes to passive scroll events and uses a server snapshot of `false`. It provides a mobile menu with `aria-expanded` and `aria-controls`, and `next/link` for internal links. |
| Theming | next-themes with `attribute="class"` and `suppressHydrationWarning` on `<html>`. `ThemeToggle` renders a same-size placeholder until it has mounted. Tailwind's `dark:` variant is bound to `.dark` in `globals.css`. |
| Layout | System font stacks (no `next/font/google`), so `next build` needs no network. A focus-revealed skip link targets `<main id="main-content">`. |

## Design decisions and trade-offs

- **`useSyncExternalStore` for scroll state, not an effect.** It reads the position at
  mount and hydration without a synchronous `setState` in an effect, which
  `react-hooks/set-state-in-effect` rejects. During hydration it renders the server
  snapshot first, then the client value.
- **The ThemeToggle keeps the source's `useEffect` mount flag.** The flag carries a single,
  reasoned `eslint-disable-next-line` (M-01-01). The alternative was to rewrite a working,
  documented next-themes pattern.
- **A navigation guard ref as well as the effect.** The effect alone is correct for the
  countdown. The ref also covers a click on "View confirmation" or "Return to homepage" in
  the same window as the final tick, and a re-run of the effect if `router` or
  `redirectTo` changes identity.
- **Strict validation of the scheduled-event payload.** The guard rejects a payload that is
  not an object (and arrays). This is stricter than the source, but a future widget change
  that sends a non-object payload would stop the banner appearing.
- **Button safety tokens are merged, not replaced.** A caller's `rel="nofollow"` is kept,
  and `noopener noreferrer` is always added when the final target is `_blank` (compared
  ASCII case-insensitively, as HTML does). A caller-supplied `target` is respected.
- **Query-parameter hardening is deliberately simple.** The email check is a shape filter,
  not RFC 5322 validation. React escaping prevents injection; the length cap limits
  content spoofing.
- **Booking URL checks run on the parsed URL.** `validateBookingUrl` inspects the
  WHATWG-parsed URL, not the raw string. The parser drops a default port (`:443`,
  `:0443` or an empty `:`) and empty userinfo (`@` or `:@`), so input in those forms
  is accepted. It is not rejected, because the value passed to the embed is the
  normalised href, which has the same origin and never carries a port or credentials.
  A non-default port is rejected.
- **Start times must carry an offset.** `new Date()` reads an offset-less or non-ISO string
  in the host's local zone and accepts junk such as `"12"`, so the result would depend on
  where the server runs. Such values are dropped rather than guessed.

### Known limitations

- Changing the `url` prop after the widget has initialised does not re-initialise it,
  because the `initialized` ref is unchanged from the source.
- With the inline embed, the component navigates to `/thank-you` without query parameters,
  so the details card appears only when the scheduling service's own redirect appends
  them. The home page links to a synthetic example.
- The mobile menu has no Escape-to-close, focus trap or outside-click handling.
  `aria-controls` names an element that exists only while the menu is open.
- `ThemeToggle` switches only between light and dark; after the first click the user
  cannot return to "system".
- In client-only renders (tests), next-themes 0.4.6 triggers React's "Encountered a script
  tag" console warning. It does not occur in SSR.
- `NEXT_PUBLIC_CALENDLY_URL` is read at build time; changing it requires a rebuild.
- **Booking details in the URL.** `/thank-you` reads `invitee_full_name`,
  `invitee_email`, `event_type_name`, `event_start_time` and `location` from its query
  string and renders them: the first word of the name in the heading, the email in the
  sub-heading, and the full values in the summary. This code never writes them into a URL:
  the embed navigates to `/thank-you` with no query string, and the home page links to a
  synthetic example. They appear only when a scheduling service's redirect is configured to
  append them. A URL that carries them is kept in browser history and bookmarks, is
  recorded in the access logs of every server, proxy or CDN that handles the request, and
  is readable by any script on the page (this demo loads no third-party script there; the
  source's analytics script was removed). `src/proxy.ts` sends a
  `Referrer-Policy: no-referrer` response header for `/thank-you`, so browsers do not send
  the page URL in the `Referer` header of the requests the document starts, including its
  first stylesheet and script requests. The page also sets
  `<meta name="referrer" content="no-referrer">`, but only as a fallback: Next.js renders
  that tag after the stylesheet and script tags in `<head>`, and a meta referrer applies
  only to requests started after the browser parses it, so on its own it would leave those
  same-origin asset requests (and any CDN serving `/_next/static`) with the full URL,
  query string included. The header is set by the proxy, so it is absent wherever the
  proxy does not run, for example if the pages were exported as static files. Under the
  browser default (`strict-origin-when-cross-origin`) the query string was already
  withheld from other origins; the policy matters mainly for same-origin requests and for
  browsers or settings with a looser policy. When `/thank-you` is reached by client-side
  navigation, the response header does not apply (the document is the earlier page) and
  only the meta tag is added; the embed's own navigation carries no query string. After a
  client-side navigation away from the page the meta policy can stay in force for the rest
  of the document, because the HTML standard does not restore a referrer policy when its
  `meta` element is removed. The query string is not authenticated: anyone can build a URL
  that shows arbitrary text on the page, limited by the length cap and React's escaping.
  Keeping the details out of the URL would need a server-side lookup of the booking, which
  this demo does not have.

## Correctness and reliability mechanisms

Four defects in the extracted source were fixed in this copy. Each has a regression test,
and each test was confirmed to fail when the original logic was restored in the portfolio
copy:

| Defect | Original behaviour | Fix | Regression test |
| --- | --- | --- | --- |
| P01-D01 | `router.push` ran inside the `setCountdown` updater, so StrictMode navigated twice. | Pure updater, effect-driven navigation, and a once-only guard. | `test/CalendlyInlineEmbed.test.tsx` "navigates exactly once under StrictMode" |
| P01-D02 | The header ignored a scroll position that already existed at mount. | `useSyncExternalStore` | `test/Navbar.test.tsx` "reads the current scroll position on mount" |
| P01-D03 | A caller's `rel` replaced `noopener noreferrer` on external links, because the caller's props were spread after the computed `target` and `rel`. | Merge the `rel` tokens whenever the final target is `_blank` (matched case-insensitively); spread props first. | `test/Button.test.tsx` "keeps noopener noreferrer when the caller supplies rel…" |
| P01-D04 | Impossible calendar dates in the start-time parameter (for example 30 February) were rolled over by the Date parser, so the page showed a different date. | Check the date and time fields directly before formatting; reject impossible values. | `test/bookingDetails.test.ts` "rejects the impossible calendar time …" |

Other tests cover these areas:

- Wrong-origin and malformed messages are ignored.
- The countdown runs with fake timers, and its interval is cleared.
- Widget initialisation happens once, including under StrictMode.
- SSR output of the theme toggle's mount guard, hydration with no recoverable error or
  console error, and theme toggling.
- The mobile menu's ARIA state, and removal of the scroll listener.
- Booking URL validation, in `validateBookingUrl` and again in the embed, which does not
  initialise the widget for a rejected URL. The tests for a default port and empty
  userinfo pin existing behaviour (the input is accepted and the returned URL has no port
  or credentials); they are not regression tests.
- The query-parameter helpers.
- The `/book` notice and embed branches, and the rendering and `no-referrer` metadata of
  the async `/thank-you` page.
- The proxy's `Referrer-Policy: no-referrer` header and its `/thank-you` matcher.

All tests are in-process and use jsdom. `next/navigation` and `next/script` are mocked,
and the tests make no network calls.

## Provenance

Origin: `company-website`, ApotheCode's production company website. `provenance.json`
records each file's classification and origin, every modification (M-01-01 to M-01-30), the
defects and the excluded material; the exact source references are retained privately by the
owner. The source had no tests; every test here is new.

| File | Classification | Origin |
| --- | --- | --- |
| `src/lib/utils.ts` | extracted-verbatim | `company-website` |
| `src/components/ui/Container.tsx` | extracted-verbatim | `company-website` |
| `src/components/ui/SectionHeading.tsx` | extracted-verbatim | `company-website` |
| `src/components/layout/ThemeProvider.tsx` | extracted-verbatim | `company-website` |
| `next.config.ts` | extracted-verbatim | create-next-app template (MIT, Vercel, Inc.), via the `company-website` source |
| `postcss.config.mjs` | extracted-verbatim | create-next-app template (MIT, Vercel, Inc.), via the `company-website` source |
| `eslint.config.mjs` | extracted-verbatim | create-next-app template (MIT, Vercel, Inc.), via the `company-website` source |
| `src/components/layout/ThemeToggle.tsx` | sanitised-adaptation | `company-website`; icon geometry from Feather Icons (MIT) |
| `src/components/ui/Button.tsx` | sanitised-adaptation | `company-website` |
| `src/components/layout/Navbar.tsx` | sanitised-adaptation | `company-website` |
| `src/components/ui/CalendlyInlineEmbed.tsx` | sanitised-adaptation | `company-website` |
| `src/app/layout.tsx` | sanitised-adaptation | `company-website` |
| `src/app/book/page.tsx` | sanitised-adaptation | `company-website` |
| `src/app/thank-you/page.tsx` | sanitised-adaptation | `company-website` |
| `src/lib/bookingDetails.ts` | sanitised-adaptation | `company-website` (helpers taken from the confirmation page) |
| `src/app/globals.css` | sanitised-adaptation | `company-website` |
| `tsconfig.json` | sanitised-adaptation | create-next-app template (MIT, Vercel, Inc.), via the `company-website` source |
| `src/app/page.tsx` | new | — |
| `src/content/demo.ts` | new | — |
| `src/lib/bookingUrl.ts` | new | — |
| `src/proxy.ts` | new | — |
| `vitest.config.ts`, `test/setup.ts` | new | — |
| `test/*.test.ts(x)` (8 files) | new | — |
| `package.json`, `.env.example`, `README.md`, `THIRD_PARTY_NOTICES.md` | new | — |

Third-party material:

- `eslint.config.mjs`, `next.config.ts` and `postcss.config.mjs` come from the
  create-next-app template (MIT, copyright Vercel, Inc.) and were committed to the source unchanged. They are kept byte-identical, so their attribution is in
  `THIRD_PARTY_NOTICES.md`, which reproduces the full licence text, and in the table
  above rather than in an inline comment. `tsconfig.json` started from the same template
  and carries an inline attribution comment.
- The sun and moon SVG geometry in `ThemeToggle.tsx` is from Feather Icons (MIT). The file
  carries an inline attribution comment, and `THIRD_PARTY_NOTICES.md` reproduces the
  licence.

## Build and test

Dependencies are installed once at the workspace root. From this directory:

```sh
npx tsc --noEmit -p tsconfig.json   # type-check (includes tests)
npx eslint .                        # eslint-config-next core-web-vitals + typescript
npx vitest run                      # unit and component tests (jsdom)
npx next build                      # production build; no network needed
```

To see the widget, copy `.env.example` to `.env.local`, set `NEXT_PUBLIC_CALENDLY_URL` to
your own `https://calendly.com/...` event URL, then run `npx next dev`. Without that
variable, `/book` shows a configuration notice.
