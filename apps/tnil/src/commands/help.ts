/**
 * Usage texts of tnil and its commands. `tnil help [command]`, `tnil --help` and `<command> --help` print them to
 * stdout; usage errors print them to stderr.
 */

export const USAGE = `usage: tnil <command> [options]

  check [directory]   analyse a repository and print what to fix first
  agent-skill         print or install the SKILL.md that teaches a coding agent to use tnil
  help [command]      show usage

  -h, --help          usage of tnil, or of the command it follows
  -V, --version       version of tnil

Run 'tnil help <command>' for the options of a command.
`;

export const CHECK_USAGE = `usage: tnil check [directory] [options]

Analyses the git checkout that holds [directory] (default: the current directory) with the team's one-command
analysis (apps/pipeline: depgraph, and arch-agent's rule checks when the repository has a rule registry) and prints
the head of depgraph's "Fix first" list: the recommendations scoring --min-score or more, in rank order.
A subdirectory analyses the whole checkout and shows only the findings with a location inside it.
The default run uses no LLM, no key and no network.

  -n, --top <n>            recommendations to print: a positive integer or 'all' (default 1)
      --min-score <x>      leave out findings scoring below x, 0 to 1 (default 0.5)
      --no-preview         start no server and write no viewer; print and exit
      --preview            start the preview even when stdout is not a terminal or CI is set
      --port <n>           preview port (default 7317, falling back to a free port when taken;
                           0 takes any free port; an explicit port that is taken is an error)
      --host <addr>        address the preview binds to (default 127.0.0.1)
      --json               print the report as JSON; implies --no-preview unless --preview is given
      --lint               run the linters of the detected languages and feed their findings into the ranking
      --lint-findings <f>  use an existing lint findings.json instead of running the aggregator
      --llm                run arch-agent's reviewers (needs a model key and a rule registry:
                           analysis/rules/<name>.yml or registry.yml in the .tnil directory)
      --reference          with --llm: also run the arch-reference-agent swarm, which designs the reference
                           architecture; its ranked fixes (with the reviewers' findings) feed Fix first
      --model <p/id>       model for --llm and --reference (default hackatum/gpt-6-luna, needs CHECK24_LLM_API_KEY)
      --scope <part>       part of the modules file to review with --llm (default server)
      --budget-usd <n>     cost cap of each LLM stage in US dollars (default 2)
      --history-months <n> git history window; 0 turns history off (default 12)
      --name <name>        name used to find the configuration files (default: from the origin remote)
      --config <dir>       .tnil configuration directory for every tool (default <checkout>/.tnil when it
                           exists); its files win over the ones chosen by --name
      --no-config          use no .tnil directory, only the files chosen by --name
      --out <dir>          working directory for the analysis files
                           (default \${XDG_CACHE_HOME:-~/.cache}/tnil/<name>-<hash>)
  -v, --verbose            forward the output of the tools to stderr
  -q, --quiet              no progress lines on stderr
      --no-color           plain text (also with NO_COLOR set or when stdout is not a terminal)
  -h, --help               this usage

Score: each finding's score is depgraph's activity x badness, two percentiles within this repository, 0 to 1.
0.5 needs both at about 0.71, roughly the top 30% on both axes. Scores of different kinds are not strictly on
one scale; one threshold over all kinds is a deliberate simplification.

Preview: --preview forces it on; --no-preview and --json turn it off; it is off when CI is set (to anything
but '', '0' or 'false'); otherwise it runs exactly when stdout is a terminal. It serves the graph view until
Ctrl-C; each printed finding links to its place in the graph.

Exit codes: 0 analysis done (also with no finding above the bar, and after Ctrl-C ended the preview),
1 analysis or preview failed, 2 usage error (also: directory not found or not in a git checkout),
130 interrupted during the analysis.
`;

export const AGENT_SKILL_USAGE = `usage: tnil agent-skill [--install [--dir <path>] [--target agents|claude|both] [--force]]

Prints the SKILL.md that teaches a coding agent to use tnil, or installs it into a repository.

      --install            write the skill into a repository instead of printing it
      --dir <path>         repository to install into (default .)
      --target <t>         agents: <dir>/.agents/skills/tnil/SKILL.md (default)
                           claude: <dir>/.claude/skills/tnil/SKILL.md
                           both: both, written once when they are the same directory
      --force              overwrite an existing SKILL.md that differs
  -h, --help               this usage
`;

const COMMANDS: Record<string, string> = {
    check: CHECK_USAGE,
    'agent-skill': AGENT_SKILL_USAGE,
    help: USAGE,
};

/** The usage of a command, of tnil itself without one, or undefined for an unknown command. */
export function usage(command?: string): string | undefined {
    if (command === undefined) return USAGE;
    return Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
}
