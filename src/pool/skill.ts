import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * The pool-dispatch skill: shipped in skills/, installed once into each CLI's own skills
 * folder so orchestrators load it like any other skill, instead of Agent Pool pasting it
 * into every session. Only files Agent Pool wrote (they carry MARKER) are ever updated.
 */

export const SKILL_NAME = 'pool-dispatch';
const MARKER = 'managed-by: agent-pool';

/** Where the bundled copy lives (out/pool/ -> ../../skills). */
export const bundledSkillPath = () => path.join(__dirname, '..', '..', 'skills', SKILL_NAME, 'SKILL.md');

/**
 * Skills folders, with the config folder that must exist for each:
 * Claude Code; Antigravity's global config; the shared ~/.agents folder that
 * Muse, Cline and OpenCode read (and that we create if missing).
 */
export function skillTargets(home = os.homedir()): { dir: string; requires?: string; for: string }[] {
  return [
    { dir: path.join(home, '.claude', 'skills'), requires: path.join(home, '.claude'), for: 'Claude Code' },
    { dir: path.join(home, '.gemini', 'config', 'skills'), requires: path.join(home, '.gemini', 'config'), for: 'Antigravity' },
    { dir: path.join(home, '.agents', 'skills'), for: 'Muse, Cline, OpenCode' },
  ];
}

export type InstallResult = 'installed' | 'updated' | 'current' | 'kept' | 'skipped' | 'failed';

/** Installs or updates the skill everywhere it belongs. Never throws. */
export function installSkill(home = os.homedir(), source = bundledSkillPath()): { file: string; for: string; result: InstallResult }[] {
  let text: string;
  try {
    text = fs.readFileSync(source, 'utf8');
  } catch {
    return [];
  }
  return skillTargets(home).map((t) => {
    const file = path.join(t.dir, SKILL_NAME, 'SKILL.md');
    try {
      if (t.requires && !fs.existsSync(t.requires)) return { file, for: t.for, result: 'skipped' as const };
      let current: string | undefined;
      try {
        current = fs.readFileSync(file, 'utf8');
      } catch {
        current = undefined;
      }
      if (current === text) return { file, for: t.for, result: 'current' as const };
      // Someone else's skill with this name, or one the user edited and unmarked: leave it.
      if (current !== undefined && !current.includes(MARKER)) return { file, for: t.for, result: 'kept' as const };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return { file, for: t.for, result: current === undefined ? ('installed' as const) : ('updated' as const) };
    } catch {
      return { file, for: t.for, result: 'failed' as const };
    }
  });
}

/** The skill's body without frontmatter, for `pool skill` (CLIs that lack the installed copy). */
let body: string | undefined;
export function skillBody(): string {
  if (body === undefined) {
    try {
      body = fs.readFileSync(bundledSkillPath(), 'utf8').replace(/^---[\s\S]*?---\s*/, '').trim();
    } catch {
      body = 'Pick the smallest model that fits the task, free before paid. Run `pool models` to see the pool.';
    }
  }
  return body;
}
