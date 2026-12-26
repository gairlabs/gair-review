# Rooms: setup and troubleshooting

`room.js` means `node "<skill folder>/scripts/room.js"`. Run it without arguments for the full list of commands.

## Requirements

The room needs the Claude desktop app (Code tab), because roles are separate sessions on the same computer. It uses the app's session tools and two environment variables that the app sets: `CLAUDE_CODE_HOST_SESSION_ID` (who is speaking) and `CLAUDE_CODE_SESSION_ID` (where this conversation's transcript is). Cloud sessions and sessions on another computer cannot join. Without all this, the review list still works on its own.

## New room

1. `room.js here --all` shows existing rooms. Do not make a second one for this conversation.
2. Choose the sessions. If the user named them, use those. Otherwise use the ones this conversation started for the same job (`mcp__ccd_session_mgmt__list_sessions` with `linked: true`). Before adding a session the user opened themselves, show the names and ask. Never add sessions from another project.
3. In the project folder:

```
room.js new lamp --name "Lamp review" --role "Lead=me" --role "Design=local_...|shape and dimensions" --role "Reviewer=local_...|finds mistakes"
```

The first role is the lead, and `me` is this conversation. Do not put one session in two rooms that may be open at the same time.

The first time a role runs a room command, its session may ask the user for permission.

## Changing roles

Only the lead can do it, and only while the room is closed. An existing name is changed, a new name is added. To change only what a role covers, leave the session empty: `room.js role lamp --role "Design=|shape, dimensions and joints"`. To remove one: `room.js role lamp --remove Design`.

## Who hears what

- The lead calls the role a message belongs to with `room.js ask ROOM 3 Design`. Only that role wakes up. It gets the user's exact words, the pictures, and a short version of what was said since it last looked.
- A role that is already listening also wakes up when the user names it: "Design, move it", "What do you think, Reviewer?", "Reviewer and Design, look at this". `@Design` works anywhere in the sentence and in any language. For "Everyone, ..." the lead uses `ask ROOM 3 all`.
- A role stops listening 30 minutes after it started. The next `ask` prints a join message for it again.
- The lead gets the answers to a message together. If a role has not answered after a minute, the lead is told, and a second `ask` prints a message to send to that role directly.

## Deleting a room

`room.js delete ROOM`, from the lead conversation, says what would be lost. With `--yes` it deletes the messages and pictures for good. Ask the user first. The id cannot be used again. The points stay in `~/.gair-review/lists`, and finished lists in its `done` folder.

## Settings

`~/.gair-review/rooms/ROOM/room.json`:

| Key | Default | Meaning |
|---|---|---|
| `open`, `close` | `review mode`, `start work` | The phrases, in any language. Also `--open` and `--close` when creating a room |
| `everyone` | `everyone`, `everybody`, `all of you`, `each of you`, `you all`, `whole team` | Words that let every role answer a message. For another language, `--everyone "tous,tout le monde"` when creating the room |
| `maxReplies` | 2 | Answers per role and message |
| `replyMax` | 400 | Characters per answer |
| `idleCloseHours` | 3 | Close after this long without messages |

`~/.gair-review/config.json`: `port` (default 47610) and `lang` (`en` or `ko`, for the review list). `GAIR_REVIEW_HOME` moves the whole folder. `key` in that folder is part of the page's address. It changes by itself when no room has been open for half an hour.

## Troubleshooting

| Symptom | What to do |
|---|---|
| The user's messages do not appear in the room | Run `room.js open ROOM` again. It continues where it was. If that does not help, save the user's exact words to a file and use `room.js relay ROOM --file text.txt --photo picture.png`. The page marks them "copied by the lead" |
| A role does not answer | An empty circle in front of its name means it is not listening, which is normal until it is called. If it was called, run `ask` again and send the join message it prints. A busy session answers after its current step |
| "This conversation has no role" | The session was replaced. Close the room, set the new id with `room.js role`, open it again. If the lead itself was replaced, nobody can do that: run `room.js here --all` in the new conversation, and put the session id it prints into the lead's `session` in `room.json` |
| A role still has a Monitor after closing | `room.js close ROOM --leave` prints a message to send to that role |
| The page does not open, or asks for the address with the key | Run `open` again and use the whole address it prints. It only works on this computer |
| Something else | Look at `~/.gair-review/server.log` |
