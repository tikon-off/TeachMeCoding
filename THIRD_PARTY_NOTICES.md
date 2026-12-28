# Third-party notices

This file lists third-party source code that is copied into this repository (vendored) and adapted. Dependencies installed from npm keep their own licenses in their packages.

## shadcn/ui

- **Where:** `apps/web/src/components/ui/`
- **Source:** https://ui.shadcn.com ([shadcn-ui/ui](https://github.com/shadcn-ui/ui))
- **License:** MIT

The components were added with the shadcn CLI and then adapted to this project.

```text
MIT License

Copyright (c) 2023 shadcn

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

The license text above is the one shipped with the `shadcn` package (version 4.19.0) installed from npm.

## AI Elements

- **Where:** `apps/web/src/components/ai-elements/`
- **Source:** https://elements.ai-sdk.dev (registry: https://elements.ai-sdk.dev/api/registry/{name}.json)
- **License:** Apache-2.0
- **Copyright:** Copyright 2023 Vercel, Inc.

The components were installed with the shadcn CLI from the AI Elements registry and then adapted to this project. The source files carry no license header. The license is stated in the `ai-elements` npm package metadata and in the `LICENSE` file of https://github.com/vercel/ai-elements, which carries the notice "Copyright 2023 Vercel, Inc." and the Apache License, Version 2.0 boilerplate. That repository has no `NOTICE` file. The full Apache License 2.0 text is in this repository's `LICENSE`.
