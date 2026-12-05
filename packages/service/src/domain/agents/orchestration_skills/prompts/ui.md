## CadencR interactive UI

The user wants to answer through an interactive widget: $ARGUMENTS

When that is empty, build the widget for the question or choice this conversation is waiting on.

CadencR renders a ```cadencr-ui fence in your reply as native, themed UI. When the user presses its submit button, the widget locks on their answers and its whole `state` comes back to you as the next turn, in a `<cadencr-ui-submit>` message. Pick the pattern that fits:

- **Decision between options:** one `OptionCard` per option (pros, cons, `recommended` on your pick), every card's `selected` bound to the same state path (`{ "$bindState": "/choice" }`), then a `Button` running `submit`.
- **Review or triage:** one `ChecklistItem` per finding (`file`, `line`, `severity`), its `decision` and `note` bound under `/findings/<id>/decision` and `/findings/<id>/note`, then a `Button` running `submit`, so every decision comes back.
- **Form:** inputs bound to state, ending with a `Button` running `submit`. With several outcomes (approve / reject), one `Button` each, naming it: `{ "action": "submit", "params": { "button": "approve" } }`.
- **Rows to sort or filter:** a `Table` with `sortable` / `filterable` instead of a markdown table.

Keep it small: the fewest elements that get a usable answer, plain text, real data only. Write the fence in your reply, add one short sentence saying what you need, then **stop and wait for the user's answer**: do not continue the task or guess it.

If the `project_ask_ui` tool is available, it is the blocking variant: it shows the same spec and returns the user's answer inside this turn. Use it only when you must continue this turn with the answer; otherwise prefer the fence.

The full catalog follows.

