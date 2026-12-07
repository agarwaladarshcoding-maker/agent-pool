import { stripAnsi } from '../strip-ansi';

export type StreamFormat = 'agy-stream' | 'claude-stream' | 'tty';

function toTerminalNewlines(text: string): string {
  return text.replace(/\r?\n/g, '\r\n');
}

function summarizeParams(params: unknown): string {
  if (!params || typeof params !== 'object') return '';
  const obj = params as Record<string, unknown>;
  const keys = ['Path', 'file_path', 'path', 'CommandLine', 'command', 'query', 'Query', 'Pattern'];
  for (const k of keys) {
    const val = obj[k];
    if (typeof val === 'string' && val.trim()) {
      const s = val.trim();
      return s.length > 72 ? `${s.slice(0, 69)}...` : s;
    }
  }
  const firstKey = Object.keys(obj)[0];
  if (!firstKey) return '';
  const raw = JSON.stringify(obj[firstKey]);
  if (!raw) return '';
  return raw.length > 60 ? `${firstKey}=${raw.slice(0, 57)}...` : `${firstKey}=${raw}`;
}

export class WorkerStreamAdapter {
  private readonly format: StreamFormat;
  private lineBuf = '';
  private streamedText = '';
  private finalResult: string | null = null;
  private startedResponse = false;

  // agy step deduplication
  private readonly activeToolsSeen = new Set<number>();
  private readonly doneToolsSeen = new Set<number>();

  // claude block tracking
  private currentBlockType: 'thinking' | 'tool_use' | 'text' | null = null;
  private currentToolInput = '';

  constructor(format: StreamFormat) {
    this.format = format;
  }

  public feed(chunk: string): string {
    if (this.format === 'tty') {
      return chunk;
    }

    this.lineBuf += chunk;
    let output = '';

    while (true) {
      const nl = this.lineBuf.indexOf('\n');
      if (nl === -1) break;
      const rawLine = this.lineBuf.slice(0, nl).replace(/\r$/, '');
      this.lineBuf = this.lineBuf.slice(nl + 1);
      output += this.handleLine(rawLine);
    }

    return output;
  }

  public flush(): string {
    if (this.format === 'tty' || !this.lineBuf.trim()) {
      return '';
    }
    const line = this.lineBuf.replace(/\r$/, '');
    this.lineBuf = '';
    return this.handleLine(line);
  }

  public getFinalOutput(rawFallback: string): string {
    const candidate = this.finalResult ?? this.streamedText;
    const cleaned = candidate.trim();
    if (cleaned) {
      return cleaned;
    }
    return stripAnsi(rawFallback);
  }

  private handleLine(rawLine: string): string {
    const trimmed = stripAnsi(rawLine).trim();
    if (!trimmed) return '';
    if (!trimmed.startsWith('{')) {
      return toTerminalNewlines(rawLine) + '\r\n';
    }

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return toTerminalNewlines(rawLine) + '\r\n';
    }

