// `tnil agent-skill`: print the SKILL.md that teaches a coding agent to use tnil, or install it into a repository.

import { lstat, mkdir, readFile, readlink, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { Io } from '../contract.ts';

/** The skill text, read at run time so it can be reviewed like any other file. */
export const SKILL_FILE = path.resolve(import.meta.dirname, '..', '..', 'skill', 'SKILL.md');

export const AGENT_SKILL_USAGE = `Usage: tnil agent-skill [--install [--dir <path>] [--target <agents|claude|both>] [--force]]

Print the SKILL.md that teaches a coding agent to use tnil, or install it into a repository.

  (no option)        print the SKILL.md to stdout
  --install          write the skill into a repository instead of printing it
  --dir <path>       repository to install into (default: .)
  --target <t>       agents: <dir>/.agents/skills/tnil/SKILL.md (default)
                     claude: <dir>/.claude/skills/tnil/SKILL.md
                     both:   both of them, written once when they are the same directory
  --force            overwrite an existing SKILL.md that differs
  -h, --help         show this usage

--install prints the written paths to stdout, one per line.
Exit codes: 0 done (also when the skill was already installed), 1 an existing file differs or writing failed, 2 wrong usage.
`;

const TARGETS = {
    agents: ['.agents'],
    claude: ['.claude'],
    both: ['.agents', '.claude'],
} as const;

type TargetName = keyof typeof TARGETS;

export async function agentSkill(argv: string[], io: Io): Promise<number> {
    let values: { install?: boolean; dir?: string; target?: string; force?: boolean; help?: boolean };
    try {
        ({ values } = parseArgs({
            args: argv,
            strict: true,
            allowPositionals: false,
            options: {
                install: { type: 'boolean' },
                dir: { type: 'string' },
                target: { type: 'string' },
                force: { type: 'boolean' },
                help: { type: 'boolean', short: 'h' },
            },
        }));
    } catch (e) {
        return usageError(io, (e as Error).message);
    }
    if (values.help) {
        io.stdout.write(AGENT_SKILL_USAGE);
        return 0;
    }
    if (!values.install) {
        const given = (['dir', 'target', 'force'] as const).filter((k) => values[k] !== undefined);
        if (given.length) return usageError(io, `${given.map((k) => '--' + k).join(', ')} only work together with --install`);
    }
    const target = values.target ?? 'agents';
    if (!Object.hasOwn(TARGETS, target)) return usageError(io, `--target must be agents, claude or both, not '${target}'`);

    let text: string;
    try {
        text = await readFile(SKILL_FILE, 'utf8');
    } catch (e) {
        io.stderr.write(`tnil: cannot read the skill text ${SKILL_FILE}: ${(e as Error).message}\n`);
        return 1;
    }
    if (!values.install) {
        io.stdout.write(text);
        return 0;
    }

    const dir = path.resolve(io.cwd, values.dir ?? '.');
    if (!(await isDirectory(dir))) return usageError(io, `directory not found: ${dir}`);
    return install(text, dir, target as TargetName, values.force === true, io);
}

interface Planned { file: string; physical: string; state: 'missing' | 'same' | 'differs' }

async function install(text: string, dir: string, target: TargetName, force: boolean, io: Io): Promise<number> {
    // Plan everything before writing anything, so a refused file leaves the other target untouched.
    const planned: Planned[] = [];
    const seen = new Set<string>();
    for (const base of TARGETS[target]) {
        const file = path.join(dir, base, 'skills', 'tnil', 'SKILL.md');
        const physical = await physicalPath(file);
        if (seen.has(physical)) continue; // .claude/skills linked to .agents/skills: write once
        seen.add(physical);
        let existing: string | null = null;
        try {
            existing = await readFile(file, 'utf8');
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
                io.stderr.write(`tnil: cannot read ${file}: ${(e as Error).message}\n`);
                return 1;
            }
        }
        planned.push({ file, physical, state: existing === null ? 'missing' : existing === text ? 'same' : 'differs' });
    }

    const refused = planned.filter((p) => p.state === 'differs');
    if (refused.length && !force) {
        for (const p of refused) io.stderr.write(`tnil: ${p.file} exists and differs from the tnil skill; pass --force to overwrite it\n`);
        return 1;
    }
    for (const p of planned) {
        if (p.state === 'same') {
            io.stderr.write(`tnil: ${p.file} is already installed\n`);
            continue;
        }
        try {
            await mkdir(path.dirname(p.file), { recursive: true });
            await writeFile(p.file, text);
        } catch (e) {
            io.stderr.write(`tnil: cannot write ${p.file}: ${(e as Error).message}\n`);
            return 1;
        }
        io.stdout.write(p.file + '\n');
    }
    return 0;
}

/**
 * The path with every symlink in it resolved, also when its last parts do not exist yet
 * (a `.claude/skills` link to `.agents/skills` before `.agents/skills/tnil` was created).
 */
async function physicalPath(p: string, depth = 0): Promise<string> {
    try {
        return await realpath(p);
    } catch {
        // resolve the parent instead
    }
    const parent = path.dirname(p);
    if (parent === p || depth > 40) return p;
    const joined = path.join(await physicalPath(parent, depth + 1), path.basename(p));
    try {
        if ((await lstat(joined)).isSymbolicLink()) {
            return physicalPath(path.resolve(path.dirname(joined), await readlink(joined)), depth + 1);
        }
    } catch {
        // does not exist yet
    }
    return joined;
}

async function isDirectory(p: string): Promise<boolean> {
    try {
        return (await stat(p)).isDirectory();
    } catch {
        return false;
    }
}

function usageError(io: Io, message: string): number {
    io.stderr.write(`tnil agent-skill: ${message}\n\n${AGENT_SKILL_USAGE}`);
    return 2;
}
