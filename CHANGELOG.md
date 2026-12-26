# Changelog

## 0.2.0

- **A message wakes only the role it belongs to.** Before, it woke every session in the room, and each of them read its whole conversation again to find out that it had nothing to say. The lead now calls the role with `room.js ask`. Roles no longer join at the start, no longer restart their Monitor every 30 minutes, and get a short version of what they missed when they are called.
- The lead hears the answers to a message together, once everyone who was asked has answered. After a minute it is told who has not, and can ask that role again.
- A role that was not called can no longer answer first.
- `room.js watch ROOM --once` waits for the next message without a time limit, for long pauses.
- The page needs the key in its address. Other accounts on the same computer can no longer open it. An address from 0.1 does not work any more: `room.js open` prints the new one.
- New: `room.js delete ROOM`.
- Fixed: a room that was still open when the computer was switched off closed at the first new message.

## 0.1.1

Fixes from two reviews of 0.1.0 and of these changes, each by a fresh Claude agent.

- A point that comes up again, or is changed, starts over instead of staying "passed". Its earlier checks stay in the report.
- Misspelled, empty or repeated options are refused. Before, their text was lost without a word.
- Commands that run at the same time no longer overwrite each other's points.
- The list remembers its room, prefers the open one, and says so when it cannot read it. A review that starts right after the room closed includes that meeting.
- One file, one owner: also for several files, folders, and paths written in different ways.
- The report shows every check, including failed ones, and every dropped point. After a failed check a point cannot go out unreviewed.
- The room copies everything since the first "review mode" or `/gair-review`, not the last, and says how many earlier messages it took.
- "What do you think, Reviewer?" and "Reviewer and Design, ..." reach the roles named. The words for "everyone" can be set for other languages.
- Text typed after `/gair-review` reaches the room. Pictures over the limit get a clear answer. A page left open keeps working after a restart. Other websites cannot load pictures from the room.
- New: `room.js role ROOM --remove NAME`.

## 0.1.0

First public version.