    if (this.format === 'agy-stream') {
      return this.formatAgyEvent(obj);
    }
    if (this.format === 'claude-stream') {
      return this.formatClaudeEvent(obj);
    }
    return '';
  }

  private formatAgyEvent(obj: Record<string, unknown>): string {
    const ev = obj.event;

    if (ev === 'init') {
      const init = (obj.init ?? {}) as Record<string, unknown>;
      const cwd = typeof init.cwd === 'string' ? init.cwd : '';
      return `\x1b[38;5;141m● Antigravity CLI\x1b[0m${cwd ? ` \x1b[90m· ${cwd}\x1b[0m` : ''}\r\n`;
    }

    if (ev === 'step_update') {
      const step = (obj.step_update ?? {}) as Record<string, unknown>;
      const idx = typeof step.step_index === 'number' ? step.step_index : -1;
      const state = typeof step.state === 'string' ? step.state : '';
      const stepType = typeof step.step_type === 'string' ? step.step_type : '';

      if (stepType === 'user_input' && state === 'DONE') {
        return `\x1b[90m› Running task...\x1b[0m\r\n`;
      }

      if (stepType === 'tool') {
        const toolName =
          typeof step.tool_name === 'string'
            ? step.tool_name
            : typeof (step.tool_info as Record<string, unknown> | undefined)?.name === 'string'
              ? String((step.tool_info as Record<string, unknown>).name)
              : 'tool';
        const params = (step.tool_info as Record<string, unknown> | undefined)?.parameters;

        if (state === 'ACTIVE' && !this.activeToolsSeen.has(idx)) {
          this.activeToolsSeen.add(idx);
          const summary = summarizeParams(params);
          return `\r\n\x1b[36m▸ ${toolName}\x1b[0m${summary ? ` \x1b[90m${summary}\x1b[0m` : ''}\r\n`;
        }
        if (state === 'DONE' && !this.doneToolsSeen.has(idx)) {
          this.doneToolsSeen.add(idx);
          const dur =
            typeof step.duration_seconds === 'number'
              ? ` (${step.duration_seconds.toFixed(2)}s)`
              : '';
          return `\x1b[32m✓ ${toolName}\x1b[0m\x1b[90m${dur}\x1b[0m\r\n`;
        }
        return '';
      }

      if (stepType === 'thought' || stepType === 'thinking') {
        const thought =
          typeof step.thought_delta === 'string'
            ? step.thought_delta
            : typeof step.text_delta === 'string'
              ? step.text_delta
              : '';
        if (thought) {
          return `\x1b[90m${toTerminalNewlines(thought)}\x1b[0m`;
        }
        return '';
      }

      if (stepType === 'agent_response') {
        let out = '';
        if (typeof step.thought_delta === 'string' && step.thought_delta) {
          out += `\x1b[90m${toTerminalNewlines(step.thought_delta)}\x1b[0m`;
        }
        if (typeof step.text_delta === 'string' && step.text_delta) {
          if (!this.startedResponse) {
            this.startedResponse = true;
            out += '\r\n';
          }
          this.streamedText += step.text_delta;
          out += toTerminalNewlines(step.text_delta);
        }
        return out;
      }

      return '';
    }

    if (ev === 'result') {
      const res = (obj.result ?? {}) as Record<string, unknown>;
      const response = typeof res.response === 'string' ? res.response : '';
      if (response) {
        this.finalResult = response;
        if (!this.streamedText.trim()) {
          return `\r\n${toTerminalNewlines(response)}\r\n`;
        }
      }
      if (typeof res.error === 'string' && res.error) {
        return `\r\n\x1b[31mError: ${toTerminalNewlines(res.error)}\x1b[0m\r\n`;
      }
      return '\r\n';
    }

    return '';
  }

  private formatClaudeEvent(obj: Record<string, unknown>): string {
    const type = obj.type;

    if (type === 'system' && obj.subtype === 'init') {
      const cwd = typeof obj.cwd === 'string' ? obj.cwd : '';
      return `\x1b[38;5;141m● Claude Code\x1b[0m${cwd ? ` \x1b[90m· ${cwd}\x1b[0m` : ''}\r\n`;
    }

    if (type === 'stream_event') {
      const ev = (obj.event ?? {}) as Record<string, unknown>;
      const evType = ev.type;

      if (evType === 'content_block_start') {
        const block = (ev.content_block ?? {}) as Record<string, unknown>;
        if (block.type === 'thinking') {
          this.currentBlockType = 'thinking';
          return `\r\n\x1b[90m◆ Thinking...\x1b[0m\r\n`;
        }
        if (block.type === 'tool_use') {
          this.currentBlockType = 'tool_use';
          this.currentToolInput = '';
          const name = typeof block.name === 'string' ? block.name : 'tool';
          return `\r\n\x1b[36m▸ ${name}\x1b[0m`;
        }
        if (block.type === 'text') {
          this.currentBlockType = 'text';
          if (!this.startedResponse) {
            this.startedResponse = true;
            return '\r\n';
          }
          return '';
        }
      }

      if (evType === 'content_block_delta') {
        const delta = (ev.delta ?? {}) as Record<string, unknown>;
        if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          return `\x1b[90m${toTerminalNewlines(delta.thinking)}\x1b[0m`;
        }
        if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          this.currentToolInput += delta.partial_json;
          return '';
        }
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          this.streamedText += delta.text;
          return toTerminalNewlines(delta.text);
        }
      }

      if (evType === 'content_block_stop') {
        if (this.currentBlockType === 'tool_use') {
          let summary = '';
          try {
            if (this.currentToolInput.trim()) {
              summary = summarizeParams(JSON.parse(this.currentToolInput));
            }
          } catch {
            summary = '';
          }
          this.currentBlockType = null;
          this.currentToolInput = '';
          return `${summary ? ` \x1b[90m${summary}\x1b[0m` : ''}\r\n`;
        }
        if (this.currentBlockType === 'thinking') {
          this.currentBlockType = null;
          return '\r\n';
        }
        this.currentBlockType = null;
        return '';
      }

      return '';
    }

    if (type === 'user') {
      const msg = (obj.message ?? {}) as Record<string, unknown>;
      if (Array.isArray(msg.content) && msg.content.some((c) => (c as Record<string, unknown>)?.type === 'tool_result')) {
        return `\x1b[32m✓ Tool result\x1b[0m\r\n`;
      }
      return '';
    }

    if (type === 'result') {
      const resultText = typeof obj.result === 'string' ? obj.result : '';
      if (resultText) {
        this.finalResult = resultText;
        if (!this.streamedText.trim()) {
          return `\r\n${toTerminalNewlines(resultText)}\r\n`;
        }
      }
      return '\r\n';
    }

    return '';
  }
}
