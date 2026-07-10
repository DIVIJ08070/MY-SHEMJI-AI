// Momo content-script entry (injected into the top frame of http/https pages).
// Gates on stored state (global on/off + per-site allow/block + privacy mode); if enabled it
// mounts the closed Shadow-DOM overlay + mascot engine, otherwise it mounts nothing and
// self-removes its listeners.
//
// Foundation stub (T2): keeps the content bundle building. Overlay host + engine land in T6;
// picker/throw in T7; AI UI in T8; onboarding/a11y in T10.
export {};
