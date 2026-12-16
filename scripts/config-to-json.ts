/** The shared config is a TypeScript object literal of plain data; convert it to JSON without executing it. */
export function configToJson(source: string): string {
  const literal = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "")
    .replace(/^[\s\S]*?=\s*/, "")
    .replace(/\}\s*as const[\s\S]*$/, "}")
    .replace(/([{,]\s*)([A-Za-z_]\w*)\s*:/g, '$1"$2":')
    .replace(/'([^']*)'/g, (_, s: string) => JSON.stringify(s))
    .replace(/,(\s*[}\]])/g, "$1");
  return JSON.stringify(JSON.parse(literal), null, 2);
}
