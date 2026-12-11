# Third-party notices

## Feather Icons (sun and moon icon geometry)

`src/components/layout/ThemeToggle.tsx` renders inline SVGs whose geometry matches the
`sun` and `moon` icons from Feather Icons (https://github.com/feathericons/feather).
The file carries an inline attribution comment. Feather Icons is distributed under the
MIT License:

```
The MIT License (MIT)

Copyright (c) 2013-2023 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## create-next-app template (configuration files)

`eslint.config.mjs`, `next.config.ts` and `postcss.config.mjs` (extracted verbatim, so they
carry no inline attribution comment), and the starting point of `tsconfig.json` (adapted;
it carries an inline attribution comment), originate from the create-next-app template
that ships with Next.js (https://github.com/vercel/next.js). Next.js, including that
template, is distributed under the MIT License. The text below is copied from
`node_modules/next/license.md` (Next.js 16.5.1):

```
The MIT License (MIT)

Copyright (c) 2025 Vercel, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Runtime-loaded third-party script

When `NEXT_PUBLIC_CALENDLY_URL` is configured, the `/book` page loads Calendly's
`widget.js` from `assets.calendly.com` in the browser at run time. That script is not
vendored or redistributed by this package, and its use is subject to Calendly's terms.

## npm dependencies

The npm dependencies (Next.js, React, next-themes, Tailwind CSS, Vitest, Testing Library
and others) are installed at the workspace root and are not redistributed by this
package. Each is licensed under its own terms, as stated in its package metadata.
