// Orca ships typings for `orca`, `orca/host`, `orca/frame`, `orca/worker` and `orca/testing`, but
// none for Node itself. The worker, the helper tests and the panel tooling do import `node:*`, so
// this file pulls the `@types/node` package that a checkout of this repository installs, without
// pointing `tsconfig.json` at a path outside the plugin folder. Types only: nothing here ships.
/// <reference types="node" />
