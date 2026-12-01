// Lets a script outside Next.js import modules marked `import "server-only"` (the package throws everywhere except
// under Next's react-server condition, and that condition breaks next/navigation, which the auth session module loads).
const Module = require("node:module");
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "server-only") return {};
  return load.call(this, request, ...rest);
};
