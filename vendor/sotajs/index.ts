// Public API: one canonical path.
//
// Ports are declared with `port()` inside `defineFeature`.
// Use cases consume a feature with `Feature.use()`.
// The application is composed with `defineCore(...).bind(...)`.
//
// Low-level DI primitives (`createPort`, `usePort`, `usePorts`,
// `setPortAdapter`, ...) are implementation details and are intentionally
// not exported from the package root.

export { port, resetDI } from "./di.v2";
export type { AdapterFn, Port } from "./di.v2";

export * from "./feature";
export * from "./core";

export * from "./aggregate";
export * from "./entity";
export * from "./branded-id";
export * from "./value-object";
