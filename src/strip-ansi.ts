export function stripAnsi(input: string): string {
  // Remove OSC sequences (e.g. terminal title changes, hyperlinks)
  let out = input.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
  // Remove DCS / APC / PM / SOS sequences
  out = out.replace(/\x1b[P_^X][^\x1b]*\x1b\\/g, '');
  // Remove CSI sequences (colors, cursor movement, DEC private modes like ?25h)
  out = out.replace(/[\x1b\x9b]\[[0-?]*[ -/]*[@-~]/g, '');
  // Remove remaining 2-byte ESC sequences
  out = out.replace(/\x1b[@-Z\\-_]/g, '');
  // Normalize CRLF -> LF and drop stray CRs
  out = out.replace(/\r\n/g, '\n').replace(/\r/g, '');
  return out.trim();
}
