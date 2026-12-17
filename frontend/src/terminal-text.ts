// Keep only text, progress updates and SGR styling. Never forward device
// queries, clipboard, hyperlinks, title changes or other terminal commands.
const sequences = /(?:\x1b[\]P^_X]|[\x90\x98\x9d-\x9f])[\s\S]*?(?:\x07|\x1b\\|\x9c|$)|(?:\x1b\[|\x9b)[0-?]*[ -/]*(?:[@-~]|$)|\x1b[ -/]*[0-~]?|[\x00-\x07\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;
export function terminalText(value: string, styled = false) {
  const display = value.replace(sequences, part =>
    styled && /^\x1b\[[0-9;:]{0,64}m$/.test(part) ? part : ''
  );
  return styled ? display : display.replace(/\x08/g, '');
}
