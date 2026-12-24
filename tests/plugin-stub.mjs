// Minimal stand-ins for @getpaseo/plugin's define* helpers.
// The server only needs the returned contract objects (name/input/output);
// validation happens in the real daemon, not here.
export function defineRpc(def) {
  return def;
}

export function defineSubscription(def) {
  return def;
}

export function defineSettings(def) {
  return def;
}
