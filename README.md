# Gair Review

A Claude Code skill for people who review by pointing: *"this handle is too small, and that text is wrong, and move this up."*

Normally Claude starts fixing the first thing while you are still talking, and the third thing you say undoes it. With Gair Review it only takes notes until you say **"start work"**. Then it splits the work, has every fix checked by someone who did not make it, and reports back point by point.

![The review room](docs/room.png)

## What happens

| You say | Claude does |
|---|---|
| "review mode" | Stops editing. On a big job it also creates separate sessions (design, calculation, reviewer...) and puts them in a room where they hear you directly |
| "make the handle 120" | Writes it down with a number. The one session it concerns answers in a line or two. The others stay quiet |
| "everyone, what worries you most?" | All of them answer |
| "start work" | Shows the list, splits it, fixes it, checks it, reports |

Small jobs stay in one conversation, without extra sessions.

## What the tools enforce

A skill is only text, and a model can forget text. So the rules that matter are in two small scripts:

- **No message gets lost.** Every message in the room has to be on the list or explicitly skipped. The audit names the ones that are not.
- **One role answers.** The second role to answer the same message is turned away, unless it corrects a mistake or you asked for it.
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

- **It costs more tokens.** Every session in the room reads every message you send. Say "do it alone" to skip the team.
- **The tools send nothing anywhere.** They make no requests to other computers. Your messages go to Claude as they do in any session, once per session in the room. The room's page listens on `127.0.0.1` only, so other computers cannot open it, but other people signed in on the same computer could. Messages and pictures are saved in `~/.gair-review` until you delete them.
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

[MIT](LICENSE). You may use, change and redistribute it, also commercially. Keep the copyright notice. The names "Gair", "Gairlabs" and "Gair Review" are not part of the license, so please rename modified versions (see [NOTICE](NOTICE)).
