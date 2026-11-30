/** `--email someone@example.com` → "someone@example.com" */
export const argValue = (argv: string[], name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
};

export const isMain = (file: string) => (process.argv[1] ?? "").replace(/\\/g, "/").endsWith(file);
