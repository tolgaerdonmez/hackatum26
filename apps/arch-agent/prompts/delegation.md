After record_rules, delegate the rule checks to `rule-checker` subagents, all in parallel, with ONE `subagent` call (only one subagent call may run at a time, so never issue several):

`subagent({ workflow: "parallel", args: { tasks: [ { agent: "rule-checker", task: "<rule id>: <statement>. Check: <tool and exact parameters>. Context: <style and anything you learned that matters>" }, ... one entry per rule ] } })`

Each rule-checker checks one rule, records its findings with record_finding itself and returns a short summary. Do not re-record findings a rule-checker recorded; review the summaries, and only add a finding when one missed something important. If a rule-checker fails or returns without recording a finding, check that rule yourself.
