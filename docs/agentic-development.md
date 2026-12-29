# How I prepare a repository for agentic development

I like to give two agents the same problem and let each work out how to
solve it. That only works if they both know what I'm asking for, including
the things I now take for granted.

Here's a small example from adding GitHub Copilot CLI support to Peer.
These two files sit side by side in one of our [tests](../tools/test/bind-inspect.test.mjs).

```text
.github/workflows/
├── AGENTS.md
└── ci.yml
```

Suppose I ask an agent to find out how a project verifies changes. It
should look at `ci.yml`. If I ask what instructions apply to someone
editing that workflow, I'd expect it to find `AGENTS.md`. It's easy to
imagine two agents agreeing that everything under `.github/workflows/`
belongs in the first pile.

I use this repository to give them a way to catch that mistake. Here's
what I'd carry over to another project.

## What am I asking the pair to change?

“Add Copilot support” leaves a lot up to the pair. Should they change
how people install Peer? Should every test we run with Claude and Codex
now run with Copilot too?

The [Copilot plan](plans/007-copilot-support/00-copilot-support.md#operator-decisions)
separates the decisions I'd made from the ones I still had to make.
For the first increment, I wanted to be able to opt in to a Copilot test
run. I wanted the default engines left alone. How to distribute the
plugin for Copilot could wait.

That left us free to tackle a smaller problem. Peer already looks for
instructions in a repository. The [first increment](plans/007-copilot-support/01-portability-binding-and-harness.md)
spells out which Copilot files it should recognize and what it should
keep recognizing along the way. That's where our two neighbors come in.

For a small change, I'd put the same information in the issue. Say what
should change, give an example of what must keep working, and call out
any decision you're reserving for yourself.

## Where does a new agent learn how we work here?

I don't want to explain how I plan work every time I start a plan.
I keep that in [PLAN-GUIDANCE.md](../PLAN-GUIDANCE.md). When the pair
starts writing code, [the development guide](development.md) points to
the quality standards I use here, including [where code belongs](qualities/code-placement.md)
and [how to verify a change](development.md#verify).

When I want to use the supervised workflow, I start my request like this.

> Start the plan-coordinator skill so we can use the workflow to ...

As part of setup, the [coordinator](../skills/plan-coordinator/SKILL.md)
uses [`bind-agent-workflow`](workflows.md#bind-a-repository) to check for
a *binding*, a local map of those sources and what each one governs.
If there isn't one, the coordinator creates it. If there is, it checks
the map against the repository and updates it as needed.

The binding stays in this checkout's ignored `.peer-skills-and-workflows/`
directory. The guidance it points to travels with the project.

To build that map, the coordinator first has to find the files. That's
the [discovery code](../tools/lib/bind.mjs) we changed for Copilot.
It checks for instruction files before it applies the general rule for
`.github/`. That's how an `AGENTS.md` can turn up in the right place
even when it's tucked away among the workflows.

Think of the last instruction you had to give a second agent all over
again. Write it down where a new contributor would look for it. Give
both agents that same source.

## How can the pair tell whether the change works?

A test that finds `.github/copilot-instructions.md` would pass if we
classified *everything* under `.github/` as instructions.

The [discovery test](../tools/test/bind-inspect.test.mjs) builds a small
repository and checks all of these cases together.

| File in the test repository | What the test expects |
| --- | --- |
| `.github/copilot-instructions.md` | Find the new instructions |
| `.github/workflows/AGENTS.md` | Still find the nested instructions |
| `.github/workflows/ci.yml` | Keep the workflow under verification |
| `.github/copilot/settings.local.json` | Leave it out because this repository ignores it |

The pair can run that test while they work. When they're ready to hand
the change back, `node tools/verify.mjs` runs the [same suite](guidance/check-suites.md)
the commit hook and continuous integration run.

There's a limit to what that proves. Finding an instruction file on disk
tells me nothing about whether a live agent will follow it. The first
increment also records a [live Copilot trial](plans/007-copilot-support/01-portability-binding-and-harness.md#settled-probe-findings)
whose verdict was `premise-not-met`. Copilot invoked the writing skill
but never read the candidate file's contents. We couldn't use that run
to verify that the test harness checked the contents against the expected version.

When you write down what would convince you a change works, include a
case that would fool a simpler test. Then make it easy for anyone to run
the checks and see which questions are still open.

## What can an independent reviewer add?

Imagine the pair had tested only the new Copilot file. I could give a
fresh reviewer the plan, the staged change and a challenge.

> Review the staged change with a peer. Find a repository layout that
> would pass our tests but cause us to miss an instruction or misclassify
> a workflow. Show me the smallest example you can.

I'd be delighted to get back those two files in the same directory.
I can see the problem at a glance, and the pair can turn the example
into a regression test.

In a [peer review](skills.md#peer-review), the agent I'm working with
and a fresh, read-only peer assess the change independently before
comparing findings. I can give them the same requirements without giving
either one the other's explanation of why the code is right.

Try giving a reviewer the original request, the change and the checks.
Save the implementer's explanation for the discussion that follows.

## What will the next session know?

Suppose I come back a month later and ask another agent to pick up
Copilot support. A passing test for instruction discovery won't tell it
whether we shipped an installer.

The [plan](plans/007-copilot-support/00-copilot-support.md) records
what shipped in the first increment and leaves installation and session
handoffs for later increments. The [delivery commit](https://github.com/corrobora-io/peer-skills-and-workflows/commit/865fa4aa09fed3cb415ed3f2aa64c92c197b5926)
puts the updated plan, code and tests together. Someone reading that
commit can see what we knew when we made the change.

If I need to change agents *during* a task, I use [successor](../skills/successor/SKILL.md)
to carry over the instructions, work in progress and next permitted
action. Most future contributors won't need that conversation. They
will need to know why a choice was made and what remains undecided.

Before you finish a change, read the issue or plan as though you'd just
been assigned the next piece. Update anything that would send you off
to do work that's already done.

## Where to start

You can [work with a peer](skills.md#peer-implementation) as soon as
you have Peer and Orca set up. You don't need a plan or a repository
binding to try this.

I'd start with the next change you intend to make. Give the pair one
example of the behavior you want, one they need to preserve and the
command you use to check their work. Ask a fresh reviewer what those
checks could miss.

If you find yourself explaining the same thing to the reviewer that
you just explained to the pair, you've found the next thing to put in
your repository.
