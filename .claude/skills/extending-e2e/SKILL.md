---
name: extending-e2e
description: Run and extend the Playwright end-to-end suite — the main journey, isolated specs, fixtures, screenshots, and why retries are off. Use when a feature or fix needs e2e coverage or when running or debugging e2e locally.
---

# Extending the e2e suite

Read [End-to-end testing](../../../docs/development/e2e-testing.md) before changing tests. That guide is the source of truth for commands, suite structure, shared state, screenshots, and debugging.

Workflow:

1. Put the scenario in an isolated spec when it needs only a signed-in workspace and data it creates. Use a journey chapter only when the scenario needs state the journey built. Keep each chapter well inside its timeout, as the guide's Suite structure section says.
2. Wait for visible behavior, not fixed timing.
3. Run the focused test while iterating.
4. Finish with `just e2e`, or use `just e2e-screenshots` instead for UI changes and inspect the results. Both rebuild the e2e image; set `PLAYWRIGHT_PORT` (400 apart, e.g. 4573) when another checkout may run e2e at the same time; `just e2e-run` and `scripts/runE2e.sh` reuse the existing image, so after changing application code they test the previous build and can pass without covering the change.
