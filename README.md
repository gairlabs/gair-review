# Gair Review

A Claude Code skill for people who review by pointing: *"this handle is too small, and that text is wrong, and move this up."*

Normally Claude starts fixing the first thing while you are still talking, and the third thing you say undoes it. With Gair Review it only takes notes until you say **"start work"**. Then it splits the work, has every fix checked by someone who did not make it, and reports back point by point.

![The review room](docs/room.png)

## What happens

| You say | Claude does |
|---|---|
| "review mode" | Stops editing. On a big job it also sets up a team: separate sessions for design, calculation, checking... |
| "make the handle 120" | Writes it down with a number, and calls the one session it concerns. That session gets your exact words and answers in a line or two. The others are not even woken |
| "everyone, what worries you most?" | All of them answer |
| "start work" | Shows the list, splits it, fixes it, checks it, reports |

Small jobs stay in one conversation, without extra sessions.

## What the tools enforce

A skill is only text, and a model can forget text. So the rules that matter are in two small scripts:

- **No message gets lost.** Every message in the room has to be on the list or explicitly skipped. The audit names the ones that are not.
- **One role answers.** Only the role that is called wakes up. Another one that answers the same message is turned away, unless it corrects a mistake.
- **One file has one owner.** Assigning the same file to a second role is refused.
- **Nobody checks their own work.** The role that made a fix cannot pass it.
- **No fix without a result.** "Done" needs the measured or observed value.
- **No endless loops.** After two failed checks a point is reported as not solved.

```
# Lamp review
1. [passed] Two handles, 120 mm wide
   role: Design
   file: lamp.md
   done when: 2 handles, 120 mm, read from the file
   result: 2 handles, 120 mm
   check: Reviewer, passed: read both values
2. [not reviewed] Fix the typo in the title
   ...
passed 1, not solved 0, not reviewed 1, dropped 0, in progress 0
```

## Install

```
claude plugin marketplace add gairlabs/gair-review
claude plugin install gair-review@gairlabs
```

Or copy `skills/gair-review` into `~/.claude/skills/`.

You need Node.js 20 or newer, and on Windows also [Git for Windows](https://git-scm.com/downloads/win), because the commands run in Bash. There is nothing else to install.

**The room and the extra sessions need the Claude desktop app (Code tab).** In the terminal you still get review mode and the list, in one conversation.

## Good to know

- **A team costs extra tokens**: when it is set up, each time a role is called, and once more when it stops listening. That is why a message wakes only the session it belongs to. In one of our own reviews (4 hours, 9 messages) every message woke all five roles, which took 170 turns for 13 answers. Calling one role at a time takes about 50 turns for the same answers, by our estimate. Say "do it alone" and there is no team at all.
- **Nothing leaves your computer through these tools.** Your messages go to Claude as in any other session. The room's page only answers on this computer, and only at the address with its key, so other people who use the same computer cannot read along. Everything stays in `~/.gair-review` until you delete it. Tell the lead to delete the room, and the messages and pictures are gone. The lists are in the `lists` folder.
- **It reads the transcript of the conversation that leads the review**, to copy your words into the room exactly as you typed them. It copies only what you typed while the room was open, plus what you typed in the 15 minutes before that, starting at "review mode" or `/gair-review`, or, if the room had closed by itself, at your next message.
- **It depends on undocumented details of the desktop app**: the transcript format and two environment variables. An app update can break the room. If messages stop appearing, you can type on the room's page instead.
- Used by hand on Windows 11 only. The automated tests also run on macOS and Linux.

## Other languages

Claude answers in your language anyway. To use your own phrases, create the room with `--open "검토모드" --close "작업시작" --everyone "모두,다들"`. The list can also print Korean: put `{"lang": "ko"}` in `~/.gair-review/config.json`.

## Development

```
npm test
```

The tests use temporary folders and never touch your rooms. The code has no dependencies: `scripts/list.js` is the list, `scripts/room.js` the room's commands, `scripts/server.js` the page and the listener, and `scripts/lib.js` and `scripts/common.js` what they share.

## License

[MIT](LICENSE), Copyright (c) 2026 Gairlabs. Use it, change it and share it, also commercially. Two things to respect:

- **The copyright notice stays in every copy**, also in one that was changed or renamed. Removing it breaks the license.
- **The names stay ours.** "Gair", "Gairlabs" and "Gair Review" are not part of the license. Publish a changed version under a name of your own, and please say that it is based on Gair Review (see [NOTICE](NOTICE)).
