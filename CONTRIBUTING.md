# Contributing

Use Node.js 24. Install with `npm ci --ignore-scripts`. Run `npm run test:host` for a quick check, or install the Playwright Chromium build and run `npm test` for the browser suite. See [development instructions](README.en.md#development).

Use disposable fixtures and a separate test profile. Include an authorization or revocation test when changing a capability. Avoid logging requests or page data. Test cancellation without retrying an action that might already have succeeded.

Keep changes focused. Explain the problem, expected behavior and tests in your pull request. Contributions are licensed under this project's MIT license. Use [private security reporting](SECURITY.md) for sensitive issues.
