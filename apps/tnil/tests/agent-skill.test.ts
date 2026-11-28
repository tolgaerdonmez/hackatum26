import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AGENT_SKILL_USAGE, SKILL_FILE, agentSkill } from '../src/commands/agent-skill.ts';
import type { Io } from '../src/contract.ts';

function fakeIo(cwd: string): Io & { out: () => string; err: () => string } {
    let out = '';
    let err = '';
    return {
        stdout: { write: (s: string) => { out += s; return true; } },
        stderr: { write: (s: string) => { err += s; return true; } },
        env: {},
        cwd,
        out: () => out,
        err: () => err,
    };
}

async function tmpRepo(t: { after(fn: () => unknown): void }): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'tnil-skill-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return dir;
}

const AGENTS = path.join('.agents', 'skills', 'tnil', 'SKILL.md');
const CLAUDE = path.join('.claude', 'skills', 'tnil', 'SKILL.md');

test('the skill file has the frontmatter an agent needs', async () => {
    const text = await readFile(SKILL_FILE, 'utf8');
    assert.match(text, /^---\nname: tnil\ndescription: .+\n---\n/);
    assert.match(text, /tnil check --json --no-preview/);
});

test('without options it prints the skill file to stdout', async () => {
    const io = fakeIo(tmpdir());
    assert.equal(await agentSkill([], io), 0);
    assert.equal(io.out(), await readFile(SKILL_FILE, 'utf8'));
    assert.equal(io.err(), '');
});

test('--help prints the usage to stdout', async () => {
    for (const flag of ['--help', '-h']) {
        const io = fakeIo(tmpdir());
        assert.equal(await agentSkill([flag], io), 0);
        assert.equal(io.out(), AGENT_SKILL_USAGE);
    }
});

test('wrong usage exits 2 and writes nothing to stdout', async (t) => {
    const dir = await tmpRepo(t);
    const cases = [
        ['--nope'],
        ['extra'],
        ['--install', '--target', 'cursor', '--dir', dir],
        ['--install', '--dir'],
        ['--dir', dir],
        ['--force'],
        ['--target', 'both'],
        ['--install', '--dir', path.join(dir, 'missing')],
    ];
    for (const argv of cases) {
        const io = fakeIo(dir);
        assert.equal(await agentSkill(argv, io), 2, argv.join(' '));
        assert.equal(io.out(), '', argv.join(' '));
        assert.match(io.err(), /^tnil agent-skill: /, argv.join(' '));
    }
    assert.deepEqual(await readdir(dir), [], 'nothing was written');
});

test('--install writes .agents/skills/tnil/SKILL.md; a second run reports it as present', async (t) => {
    const dir = await tmpRepo(t);
    const skill = await readFile(SKILL_FILE, 'utf8');

    const first = fakeIo(tmpdir());
    assert.equal(await agentSkill(['--install', '--dir', dir], first), 0);
    const file = path.join(dir, AGENTS);
    assert.equal(first.out(), file + '\n');
    assert.equal(await readFile(file, 'utf8'), skill);
    assert.deepEqual(await readdir(dir), ['.agents']);

    const second = fakeIo(tmpdir());
    assert.equal(await agentSkill(['--install', '--dir', dir], second), 0);
    assert.equal(second.out(), '');
    assert.match(second.err(), /already installed/);
});

test('--dir defaults to the current directory', async (t) => {
    const dir = await tmpRepo(t);
    const io = fakeIo(dir);
    assert.equal(await agentSkill(['--install'], io), 0);
    assert.equal(io.out(), path.join(dir, AGENTS) + '\n');
});

test('a changed file is refused without --force and overwritten with it', async (t) => {
    const dir = await tmpRepo(t);
    const skill = await readFile(SKILL_FILE, 'utf8');
    const file = path.join(dir, AGENTS);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'my own skill\n');

    const refused = fakeIo(tmpdir());
    assert.equal(await agentSkill(['--install', '--dir', dir], refused), 1);
    assert.equal(refused.out(), '');
    assert.match(refused.err(), /differs.*--force/);
    assert.equal(await readFile(file, 'utf8'), 'my own skill\n');

    const forced = fakeIo(tmpdir());
    assert.equal(await agentSkill(['--install', '--dir', dir, '--force'], forced), 0);
    assert.equal(forced.out(), file + '\n');
    assert.equal(await readFile(file, 'utf8'), skill);
});

test('--target claude writes .claude/skills/tnil/SKILL.md only', async (t) => {
    const dir = await tmpRepo(t);
    const io = fakeIo(tmpdir());
    assert.equal(await agentSkill(['--install', '--dir', dir, '--target', 'claude'], io), 0);
    assert.equal(io.out(), path.join(dir, CLAUDE) + '\n');
    assert.deepEqual(await readdir(dir), ['.claude']);
});

test('--target both writes two files when the directories are separate', async (t) => {
    const dir = await tmpRepo(t);
    const io = fakeIo(tmpdir());
    assert.equal(await agentSkill(['--install', '--dir', dir, '--target', 'both'], io), 0);
    assert.equal(io.out(), [path.join(dir, AGENTS), path.join(dir, CLAUDE)].join('\n') + '\n');
});

test('--target both with .claude/skills linked to .agents/skills writes once', async (t) => {
    const dir = await tmpRepo(t);
    await mkdir(path.join(dir, '.agents', 'skills'), { recursive: true });
    await mkdir(path.join(dir, '.claude'));
    await symlink(path.join('..', '.agents', 'skills'), path.join(dir, '.claude', 'skills'));

    const io = fakeIo(tmpdir());
    assert.equal(await agentSkill(['--install', '--dir', dir, '--target', 'both'], io), 0);
    assert.equal(io.out(), path.join(dir, AGENTS) + '\n');
    assert.equal(await readFile(path.join(dir, CLAUDE), 'utf8'), await readFile(SKILL_FILE, 'utf8'));
});

test('--target both with a dangling .claude/skills link to a not yet created .agents/skills writes once', async (t) => {
    const dir = await tmpRepo(t);
    await mkdir(path.join(dir, '.claude'));
    await symlink(path.join('..', '.agents', 'skills'), path.join(dir, '.claude', 'skills'));

    const io = fakeIo(tmpdir());
    assert.equal(await agentSkill(['--install', '--dir', dir, '--target', 'both'], io), 0);
    assert.equal(io.out(), path.join(dir, AGENTS) + '\n');
    assert.equal(await readFile(path.join(dir, CLAUDE), 'utf8'), await readFile(SKILL_FILE, 'utf8'));
});

test('--target both refuses before writing anything when one file differs', async (t) => {
    const dir = await tmpRepo(t);
    const claude = path.join(dir, CLAUDE);
    await mkdir(path.dirname(claude), { recursive: true });
    await writeFile(claude, 'other\n');

    const io = fakeIo(tmpdir());
    assert.equal(await agentSkill(['--install', '--dir', dir, '--target', 'both'], io), 1);
    assert.deepEqual(await readdir(dir), ['.claude'], '.agents was not written');
});
