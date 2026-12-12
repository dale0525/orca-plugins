// Orca ships typings for `orca`, `orca/host`, `orca/frame`, `orca/worker` and `orca/testing`, but
// none for Node itself. The worker and these tests do import `node:*`, and `.orca/types/tsconfig.json`
// restricts `types`, so this reference is what pulls a checkout's `@types/node` in. Types only.
/// <reference types="node" />
